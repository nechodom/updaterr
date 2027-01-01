const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const L = require('../src/lang');
const { Searcher, evaluateReleases, evaluateEpisodeSet, basicReject, judge, arrange } = require('../src/search');
const { autoAllowed } = require('../src/watch');
const { DEFAULT_SETTINGS } = require('../src/store');

const GB = 1024 ** 3;
const mkStore = (settings = {}, s = {}) => ({
  settings: { ...DEFAULT_SETTINGS, ...settings },
  s: { ignoredGuids: {}, items: {}, watchSeries: {}, badDonors: {}, proposals: {}, ...s },
  log() {}, save() {}, countSearch() {}, canSearchToday: () => true,
});
const rel = (guid, title, res = 1080, extra = {}) => ({ guid, indexerId: 1, indexer: 'SkTorrent', title, seeders: 40, leechers: 0, size: 8 * GB, protocol: 'torrent',
  quality: { quality: { name: `Bluray-${res}p`, resolution: res, source: 'bluray' } }, languages: [], rejections: [], ...extra });
const film = (current = {}) => ({
  key: 'radarr:1', app: 'radarr', arrId: 1, title: 'Film', year: 2020, origLang: 'en',
  current: { tier: 1, audio: 'eng', audioSource: 'mediainfo', quality: 'Bluray-1080p', res: 1080, qrank: 35, fileIds: [1], sceneName: 'Film.2020.1080p.BluRay.x264-GRP', truncated: null, ...current },
});

test('slova CAM / 3D / SBS v názvu díla nejsou odpad, za názvem ano', () => {
  const ctx = { store: mkStore() };
  for (const t of ['Cam.2018.1080p.NF.WEB-DL.DDP5.1.x264-NTG', 'Cam (2018)(CZ/EN)[1080p]', 'Jackass.3D.2010.1080p.BluRay.x264-GRP', 'Piranha 3D (2010)(CZ/EN)[1080p]',
    'Show.S01.1080p.SBS.WEB-DL.AAC2.0.H.264-GRP', 'Show.S01E05.Hidden.Cam.1080p.WEB.H264-GRP']) {
    assert.strictEqual(basicReject(rel('a', t), ctx), null, t);
    assert.strictEqual(L.JUNK_RE.test(t), false, t);
  }
  for (const t of ['Film (2020)(CZ/EN)[1080p][CAM]', 'Film.2020.1080p.HDCAM.x264-GRP', 'Film.2020.HDTS.1080p.x264-GRP', 'Avatar.2009.3D.HSBS.1080p.BluRay', 'Film.2010.1080p.SBS.x264',
    'Cam.2018.CAM.x264-GRP', 'Show.S01E05.Hidden.Place.720p.HDTS', 'Film HDCAM x264', 'Film.HDCAM.1080p.x264-GRP', 'Film TELESYNC 720p x264']) {
    assert.strictEqual(basicReject(rel('a', t), ctx), 'junk', t);
    assert.strictEqual(L.JUNK_RE.test(t), true, t);
  }
});

test('jen primární jazyk: lepší rozlišení s druhým jazykem navíc je taky upgrade kvality', () => {
  const st = { ...DEFAULT_SETTINGS, qualityUpgrades: true, maxResolution: 2160 };
  const sc = (t) => L.wantScore(t, ['pri'], 'en');
  const cur = { tier: 2, res: 1080, tierCounts: [0, 0, 1, 0] };
  assert.strictEqual(judge(cur, 2, 2160, st, sc, { langs: ['pri'] }).kind, 'quality');
  assert.strictEqual(judge(cur, 3, 2160, st, sc, { langs: ['pri'] }).kind, 'quality', 'CZ + EN 2160p');
  assert.strictEqual(judge(cur, 3, 1080, st, sc, { langs: ['pri'] }), null, 'stejné rozlišení nic nepřináší');
  assert.strictEqual(judge({ ...cur, tier: 3 }, 2, 2160, st, sc, { langs: ['pri'] }), null, 'o druhý jazyk se kvůli kvalitě nepřichází');
  // bez omezení jazyků jako dřív: stejná úroveň
  assert.strictEqual(judge({ ...cur, tier: 3 }, 2, 2160, st), null);
  assert.strictEqual(judge(cur, 2, 2160, st).kind, 'quality');
  const ctx = { store: mkStore({ qualityUpgrades: true, maxResolution: 2160 }, { wantLangs: { 'radarr:1': ['pri'] } }) };
  const r = evaluateReleases(film({ tier: 2, audio: 'cze' }), [rel('czen', 'Film.2020.2160p.BluRay.CZ.EN-GRP', 2160), rel('cz', 'Film.2020.2160p.BluRay.CZ-GRP', 2160, { seeders: 20 })], ctx);
  assert.deepStrictEqual(r.candidates.map((c) => c.guid), ['czen', 'cz']);
});

test('odhadnutý MULTI z místního trackeru nepředběhne jisté přidání zvuku a neblokuje automatiku', () => {
  const store = mkStore({ mergeEnabled: true, stagingDir: '/staging', autoGrab: 'any', localIndexers: 'sktorrent' });
  const ctx = { store, qbit: { enabled: true }, busyKeys: () => new Set() };
  const item = film();
  const { candidates, merges } = evaluateReleases(item, [rel('multi', 'Film.2020.MULTi.1080p.BluRay.x264-GRP'), rel('cz', 'Film (2020)(CZ)[1080p]', 1080, { size: 6 * GB })], ctx);
  assert.deepStrictEqual(candidates.map((c) => `${c.guid}:${c.confidence}`), ['multi:guess', 'cz:sure']);
  const top = arrange(candidates, merges);
  assert.deepStrictEqual([top[0].guid, top[0].kind], ['cz', 'merge']);
  assert.strictEqual(autoAllowed(store, item, top[0]), true);
  // jistá výměna za CZ + EN ve stejném rozlišení zůstává před přidáním zvuku
  const sure = evaluateReleases(item, [rel('czen', 'Film (2020)(CZ/EN)[1080p]'), rel('cz', 'Film (2020)(CZ)[1080p]', 1080, { size: 6 * GB })], ctx);
  assert.strictEqual(arrange(sure.candidates, sure.merges)[0].guid, 'czen');
});

test('sada epizod: release dvou epizod, který jedné zhorší jazyk, nese varování', () => {
  const ctx = { store: mkStore() };
  const item = { key: 'sonarr:10:1', app: 'sonarr', arrId: 10, season: 1, title: 'Show', origLang: 'en', episodeCount: 2,
    current: { tier: 1, res: 1080, qrank: 33, audioSource: 'mediainfo', files: 2, tierCounts: [0, 1, 0, 1] } };
  const file = (id, audio) => ({ id, mediaInfo: { audioLanguages: audio }, quality: { quality: { name: 'WEBDL-1080p', resolution: 1080, source: 'web' } } });
  const files = { 1: file(1, 'eng'), 2: file(2, 'cze/eng') };
  const episodes = [1, 2].map((n) => ({ id: 587 + n, seasonNumber: 1, episodeNumber: n, hasFile: true, episodeFileId: n }));
  const ep = (guid, nums, title) => rel(guid, title, 1080, { fullSeason: false, size: 2 * GB, mappedSeasonNumber: 1,
    mappedEpisodeInfo: nums.map((x) => ({ id: 587 + x, seasonNumber: 1, episodeNumber: x })) });
  const set = evaluateEpisodeSet(item, [ep('e12', [1, 2], 'Show S01E01-02 (CZ)[1080p]')], ctx, { episodes, files });
  assert.strictEqual(set.tier, 2);
  assert.strictEqual(set.worsens, 1);
  assert.ok(set.warnings.some((w) => w.startsWith('zhorší 1 epizodu')), set.warnings.join());
  // release jen pro E01 nic nezhorší
  const one = evaluateEpisodeSet(item, [ep('e1', [1], 'Show S01E01 (CZ)[1080p]')], ctx, { episodes, files });
  assert.strictEqual(one.worsens, undefined);
  assert.deepStrictEqual(one.warnings, []);
});

test('výpadek Radarru při hledání: položka se nepočítá jako prohledaná, hledání chvíli počká', async () => {
  const item = film();
  const store = mkStore({}, { items: { [item.key]: item } });
  const ctx = { store, radarr: { searchReleases: async () => { throw new Error('fetch failed'); } }, sonarr: {}, busyKeys: () => new Set() };
  const s = new Searcher(ctx);
  await s.tick();
  assert.strictEqual(item.lastSearchedAt, undefined, 'příště se zkusí znovu, ne až za recheckDays');
  assert.strictEqual(item.lastResult.error, 'fetch failed');
  assert.ok(s.lastAutoAt > Date.now() + 60e3, 'další plánované hledání až za pár minut');
  await s.tick();
  assert.strictEqual(item.lastSearchedAt, undefined, 'během čekání se nehledá');
  // jiná chyba (třeba rozbitá odpověď) se počítá jako hledání, ať se položka nezkouší pořád dokola
  ctx.radarr.searchReleases = async () => { throw new Error('Unexpected token < in JSON'); };
  s.lastAutoAt = 0;
  await s.tick();
  assert.ok(item.lastSearchedAt);
});
