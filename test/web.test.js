const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const fs = require('node:fs');
const path = require('node:path');
const { fold, textCompare, compareValues, copyText, calendarDays, labelCut } = require('../public/lib');

const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

test('Knihovna: hledání bez diakritiky a české řazení', () => {
  assert.strictEqual(fold('Pelíšky – Šakalí léta'), 'pelisky – sakali leta');
  assert.ok(fold('Příběh hraček').includes(fold('pribeh')));
  assert.strictEqual(fold(null), '');
  const names = ['Žralok', 'Chobotnice', 'Hrad', 'Čaroděj', 'cesta', 'Zámek', 'Film 10', 'Film 9'];
  assert.deepStrictEqual(names.sort((a, b) => textCompare(a, b, 'cs')), ['cesta', 'Čaroděj', 'Film 9', 'Film 10', 'Hrad', 'Chobotnice', 'Zámek', 'Žralok']);
  assert.strictEqual(compareValues(3, 1), 1);
  assert.strictEqual(compareValues('', '2026-10-19'), -1);
});

// Falešný dokument pro náhradní kopírování přes textarea
function fakeDoc({ copyOk = true } = {}) {
  const doc = {
    copied: null, added: 0, removed: 0,
    body: { appendChild: () => { doc.added++; } },
    createElement: () => {
      const ta = { style: {}, setAttribute() {}, select() { doc.selected = ta.value; }, remove() { doc.removed++; } };
      return ta;
    },
    execCommand: (cmd) => { if (cmd === 'copy' && copyOk) doc.copied = doc.selected; return copyOk; },
  };
  return doc;
}

test('kopírování: bez navigator.clipboard (web po http) se použije textarea', async () => {
  const doc = fakeDoc();
  assert.strictEqual(await copyText('http://updaterr:8080/api/webhook/radarr', { nav: {}, doc }), true);
  assert.strictEqual(doc.copied, 'http://updaterr:8080/api/webhook/radarr');
  assert.strictEqual(doc.removed, 1, 'textarea po sobě uklidí');
  // Clipboard API odmítne (chybí oprávnění) → taky náhradní cesta
  const doc2 = fakeDoc();
  const nav = { clipboard: { writeText: async () => { throw new Error('NotAllowedError'); } } };
  assert.strictEqual(await copyText('x', { nav, doc: doc2 }), true);
  assert.strictEqual(doc2.copied, 'x');
  // Clipboard API funguje → textarea se nepoužije
  const doc3 = fakeDoc();
  let got = null;
  assert.strictEqual(await copyText('y', { nav: { clipboard: { writeText: async (t) => { got = t; } } }, doc: doc3 }), true);
  assert.strictEqual(got, 'y');
  assert.strictEqual(doc3.added, 0);
  assert.strictEqual(await copyText('z', { nav: {}, doc: fakeDoc({ copyOk: false }) }), false);
  // Otevřený modální dialog („Co je nového“): zbytek stránky je netečný, textarea musí do dialogu
  const doc4 = fakeDoc();
  let inDialog = 0;
  doc4.querySelector = (sel) => (sel === 'dialog[open]' ? { appendChild: () => { inDialog++; } } : null);
  assert.strictEqual(await copyText('git pull', { nav: {}, doc: doc4 }), true);
  assert.deepStrictEqual([inDialog, doc4.added], [1, 0], 'textarea je v dialogu, ne v body');
  // Původní vzhled má stejnou funkci
  const doc5 = fakeDoc();
  doc5.querySelector = () => null;
  assert.strictEqual(await require('../public-classic/lib').copyText('x', { nav: {}, doc: doc5 }), true);
  assert.strictEqual(doc5.added, 1, 'bez dialogu do body');
});

test('Zálohy: „dnes / zítra / za N dní“ se počítá podle kalendářních dní, ne po 24 hodinách', () => {
  const now = new Date(2027, 0, 1, 9, 0).getTime();
  const at = (...a) => new Date(...a).getTime();
  for (const days of [calendarDays, require('../public-classic/lib').calendarDays]) {
    assert.strictEqual(days(at(2027, 0, 1, 23, 0), now), 0, 'dnes večer není zítra');
    assert.strictEqual(days(at(2027, 0, 2, 0, 30), now), 1);
    assert.strictEqual(days(at(2027, 0, 2, 16, 0), now), 1, 'za 31 hodin je pořád zítra');
    assert.strictEqual(days(at(2027, 0, 3, 8, 0), now), 2);
    assert.strictEqual(days(at(2026, 11, 31, 22, 0), now), -1);
    // přes změnu času má den 23 nebo 25 hodin
    assert.strictEqual(days(at(2027, 2, 29, 12, 0), at(2027, 2, 27, 12, 0)), 2);
  }
});

test('Log: název položky s dvojtečkou se pozná celý', () => {
  const labels = new Set(['Avatar: The Way of Water (2022)', 'Heat (1995)', 'Avatar']);
  const cut = (msg) => { const i = labelCut(msg, (s) => labels.has(s)); return i > 0 ? msg.slice(0, i) : null; };
  assert.strictEqual(cut('Heat (1995): nic lepšího'), 'Heat (1995)');
  assert.strictEqual(cut('Avatar: The Way of Water (2022): návrh – nejlepší CZ + EN'), 'Avatar', 'první známý název zleva');
  labels.delete('Avatar');
  assert.strictEqual(cut('Avatar: The Way of Water (2022): návrh – nejlepší CZ + EN'), 'Avatar: The Way of Water (2022)');
  assert.strictEqual(cut('Dune: Part Two (2024): nic lepšího'), null, 'neznámá položka');
  assert.strictEqual(cut('Knihovna synchronizována'), null);
  assert.strictEqual(cut(': zpráva bez názvu'), null);
});

test('web: opravy platí v obou vzhledech', () => {
  for (const d of ['public', 'public-classic']) {
    const app = fs.readFileSync(path.join(__dirname, '..', d, 'app.js'), 'utf8');
    assert.ok(app.includes('aboutSection()'), `${d}: sekce Informace`);
    assert.ok(app.includes('(s.groups || []).map('), `${d}: sekce bez polí`);
    assert.match(app, /S\.ov\?\.version\]\)\) renderSettings\(\)/, `${d}: nová verze serveru překreslí Nastavení`);
    assert.match(app, /fold\(l\.msg\)\.includes\(q\)/, `${d}: filtr logu bez diakritiky`);
    assert.match(app, /S\.drawer && !\$\('dialog\[open\]'\)\) closeDrawer\(\)/, `${d}: Esc v dialogu nezavírá detail`);
    assert.ok(!/\.innerHTML !== /.test(app), `${d}: porovnání s innerHTML nikdy nesedí (prohlížeč HTML přepíše) – setHtml`);
    assert.match(app, /sent\.startsWith\('https:\/\/github\.com\/'\)/, `${d}: adresa repozitáře jen z GitHubu`);
  }
});

test('web: záložky mají jméno i bez textu, přepínače se na mobilu zalamují, notifikace otevře návrh s filtrem Vše', () => {
  const html = pub('index.html');
  const tabs = html.match(/<button data-tab="[^"]+"[^>]*>/g);
  assert.strictEqual(tabs.length, 6);
  for (const b of tabs) assert.match(b, /aria-label="[^"]+"/, b);
  assert.ok(html.includes('src="lib.js"'), 'lib.js se načítá (app.js načte i18n.js až po překladech)');

  const css = pub('style.css');
  const mobile = css.slice(css.indexOf('@media (max-width: 760px)'));
  assert.match(mobile, /\.segmented \{[^}]*flex-wrap: wrap/);

  const app = pub('app.js');
  const open = app.slice(app.indexOf('function openProposal'), app.indexOf('function showTab'));
  assert.match(open, /S\.propFilter = 'all'/);
  assert.match(pub('notifications.js'), /openProposal\(l\.proposal\)/);
  assert.match(app, /openProposal\(m\[1\], false\)/, 'odkaz #p=… taky');
  assert.ok(!/navigator\.clipboard/.test(app), 'kopírování jen přes copyText');
  assert.match(app, /fold\(i\.label\)\.includes\(q\)/);
});

test('Nastavení: každé nastavení je ve webu právě jednou a má svou skupinu v menu', () => {
  const { DEFAULT_SETTINGS } = require('../src/store');
  const app = pub('app.js');
  const ui = app.slice(app.indexOf('const TORRENT_KEYS'), app.indexOf('const SET_FIELDS'));
  // Jen z .env / docker-compose, ve webu se nenastavují
  const envOnly = ['stagingDir', 'stagingDirRadarr', 'stagingDirSonarr', 'qbitCategory', 'nzbgetCategory'];
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    const n = (ui.match(new RegExp(`'${k}'`, 'g')) || []).length;
    if (envOnly.includes(k)) assert.strictEqual(n, 0, `${k} se ve webu nenastavuje`);
    else assert.ok(n >= 1, `${k} ve webu chybí`);
    assert.ok((ui.match(new RegExp(`\\bk2?: '${k}'`, 'g')) || []).length <= 1, `${k} je ve webu dvakrát`);
  }
  const groups = [...ui.matchAll(/\['(\w+)', t\('settings\.group\.\w+'\)\]/g)].map((m) => m[1]);
  assert.deepStrictEqual(groups, ['look', 'dl', 'files', 'sys']);
  const secs = [...ui.matchAll(/\{ id: '(\w+)', grp: '(\w+)'/g)];
  assert.strictEqual(secs.length, 14);
  for (const [, id, grp] of secs) assert.ok(groups.includes(grp), `${id} má neznámou skupinu ${grp}`);
  // Jedna sekce na obrazovku: bez hledání je vidět jen vybraná
  assert.match(app, /sec\.hidden = q \? !secHit : sec\.dataset\.sec !== S\.setSec/);
});

test('Nastavení: volba „kdy torrent smazat“ pozná současné hodnoty a starší kombinaci nechá být', () => {
  const app = pub('app.js');
  const src = app.slice(app.indexOf('const TORRENT_KEYS'), app.indexOf('const SETTINGS_UI'));
  const t = (k) => k;
  // eslint-disable-next-line no-new-func
  const { TORRENT_MODE, TORRENT_KEYS } = new Function('t', `${src}; return { TORRENT_MODE, TORRENT_KEYS };`)(t);
  const which = (v) => TORRENT_MODE.find((o) => o[4](v))?.[0] ?? null;
  const base = { mergeDeleteDonor: true, qbitRemoveImported: true, seedRespectIndexer: false, qbitKeepTorrents: false };
  assert.deepStrictEqual(TORRENT_KEYS.sort(), Object.keys(base).sort());
  assert.strictEqual(which(base), 'now', 'výchozí nastavení = smazat hned');
  assert.strictEqual(which({ ...base, seedRespectIndexer: true }), 'seed');
  assert.strictEqual(which({ ...base, qbitKeepTorrents: true, mergeDeleteDonor: false }), 'never', '„nikdy“ má přednost před čímkoli');
  assert.strictEqual(which({ ...base, mergeDeleteDonor: false }), null, 'donory nemazat, importované ano = vlastní kombinace');
  // Každá volba po výběru odpovídá sama sobě
  for (const [id, , , set] of TORRENT_MODE) assert.strictEqual(which({ ...base, ...set }), id);
});

test('přepínač vzhledu: původní web je úplný, oba mají tlačítko a server vybírá podle cookie', () => {
  const dir = path.join(__dirname, '..');
  const list = (d) => fs.readdirSync(path.join(dir, d), { recursive: true }).map(String).filter((f) => /\.\w+$/.test(f)).sort();
  assert.deepStrictEqual(list('public-classic'), list('public'), 'původní vzhled má všechny soubory, které web načítá');
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  for (const [d, to] of [['public', 'classic'], ['public-classic', 'new']]) {
    assert.match(read(`${d}/index.html`), /id="ui-switch"/, `${d}: tlačítko v záhlaví`);
    assert.ok(read(`${d}/app.js`).includes(`ui=${to}; path=/`), `${d}: přepíná na ${to}`);
    for (const l of ['cs', 'en']) assert.ok(JSON.parse(read(`${d}/locales/${l}.json`))['nav.uiSwitch'], `${d}/${l}: popisek`);
  }
  const server = read('src/server.js');
  assert.match(server, /ui=classic/);
  assert.match(server, /Vary: 'Cookie'/, 'stejná adresa, jiný obsah → nesmí se míchat v mezipaměti');
  assert.match(read('Dockerfile'), /COPY public-classic \.\/public-classic/);
  // Cookie musí sedět přesně – „ui=classical“ ani „xui=classic“ původní vzhled nezapnou
  const re = /(?:^|;\s*)ui=classic(?:;|$)/;
  assert.ok(re.test('a=1; ui=classic') && re.test('ui=classic; b=2'));
  assert.ok(!re.test('ui=classical') && !re.test('xui=classic') && !re.test('ui=new'));
});

test('texty: angličtina a čeština mají stejné klíče a stejné proměnné, každý použitý klíč pro Usenet existuje', () => {
  const root = path.join(__dirname, '..');
  const vars = (v) => [...new Set((typeof v === 'object' ? Object.values(v) : [v]).flatMap((x) => x.match(/\{\w+\}/g) || []))].sort();
  const load = (d, l) => JSON.parse(fs.readFileSync(path.join(root, d, `${l}.json`), 'utf8'));
  for (const d of ['src/locales', 'public/locales', 'public-classic/locales']) {
    const [en, cs] = [load(d, 'en'), load(d, 'cs')];
    assert.deepStrictEqual(Object.keys(cs).sort(), Object.keys(en).sort(), d);
    for (const k of Object.keys(en).filter((x) => /usenet|nzb|^donor\.|^merge\.set\./i.test(x))) assert.deepStrictEqual(vars(cs[k]), vars(en[k]), `${d}: ${k}`);
  }
  const en = load('src/locales', 'en');
  const code = ['nzbget', 'usenet', 'donors', 'merge', 'search', 'server', 'notify'].map((f) => fs.readFileSync(path.join(root, 'src', `${f}.js`), 'utf8')).join('\n');
  for (const [, k] of code.matchAll(/\bt\('([a-z][\w.]+)'/gi)) assert.ok(k in en, k);
  for (const [, k] of code.matchAll(/setKey\('([\w.]+)'/g)) assert.ok(k in en && `${k}.usenet` in en, k);
  const { verdict } = require('../src/nzbget');
  for (const s of ['FAILURE/PAR', 'FAILURE/UNPACK', 'FAILURE/HEALTH', 'FAILURE/BAD', 'FAILURE/SCAN', 'FAILURE/MOVE', 'WARNING/PASSWORD', 'WARNING/SPACE', 'DELETED/DUPE', 'X/Y']) {
    assert.ok(`nzbget.why.${verdict({ Status: s }).why}` in en, s);
  }
});
