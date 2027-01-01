const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, compactProposal } = require('../src/store');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-store-'));
const quiet = (fn) => { const real = console.log; console.log = () => {}; try { return fn(); } finally { console.log = real; } };

test('state.json: zápis nechá předchozí verzi jako .bak, poškozený soubor se obnoví ze zálohy', () => {
  const dir = tmpDir();
  try {
    const a = new Store(dir);
    a.s.items.x = { key: 'x', title: 'První' };
    a.flush();
    assert.ok(!fs.existsSync(path.join(dir, 'state.json.bak')), 'první zápis nemá co zálohovat');
    a.s.items.x.title = 'Druhý';
    a.flush();
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json.bak'), 'utf8')).items.x.title, 'První');
    assert.ok(!fs.existsSync(path.join(dir, 'state.json.tmp')));

    // Výpadek proudu: state.json useknutý
    fs.writeFileSync(path.join(dir, 'state.json'), '{"items":{"x":');
    const b = quiet(() => new Store(dir));
    assert.strictEqual(b.s.items.x.title, 'První', 'obnoveno ze zálohy');
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('state.json.broken-')), 'poškozený soubor zůstane k prozkoumání');
    assert.match(b.s.log.at(-1).msg, /obnoveno ze zálohy/);

    // Přerušeno mezi přejmenováními: state.json chybí, záloha je
    fs.rmSync(path.join(dir, 'state.json'), { force: true });
    fs.writeFileSync(path.join(dir, 'state.json.bak'), JSON.stringify({ items: { y: { key: 'y' } } }));
    assert.ok(quiet(() => new Store(dir)).s.items.y);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('state.json: poškozený soubor i záloha → prázdný stav, nic nespadne', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), 'x');
    fs.writeFileSync(path.join(dir, 'state.json.bak'), '');
    const st = quiet(() => new Store(dir));
    assert.deepStrictEqual(st.s.items, {});
    assert.match(st.s.log.at(-1).msg, /ani záloha/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('úklid: vyřízené návrhy se zmenší na vybraného kandidáta, staré záznamy a blokace pryč', () => {
  const dir = tmpDir();
  try {
    const st = new Store(dir);
    const now = Date.parse('2026-10-19T12:00:00Z');
    const day = 86400e3;
    const iso = (ms) => new Date(ms).toISOString();
    const cand = (guid, kind = 'language') => ({ guid, kind, title: guid, downloadUrl: `http://prowlarr/dl?apikey=SECRET&g=${guid}`, magnetUrl: 'magnet:?x', infoUrl: 'https://t/1', arr: { quality: {} }, arrRejections: ['x'] });
    Object.assign(st.s, {
      proposals: {
        done: { id: 'done', status: 'grabbed', updatedAt: iso(now - day), downloadId: 'd1', grabbedGuid: 'b', grabbedKind: 'merge', candidates: [cand('a'), cand('b'), cand('b', 'merge')] },
        running: { id: 'running', status: 'grabbed', updatedAt: iso(now - day), downloadId: 'd2', grabbedIdx: 1, candidates: [cand('a'), cand('b')] },
        exp: { id: 'exp', status: 'expired', updatedAt: iso(now - day), candidates: [cand('a'), cand('b')] },
        old: { id: 'old', status: 'rejected', updatedAt: iso(now - 61 * day), candidates: [cand('a')] },
        open: { id: 'open', status: 'pending', updatedAt: iso(now - 100 * day), candidates: [cand('a'), cand('b')] },
      },
      downloads: { d1: { id: 'd1', active: false, finishedAt: now - day }, d2: { id: 'd2', active: true, grabbedAt: now - day }, d0: { id: 'd0', active: false, finishedAt: now - 70 * day } },
      merges: {}, syncFixes: {},
      ignoredGuids: { fresh: now - 10 * day, stale: now - 91 * day, legacy: 'nesmysl' },
    });
    st.prune(now);
    const P = st.s.proposals;
    assert.deepStrictEqual(Object.keys(P).sort(), ['done', 'exp', 'open', 'running']);
    assert.strictEqual(P.done.candidates.length, 1);
    assert.strictEqual(P.done.candidates[0].kind, 'merge', 'zůstane ten, který se stáhl');
    assert.strictEqual(P.done.grabbedIdx, 0);
    assert.ok(!JSON.stringify(P.done).includes('SECRET'));
    assert.strictEqual(P.done.candidates[0].infoUrl, undefined);
    assert.strictEqual(P.done.candidates[0].arr, undefined);
    assert.strictEqual(P.running.candidates.length, 2, 'běžící stahování může návrh znovu otevřít');
    assert.deepStrictEqual(P.exp.candidates.map((c) => c.guid), ['a']);
    assert.strictEqual(P.open.candidates.length, 2, 'čekající návrhy se nemění');
    assert.deepStrictEqual(Object.keys(st.s.downloads).sort(), ['d1', 'd2']);
    assert.deepStrictEqual(Object.keys(st.s.ignoredGuids).sort(), ['fresh', 'legacy']);
    assert.strictEqual(st.s.ignoredGuids.legacy, now, 'neznámé datum se začne počítat od teď');
    assert.strictEqual(compactProposal(P.exp), false, 'podruhé už nic');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('úklid: donor, jehož torrent se nestáhl, se po 90 dnech zapomene – nevhodný obsah zůstává', () => {
  const dir = tmpDir();
  try {
    const st = new Store(dir);
    const now = Date.parse('2026-10-19T12:00:00Z');
    const day = 86400e3;
    const donor = (id, code, age) => ({ id, itemKey: 'radarr:1', title: id, norm: id, hashes: [], guids: [id], jobs: ['j'], reason: 'x', code, at: now - age * day });
    st.s.badDonors = { dead: donor('dead', 'torrent', 91), recent: donor('recent', 'torrent', 10), cut: donor('cut', 'length', 200), legacy: donor('legacy', null, 200) };
    st.prune(now);
    assert.deepStrictEqual(Object.keys(st.s.badDonors).sort(), ['cut', 'legacy', 'recent']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('state.json nejde zapsat: chyba jde do logu (a do zvonku) jednou, ne při každém dalším pokusu', async () => {
  const dir = tmpDir();
  const real = { log: console.log, error: console.error };
  let attempts = 0; // každý neúspěšný zápis skončí jedním řádkem: poprvé v logu, pak jen na stderr
  console.log = () => {};
  console.error = () => { attempts++; };
  const until = async (fn) => { for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(fn(), 'zápis nedoběhl'); };
  try {
    const st = new Store(dir);
    const bell = [];
    st.onLog = (e) => { if (e.level === 'error') { bell.push(e.msg); attempts++; } };
    const tmp = path.join(dir, 'state.json.tmp');
    fs.mkdirSync(tmp); // místo dočasného souboru složka: zápis selže (i pod rootem), jako u složky bez práv
    st.save(1);
    await until(() => attempts >= 1);
    assert.strictEqual(bell.length, 1);
    assert.match(bell[0], /state\.json/);
    assert.match(st.s.log.at(-1).msg, /state\.json/);
    st.save(1);
    await until(() => attempts >= 2);
    assert.strictEqual(bell.length, 1, 'stejná chyba se podruhé do zvonku nedává');
    assert.ok(!fs.existsSync(path.join(dir, 'state.json')));
    fs.rmdirSync(tmp);
    st.save(1);
    await until(() => fs.existsSync(path.join(dir, 'state.json')));
    fs.mkdirSync(tmp);
    st.save(1);
    await until(() => attempts >= 3);
    assert.strictEqual(bell.length, 2, 'po úspěšném zápisu se nová chyba ohlásí znovu');
    clearTimeout(st.timer);
  } finally {
    Object.assign(console, real);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('log stav nezapisuje každé 2 s: počká, běžné uložení ho předběhne a ukončení zapíše všechno', (t) => {
  const dir = tmpDir();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const st = new Store(dir);
    let writes = 0;
    st.write = async () => { writes++; };
    quiet(() => st.log('info', 'první'));
    t.mock.timers.tick(5000);
    assert.strictEqual(writes, 0, 'samotný řádek logu stav hned nezapisuje');
    st.save();
    t.mock.timers.tick(2000);
    assert.strictEqual(writes, 1, 'běžné uložení zapíše do 2 s, i když čeká pomalý zápis logu');
    t.mock.timers.tick(60_000);
    assert.strictEqual(writes, 1, 'odložený zápis logu už neběží podruhé');
    quiet(() => st.log('info', 'druhý'));
    t.mock.timers.tick(30_000);
    assert.strictEqual(writes, 2, 'log se zapíše nejpozději za půl minuty');
    st.save();
    quiet(() => st.log('info', 'třetí'));
    t.mock.timers.tick(2000);
    assert.strictEqual(writes, 3, 'řádek logu čekající běžné uložení neodloží');
    quiet(() => st.log('info', 'poslední'));
    st.flush();
    assert.match(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), /poslední/, 'ukončení zapíše i to, co čekalo');
    t.mock.timers.tick(60_000);
    assert.strictEqual(writes, 3, 'po ukončení žádný časovač nezbyl');
  } finally {
    t.mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proměnné prostředí platí i po prvním spuštění: UPDATE_CHECK=false, PRIMARY_LANGUAGE, kategorie', () => {
  const dir = tmpDir();
  const names = ['UPDATE_CHECK', 'PRIMARY_LANGUAGE', 'QBIT_CATEGORY', 'NZBGET_CATEGORY'];
  const keep = { ...process.env };
  const saved = (settings) => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ settings }));
  try {
    saved({ updateCheck: true, language: '', secondLanguage: 'en', qbitCategory: 'updaterr', nzbgetCategory: 'updaterr' });
    Object.assign(process.env, { UPDATE_CHECK: 'false', PRIMARY_LANGUAGE: 'de', QBIT_CATEGORY: 'dub-torrents', NZBGET_CATEGORY: 'dub-nzb' });
    let st = quiet(() => new Store(dir)).settings;
    assert.strictEqual(st.updateCheck, false, 'UPDATE_CHECK=false vypne kontrolu i s uloženým „zapnuto“');
    assert.strictEqual(st.language, 'de', 'prázdný uložený jazyk se vezme z PRIMARY_LANGUAGE');
    assert.strictEqual(st.qbitCategory, 'dub-torrents');
    assert.strictEqual(st.nzbgetCategory, 'dub-nzb');

    saved({ updateCheck: true, language: 'cs', secondLanguage: 'en', qbitCategory: 'moje', nzbgetCategory: 'moje-nzb' });
    for (const k of names) if (k !== 'PRIMARY_LANGUAGE') delete process.env[k];
    st = quiet(() => new Store(dir)).settings;
    assert.strictEqual(st.updateCheck, true, 'bez proměnné platí uložená hodnota');
    assert.strictEqual(st.language, 'cs', 'jazyk vybraný ve webu má přednost před PRIMARY_LANGUAGE');
    assert.strictEqual(st.qbitCategory, 'moje');
    assert.strictEqual(st.nzbgetCategory, 'moje-nzb');
  } finally {
    for (const k of names) if (k in keep) process.env[k] = keep[k]; else delete process.env[k];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
