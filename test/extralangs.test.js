const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const L = require('../src/lang');
const { fileState } = require('../src/library');
const { mergeCandidates, neededLang, neededLangs } = require('../src/merge');
const { itemNeeds, cachedSearch } = require('../src/search');
const { DEFAULT_SETTINGS, validateSettings } = require('../src/store');

L.configure({ primary: 'cs', secondary: 'en', extra: 'es, de;EN xx' });

const GB = 1024 ** 3;
const rel = (guid, title, extra = {}) => ({ guid, indexerId: 1, indexer: 'X', title, seeders: 30, size: 4 * GB, protocol: 'torrent',
  quality: { quality: { name: 'Bluray-1080p', resolution: 1080, source: 'bluray' } }, languages: [], rejections: [], ...extra });
const mkStore = (settings = {}) => ({ settings: { ...DEFAULT_SETTINGS, verifySpeech: false, stagingDir: '/staging', ...settings }, s: { ignoredGuids: {}, items: {}, badDonors: {}, proposals: {}, wantLangs: {} }, save() {}, log() {} });
const H = { HARD_REJECT: /x^/, rejectionsOf: () => [], isLocalIndexer: () => false };
const movie = (cur) => ({ key: 'radarr:1', app: 'radarr', arrId: 1, origLang: 'en', current: { quality: 'Bluray-1080p', res: 1080, qrank: 30, audioSource: 'mediainfo', fileIds: [1], ...cur } });

test('další dabingy: seznam z nastavení bez neznámých kódů a bez primárního a druhého jazyka', () => {
  assert.deepStrictEqual(L.extra(), ['es', 'de']);
  assert.deepStrictEqual(L.parseLangList('es, de;EN xx'), { known: ['es', 'de', 'en'], unknown: ['xx'] });
  assert.deepStrictEqual(L.parseLangList(''), { known: [], unknown: [] });
  const { values, errors } = validateSettings({ extraLanguages: '' }, DEFAULT_SETTINGS);
  assert.deepStrictEqual([values, errors], [{ extraLanguages: '' }, []], 'prázdný seznam jde uložit');
});

test('další dabingy: jazyk musí release výslovně uvádět jako zvuk', () => {
  assert.strictEqual(L.releaseHasLang('Movie.2020.1080p.BluRay.SPANISH.x264', 'es'), 'sure');
  assert.strictEqual(L.releaseHasLang('Movie.2020.1080p.BluRay.x264', 'es', [{ name: 'Spanish' }]), 'likely');
  assert.strictEqual(L.releaseHasLang('Movie.2020.1080p.BluRay.MULTI.x264', 'es'), null, 'z MULTI se nic neodhaduje');
  assert.strictEqual(L.releaseHasLang('Movie.2020.1080p.BluRay.x264', 'es'), null);
});

test('stav souboru: které další dabingy chybí – jen když jazyky známe ze stop', () => {
  const f = (audioLanguages) => fileState({ mediaInfo: { audioLanguages }, quality: { quality: { name: 'Bluray-1080p', resolution: 1080 } } }, 'en');
  assert.deepStrictEqual(f('cze/eng').extraMissing, ['es', 'de']);
  assert.deepStrictEqual(f('cze/eng/spa').extraMissing, ['de']);
  assert.deepStrictEqual(f('cze/eng/spa/ger').extraMissing, []);
  const guessed = fileState({ mediaInfo: {}, languages: [{ name: 'Czech' }], quality: {} }, 'en');
  assert.deepStrictEqual(guessed.extraMissing, [], 'jazyk jen z názvu → nic se nedoplňuje');
  const { seasonState } = require('../src/library');
  const ep = (audioLanguages) => ({ id: 1, mediaInfo: audioLanguages ? { audioLanguages } : {}, languages: [{ name: 'Czech' }], quality: {} });
  assert.deepStrictEqual(seasonState([ep('cze/eng/spa/ger'), ep('cze/eng/ger')], 'en').extraMissing, ['es'], 'chybí aspoň v jedné epizodě');
  assert.deepStrictEqual(seasonState([ep('cze/eng'), ep(null)], 'en').extraMissing, [], 'epizoda s jazykem jen z názvu → série se neřeší');
});

test('co doplnit: napřed jazyk k cíli, pak další dabingy; hotová položka se hledá jen kvůli nim', () => {
  const st = { ...DEFAULT_SETTINGS, qualityUpgrades: false };
  const enOnly = movie({ tier: 1, extraMissing: ['es'] });
  assert.strictEqual(neededLang(enOnly), 'cs');
  assert.deepStrictEqual(neededLangs(enOnly), ['cs', 'es']);
  const both = movie({ tier: 3, extraMissing: ['es', 'de'] });
  assert.deepStrictEqual(neededLangs(both), ['es', 'de']);
  assert.deepStrictEqual(itemNeeds(both, st), { lang: false, quality: false, codec: false, broken: false, extra: true, any: true });
  assert.strictEqual(itemNeeds(movie({ tier: 3, extraMissing: [] }), st).any, false);
  assert.strictEqual(itemNeeds(both, { ...st, mergeEnabled: false }).any, false, 'bez slučování není jak doplnit');
  assert.strictEqual(itemNeeds({ ...both, current: { ...both.current, audioSource: 'nazev' } }, st).any, false, 'neověřený jazyk souboru');
  assert.deepStrictEqual(neededLangs(movie({ tier: 3, extraMissing: ['it'] })), [], 'jazyk mezitím vyřazený z nastavení');
});

test('jedno hledání → donoři pro každý chybějící jazyk; další dabing úroveň nemění', () => {
  const ctx = { store: mkStore(), qbit: { enabled: true } };
  const releases = [
    rel('cz', 'Movie.2020.720p.BluRay.CZ.x264-GRP'),
    rel('es', 'Movie.2020.1080p.BluRay.SPANISH.x264-GRP'),
    rel('es2', 'Movie.2020.720p.WEB.SPANISH.x264-GRP', { seeders: 5, size: 2 * GB }),
    rel('de', 'Movie.2020.1080p.BluRay.German.DL.x264-GRP'),
    rel('multi', 'Movie.2020.1080p.BluRay.MULTI.x264-GRP'),
    rel('en', 'Movie.2020.1080p.BluRay.x264-GRP'),
  ];
  const enOnly = movie({ tier: 1, extraMissing: ['es', 'de'] });
  const out = mergeCandidates(enOnly, releases, ctx, H);
  assert.deepStrictEqual(out.map((c) => `${c.mergeLang}:${c.guid}`), ['cs:cz', 'es:es', 'es:es2', 'de:de']);
  const [cz, es] = out;
  assert.deepStrictEqual([cz.tier, cz.extraLang], [3, undefined], 'jazyk k cíli zvedne úroveň');
  assert.deepStrictEqual([es.tier, es.pri, es.sec, es.extraLang], [1, false, true, true], 'další dabing nechá úroveň, jak je');
  assert.ok(out.every((c) => c.kind === 'merge' && c.quality === 'Bluray-1080p'), 'obraz zůstává');

  const both = movie({ tier: 3, extraMissing: ['de'] });
  assert.deepStrictEqual(mergeCandidates(both, releases, ctx, H).map((c) => `${c.mergeLang}:${c.guid}`), ['de:de']);
  assert.deepStrictEqual(mergeCandidates(movie({ tier: 3, extraMissing: [] }), releases, ctx, H), []);
});

test('paměť hledání: stejné hledání se pár minut neopakuje, souběžné se spojí, chyba se nepamatuje', async () => {
  const client = {};
  let calls = 0;
  const run = async () => { calls++; return [`r${calls}`]; };
  const [a, b] = await Promise.all([cachedSearch(client, 'k', run, 1000), cachedSearch(client, 'k', run, 1000)]);
  assert.deepStrictEqual([a, b, calls], [['r1'], ['r1'], 1], 'souběžné hledání běží jednou');
  assert.deepStrictEqual(await cachedSearch(client, 'k', run, 1000 + 60e3), ['r1'], 'po minutě z paměti');
  assert.deepStrictEqual(await cachedSearch(client, 'jiny', run, 1000 + 60e3), ['r2'], 'jiný titul se hledá zvlášť');
  assert.deepStrictEqual(await cachedSearch(client, 'k', run, 1000 + 10 * 60e3), ['r3'], 'po vypršení znovu');
  assert.deepStrictEqual(await cachedSearch({}, 'k', run, 1000 + 10 * 60e3), ['r4'], 'jiné připojení má vlastní paměť');

  const failing = {};
  let n = 0;
  const flaky = async () => { n++; if (n === 1) throw new Error('timeout'); return ['ok']; };
  await assert.rejects(cachedSearch(failing, 'k', flaky, 0), /timeout/);
  assert.deepStrictEqual(await cachedSearch(failing, 'k', flaky, 1), ['ok'], 'po chybě se hledá znovu');
});

// --- Chyby nalezené při kontrole -----------------------------------------------------------------------
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { searchItem, candId, evaluateReleases } = require('../src/search');
const { autoAllowed } = require('../src/watch');
const { Merger } = require('../src/merge');

test('stejný release jako donor pro dva jazyky: každá možnost má vlastní id', () => {
  const ctx = { store: mkStore(), qbit: { enabled: true } };
  const releases = [rel('dual', 'Movie.2020.720p.BluRay.CZ.SPANISH.x264-GRP')];
  const out = mergeCandidates(movie({ tier: 1, extraMissing: ['es'] }), releases, ctx, H);
  assert.deepStrictEqual(out.map((c) => `${c.mergeLang}:${c.guid}`), ['cs:dual', 'es:dual']);
  assert.notStrictEqual(candId(out[0]), candId(out[1]), 'jinak by „přidat ES“ spustilo přidání CZ');
  // id možnosti pro hlavní jazyk zůstává, jak bylo (čekající návrhy a tlačítka v notifikacích)
  assert.strictEqual(candId(out[0]), candId({ kind: 'merge', guid: 'dual', mergeLang: 'cs' }));
});

test('automatika: další dabing sám jen s „jakýkoli jistý upgrade“ nebo u hlídané položky', () => {
  const item = movie({ tier: 3, extraMissing: ['es'] });
  const cand = { kind: 'merge', mergeLang: 'es', extraLang: true, tier: 3, confidence: 'sure', seeders: 50 };
  const store = (autoGrab) => ({ settings: { ...DEFAULT_SETTINGS, autoGrab }, s: { watchSeries: {}, wantLangs: {} } });
  assert.strictEqual(autoAllowed(store('target'), item, cand), false, 'režim „jen cíl“ – cíl už splněný je');
  assert.strictEqual(autoAllowed(store('any'), item, cand), true);
  assert.strictEqual(autoAllowed(store('target'), item, { ...cand, extraLang: undefined }), true, 'hlavní jazyk beze změny');
  assert.strictEqual(autoAllowed(store('off'), { ...item, watch: { auto: true } }, cand), true, 'hlídaná položka s automatikou');
});

function searchCtx(releasesFor, settings = {}) {
  const logs = [];
  let searches = 0;
  const store = {
    settings: { ...DEFAULT_SETTINGS, verifySpeech: false, stagingDir: '/staging', notifyProposals: false, ...settings },
    s: { ignoredGuids: {}, items: {}, badDonors: {}, proposals: {}, wantLangs: {}, wantCodec: {}, watchSeries: {}, groupSnooze: {}, searchCounter: { day: '', count: 0 } },
    save() {}, log(level, msg) { logs.push(msg); }, countSearch() { this.s.searchCounter.count++; },
  };
  const grabs = [];
  const ctx = {
    store, qbit: { enabled: true }, notify: { proposal: async () => {} }, busyKeys: () => new Set(), inflight: new Map(),
    radarr: { searchReleases: async () => { searches++; return releasesFor(); } },
    grab: async (pid, ref) => { grabs.push(ref); return { id: 'job' }; },
  };
  return { ctx, store, logs, grabs, searches: () => searches };
}

test('hledání: jeden dotaz → návrh s hlavním jazykem napřed a dalšími dabingy na konci', async () => {
  const releases = [
    rel('es', 'Movie.2020.1080p.BluRay.SPANISH.x264-GRP', { seeders: 90 }),
    rel('cz', 'Movie.2020.720p.BluRay.CZ.x264-GRP', { seeders: 12 }),
    rel('whole', 'Movie.2020.1080p.BluRay.CZ.EN.x264-GRP', { seeders: 40, size: 9 * GB }),
  ];
  const { ctx, store, searches } = searchCtx(() => releases);
  const item = movie({ tier: 1, extraMissing: ['es'], sceneName: 'Movie.2020.1080p.BluRay.x264-GRP' });
  store.s.items[item.key] = item;
  const { proposal } = await searchItem(ctx, item);
  assert.strictEqual(searches(), 1, 'jedno hledání pro všechny jazyky');
  const list = proposal.candidates.map((c) => `${c.kind}:${c.mergeLang || c.guid}`);
  assert.strictEqual(list.at(-1), 'merge:es', `další dabing je poslední: ${list}`);
  assert.ok(list.indexOf('merge:cs') < list.indexOf('merge:es') && list.includes('language:whole'), list.join());
  assert.strictEqual(new Set(proposal.candidates.map(candId)).size, proposal.candidates.length, 'žádné dvě možnosti nemají stejné id');
});

test('hledání: další dabing nepotlačí výměnu verze filmu kvůli hlavnímu dabingu', () => {
  const ctx = { store: mkStore(), qbit: { enabled: true } };
  // Extended jen EN; CZ dabing existuje jen ke kino verzi, španělský k Extended
  const item = { key: 'radarr:9', app: 'radarr', arrId: 9, title: 'Film', year: 2013, origLang: 'en',
    current: { tier: 1, audio: 'eng', audioSource: 'mediainfo', quality: 'Bluray-1080p', res: 1080, qrank: 35, fileIds: [1], extraMissing: ['es'],
      sceneName: 'Film.2013.Extended.Edition.1080p.BluRay.x264-GRP', truncated: null } };
  const releases = [
    rel('czkino', 'Film.2013.720p.BluRay.x264.CZ-GRP', { seeders: 20 }),
    rel('kino', 'Film.2013.1080p.BluRay.x264-OTHER', { seeders: 30 }),
    rel('esext', 'Film.2013.Extended.720p.BluRay.SPANISH.x264-GRP', { seeders: 25 }),
  ];
  const withExtra = evaluateReleases(item, releases, ctx);
  L.configure({ primary: 'cs', secondary: 'en', extra: '' });
  const without = evaluateReleases({ ...item, current: { ...item.current, extraMissing: [] } }, releases, ctx);
  L.configure({ primary: 'cs', secondary: 'en', extra: 'es,de' });
  assert.ok(withExtra.merges.some((m) => m.extraLang && m.mergeLang === 'es'));
  assert.strictEqual(withExtra.combos.length, without.combos.length, 'nabídka jiné verze s dabingem je stejná jako bez dalších jazyků');
});

test('paměť hledání v provozu: plánovaná kontrola bere z paměti a nepočítá se do limitu, ruční hledá vždy znovu', async () => {
  const releases = [rel('cz', 'Movie.2020.720p.BluRay.CZ.x264-GRP')];
  const { ctx, store, searches } = searchCtx(() => releases);
  const item = movie({ tier: 1, extraMissing: [], sceneName: 'Movie.2020.1080p.BluRay.x264-GRP' });
  store.s.items[item.key] = item;
  await searchItem(ctx, item);
  await searchItem(ctx, item);
  assert.deepStrictEqual([searches(), store.s.searchCounter.count], [1, 1], 'druhé hledání z paměti, do denního limitu se nepočítá');
  await searchItem(ctx, item, { fresh: true });
  assert.deepStrictEqual([searches(), store.s.searchCounter.count], [2, 2], 'ruční „Hledat znovu“ jde na indexery');
  await searchItem(ctx, item);
  assert.strictEqual(searches(), 2, 'a jeho výsledek se zase pamatuje');
});

test('sloučení dalšího dabingu: stopa se přidá se správnou značkou, není výchozí a zarovnává se podle originálu', async () => {
  const A = require('../src/audio');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-extra-'));
  const real = { ...A };
  const mkv = [];
  const refs = [];
  try {
    const target = path.join(dir, 'Film.mkv');
    const donor = path.join(dir, 'Film.SPANISH.mkv');
    const tr = (i, lang, def = false) => ({ index: i + 1, audioIndex: i, lang, from: 'tag', codec: 'eac3', channels: 6, default: def, sampleRate: 48000 });
    const probe = (file, audio) => ({ file, duration: 6000, startTime: 0, video: { fps: 23.976 }, audio });
    A.probe = async (f) => (f === target ? probe(f, [tr(0, 'cs', true), tr(1, 'en')])
      : f === donor ? probe(f, [tr(0, 'es', true)])
        : probe(f, [tr(0, 'cs', true), tr(1, 'en'), tr(2, 'es')]));
    A.measureFps = async (p) => p.video?.fps || 0;
    A.checkSync = async (ref, d) => { refs.push(ref.stream); return { ok: true, offsetMs: d.file === donor ? 80 : 2, matched: '8/8', anchors: [{ at: 500, offsetMs: 80, z: 12 }] }; };
    A.pitchCheck = async () => ({ raised: false, same: 0.4, shifted: 0 });
    A.run = async (cmd, args) => {
      if (args[0] === '-J') {
        const langs = args[1] === donor ? ['spa'] : args[1] === target ? ['cze', 'eng'] : ['cze', 'eng', 'spa'];
        return JSON.stringify({ tracks: [{ id: 0, type: 'video' }, ...langs.map((l, i) => ({ id: i + 1, type: 'audio', codec: 'E-AC-3', properties: { language: l, audio_channels: 6 } }))] });
      }
      mkv.push(args);
      fs.writeFileSync(args[1], 'out');
      return '';
    };
    const store = { ...mkStore({ mergePrimaryDefault: true }), log() {} };
    Object.assign(store.s, { merges: {} });
    store.s.items['radarr:1'] = {};
    const m = new Merger({ store, qbit: { enabled: true }, radarr: { languageObjs: async (codes) => codes.map((c) => ({ id: 0, name: c })) } });
    const j = { id: 'x', itemKey: 'radarr:1', app: 'radarr', need: 'es', dir: path.join(dir, 'job'), candidate: { extraLang: true } };
    const res = await m.mergeOne(j, { path: target, fileId: 1 }, donor).then((r) => r, (e) => e);
    assert.ok(!(res instanceof Error), res.message);
    const args = mkv[0].join(' ');
    assert.match(args, /--language \d+:spa/, 'nová stopa má značku španělštiny');
    assert.match(args, /--sync \d+:80/, 'posunutá o naměřený rozdíl');
    assert.doesNotMatch(args, /--default-track(-flag)? \d+:(1|yes)\b.*Film\.SPANISH/, 'další dabing se nestává výchozí stopou');
    assert.deepStrictEqual(res.added?.lang, 'es');
    assert.strictEqual(refs[0], 2, 'referenční stopa je originál (EN), ne český dabing');

    // Soubor, který španělštinu už má, se nemění
    A.probe = async (f) => (f === donor ? probe(f, [tr(0, 'es', true)]) : probe(f, [tr(0, 'cs', true), tr(1, 'en'), tr(2, 'es')]));
    const again = await m.mergeOne(j, { path: target, fileId: 1 }, donor);
    assert.strictEqual(again.skipped, true);
    assert.strictEqual(mkv.length, 1, 'podruhé se nic nevyrábí');
  } finally {
    Object.assign(A, real);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
