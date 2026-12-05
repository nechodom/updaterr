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
