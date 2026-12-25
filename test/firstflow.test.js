// Přidání nového obsahu od žádosti po hotový soubor: výběr prvního releasu, import balíku více sérií,
// série bez souborů a doplnění chybějícího jazyka hned po stažení.
const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const L = require('../src/lang');
const { FirstGrab, evaluateFirst, foreignLangs } = require('../src/firstgrab');
const { attachJobs } = require('../src/jobs');
const { Downloads } = require('../src/downloads');
const { DEFAULT_SETTINGS } = require('../src/store');
const W = require('../src/watch');

L.configure({ primary: 'cs', secondary: 'en', extra: '' });

const GB = 1024 ** 3;
const q = (res) => ({ quality: { quality: { name: `WEBDL-${res}p`, resolution: res, source: 'web' } } });
const rel = (guid, title, extra = {}) => ({ guid, indexerId: 1, indexer: 'X', title, seeders: 50, leechers: 0, size: 4 * GB, protocol: 'torrent', ...q(1080), rejections: [], languages: [], ...extra });
const storeOf = (settings = {}) => ({
  settings: { ...DEFAULT_SETTINGS, firstGrab: true, stagingDir: '/staging', ...settings },
  s: { items: {}, proposals: {}, downloads: {}, merges: {}, ignoredGuids: {}, badDonors: {}, watchSeries: {}, wantLangs: {}, firstGrab: { known: {}, primed: {}, queue: [], follow: {} } },
  logs: [],
  save() {},
  log(level, msg) { this.logs.push(msg); },
  countSearch() {},
});
const film = (extra = {}) => ({ key: 'radarr:1', app: 'radarr', arrId: 1, title: 'Film', year: 2026, origLang: 'en', missing: true, current: {}, ...extra });
const season = (n, extra = {}) => ({ key: `sonarr:7:${n}`, app: 'sonarr', arrId: 7, season: n, title: 'Seriál', origLang: 'en', missing: true, episodeCount: 8, current: { fileIds: [] }, ...extra });
const merging = { qbit: { enabled: true } }; // slučování stop je k dispozici
const order = (item, releases, ctx) => evaluateFirst(item, releases, ctx).candidates.map((c) => c.guid);

// --- Výběr prvního releasu ----------------------------------------------------------------------------

test('originál bez jazyka v názvu neprohraje s „Hindi + English“ v nižším rozlišení ani s italským dabingem', () => {
  const store = storeOf();
  const c = evaluateFirst(film(), [
    rel('hin720', 'Film 2026 720p NF WEB-DL [Hindi + English] Dual Audio x264', { ...q(720) }),
    rel('ita', 'Film 2026 1080 ENG ITA MultiSub x265 BluRay', { seeders: 200 }),
    rel('clean', 'Film.2026.1080p.NF.WEB.H264-GROUP', { seeders: 80 }),
    rel('weak', 'Film.2026.720p.WebRip.[Hin Eng.DDP5.1].x264', { ...q(720), seeders: 4 }),
  ], { store }).candidates;
  assert.deepStrictEqual(c.map((x) => x.guid), ['clean', 'ita', 'hin720', 'weak']);
  assert.deepStrictEqual(c.find((x) => x.guid === 'ita').foreign, ['it']);
  assert.match(c.find((x) => x.guid === 'hin720').notes.join(' '), /obsahuje i zvuk HI/);
  assert.deepStrictEqual(foreignLangs(['cs', 'en', 'ko', 'hi'], 'ko'), ['hi'], 'originál díla cizí jazyk není');
});

test('u dabingu jistota jazyka pořád rozhoduje: jistý CZ/EN release před odhadem z „MULTI“, i v nižším rozlišení', () => {
  const store = storeOf({ localIndexers: 'sktorrent' });
  assert.deepStrictEqual(order(film(), [
    rel('multi', 'Film 2026 MULTI 1080p WEB-DL', { indexer: 'SkTorrent', seeders: 300 }),
    rel('czen', 'Film (2026)(CZ/EN)[720p]', { ...q(720), seeders: 10 }),
  ], { store }), ['czen', 'multi']);
});

test('žádný release s oběma jazyky: vyhraje nejlepší obraz, ke kterému jde druhý jazyk přidat', () => {
  const store = storeOf();
  const releases = [rel('cz720', 'Film (2026)(CZ)[720p]', { ...q(720) }), rel('en1080', 'Film.2026.1080p.WEB-DL.x264')];
  const c = evaluateFirst(film(), releases, { store, ...merging }).candidates;
  assert.deepStrictEqual(c.map((x) => x.guid), ['en1080', 'cz720']);
  assert.deepStrictEqual(c[0].plan, { lang: 'cs', donor: 'Film (2026)(CZ)[720p]' });
  assert.match(c[0].notes.join(' '), /CZ zvuk se po stažení přidá z „Film \(2026\)\(CZ\)\[720p\]“/);
  assert.deepStrictEqual(c[1].plan, { lang: 'en', donor: 'Film.2026.1080p.WEB-DL.x264' });
  // Stejné rozlišení → napřed dabing (do něj se přidává originál)
  assert.deepStrictEqual(order(film(), [rel('en', 'Film.2026.1080p.WEB-DL.x264'), rel('cz', 'Film (2026)(CZ)[1080p]')], { store, ...merging }), ['cz', 'en']);
});

test('plán s přidáním stopy jen když to opravdu jde – jinak jako dřív dabing napřed', () => {
  const releases = [rel('cz720', 'Film (2026)(CZ)[720p]', { ...q(720) }), rel('en1080', 'Film.2026.1080p.WEB-DL.x264')];
  const first = (ctx, item = film(), list = releases) => evaluateFirst(item, list, ctx).candidates[0];
  assert.strictEqual(first({ store: storeOf() }).guid, 'cz720', 'bez qBittorrentu se stopy neslučují');
  assert.strictEqual(first({ store: storeOf({ mergeEnabled: false }), ...merging }).guid, 'cz720');
  assert.strictEqual(first({ store: storeOf({ stagingDir: '' }), ...merging }).guid, 'cz720', 'bez pracovní složky');
  // Release s oběma jazyky má přednost, i v nižším rozlišení – jedno stažení bez rizika, že stopy nesednou
  const both = [...releases, rel('czen720', 'Film (2026)(CZ/EN)[720p]', { ...q(720) })];
  assert.strictEqual(first({ store: storeOf(), ...merging }, film(), both).guid, 'czen720');
  // Dabing je k jiné verzi filmu → přidat nepůjde, plán není
  const cut = [rel('cz720', 'Film (2026)(CZ)[720p]', { ...q(720) }), rel('en1080', 'Film.2026.Extended.Cut.1080p.WEB-DL.x264')];
  const c = evaluateFirst(film(), cut, { store: storeOf(), ...merging }).candidates;
  assert.deepStrictEqual([c[0].guid, c[0].plan, c[1].plan], ['cz720', undefined, undefined]);
  // Mrtvý nebo příliš velký donor se nepočítá
  const dead = [rel('cz720', 'Film (2026)(CZ)[720p]', { ...q(720), seeders: 3, size: 40 * GB }), rel('en1080', 'Film.2026.1080p.WEB-DL.x264')];
  assert.strictEqual(evaluateFirst(film(), dead, { store: storeOf({ maxMovieSizeGB: 60 }), ...merging }).candidates.find((x) => x.guid === 'en1080').plan, undefined);
  // U položky s hledaným jazykem „jen EN“ se dabing nedoplňuje
  const store = storeOf();
  store.s.wantLangs['radarr:1'] = ['sec'];
  assert.strictEqual(evaluateFirst(film(), releases, { store, ...merging }).candidates.find((x) => x.guid === 'en1080').plan, undefined);
});

test('seriál: plán jen s balíkem téže série, balík více sérií ani jednotlivé epizody donor nejsou', () => {
  const store = storeOf();
  const pack = (guid, title, extra = {}) => rel(guid, title, { fullSeason: true, seasonNumber: 1, size: 12 * GB, ...extra });
  const c = evaluateFirst(season(1), [
    pack('en', 'Serial.S01.COMPLETE.1080p.NF.WEB.h264-MIXED'),
    pack('cz', 'Seriál S01 (CZ)[720p]', { ...q(720) }),
  ], { store, ...merging }).candidates;
  assert.deepStrictEqual([c[0].guid, c[0].plan?.lang], ['en', 'cs']);
  const none = evaluateFirst(season(1), [
    pack('en', 'Serial.S01.COMPLETE.1080p.NF.WEB.h264-MIXED'),
    pack('czmulti', 'Seriál S01-S03 (CZ)[720p]', { ...q(720), size: 30 * GB }),
    rel('czep', 'Seriál S01E01 (CZ)[720p]', { fullSeason: false, seasonNumber: 1 }),
  ], { store, ...merging }).candidates;
  assert.strictEqual(none.find((x) => x.guid === 'en').plan, undefined);
});

// --- Doplnění chybějícího jazyka po stažení -----------------------------------------------------------

function flow({ settings, movieFile } = {}) {
  const store = storeOf(settings);
  const queue = [];
  const history = [];
  const enqueued = [];
  const commands = [];
  let file = null;
  const radarr = {
    enabled: true,
    get: async (path) => {
      if (path === '/history/movie') return history;
      if (path === '/movie/1') return { id: 1, hasFile: Boolean(file), movieFile: file, runtime: 100 };
      throw new Error(`neočekávané ${path}`);
    },
    grab: async () => { history.unshift({ downloadId: 'OURS', sourceTitle: 'Film.2026.1080p.WEB-DL.x264', date: new Date().toISOString() }); },
    queue: async () => queue,
    removeFromQueue: async () => {},
    searchReleases: async () => [rel('en1080', 'Film.2026.1080p.WEB-DL.x264'), rel('cz720', 'Film (2026)(CZ)[720p]', { ...q(720) })],
    command: async (c) => { commands.push(c); },
  };
  const ctx = { store, radarr, sonarr: { enabled: false }, qbit: { enabled: true }, notify: { download: async () => {} }, searcher: { enqueue: (key, o) => enqueued.push([key, o.reason]) }, merger: { active: () => [] } };
  ctx.downloads = new Downloads(ctx);
  attachJobs(ctx);
  ctx.firstGrab = new FirstGrab(ctx);
  ctx.firstGrab.add({ key: 'radarr:1', app: 'radarr', arrId: 1, season: null, title: 'Film', year: 2026, origLang: 'en' });
  const imported = () => { file = movieFile || { id: 11, sceneName: 'Film.2026.1080p.WEB-DL.x264', mediaInfo: { audioLanguages: 'eng', videoCodec: 'x264' }, quality: q(1080).quality }; };
  return { ctx, store, queue, enqueued, commands, imported };
}
const mergeCand = (extra = {}) => ({ kind: 'merge', mergeLang: 'cs', tier: 3, confidence: 'sure', seeders: 40, ...extra });

test('žádost → nejlepší obraz → po importu se chybějící dabing hned hledá a přidání stopy jde bez ptaní', async () => {
  const { ctx, store, enqueued, imported } = flow({ settings: { autoGrab: 'off', autoWatchNew: 'off' } });
  await ctx.firstGrab.tick();
  const d = Object.values(store.s.downloads)[0];
  assert.strictEqual(d.title, 'Film.2026.1080p.WEB-DL.x264', 'EN 1080p, ne CZ 720p');
  assert.match(store.logs.join('\n'), /vybráno EN .*– CZ se přidá z jiného releasu/);
  assert.strictEqual(enqueued.length, 0);

  imported();
  await ctx.downloads.tick();
  const item = store.s.items['radarr:1'];
  assert.strictEqual(d.state, 'done');
  assert.ok(!item.missing && item.current.tier === 1);
  assert.deepStrictEqual(enqueued, [['radarr:1', 'dokončení prvního stažení']], 'hledá se hned, ne až při běžné kontrole');
  assert.match(store.logs.join('\n'), /staženo jako EN – hned hledám chybějící jazyk/);

  // Bez hlídání i bez automatiky: přidání stopy hlavního jazyka smí samo, nic jiného ne
  assert.strictEqual(W.autoAllowed(store, item, mergeCand()), true);
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ confidence: 'likely' })), true);
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ confidence: 'guess' })), false);
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ seeders: 2 })), false, 'málo seedů');
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ otherCut: true })), false, 'jiná verze filmu');
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ set: true })), false, 'sada torrentů epizod jen po schválení');
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ extraLang: true, mergeLang: 'es' })), false, 'další dabing ne');
  assert.strictEqual(W.autoAllowed(store, item, mergeCand({ extraLang: true, altAudio: true })), false);
  // Výměna souboru jen když jazyk zlepší (donor nesedl, zbyl release s dabingem) – i v nižším rozlišení
  assert.strictEqual(W.autoAllowed(store, item, { kind: 'language', tier: 3, confidence: 'sure', seeders: 40, lowerRes: true }), true);
  assert.strictEqual(W.autoAllowed(store, item, { kind: 'language', tier: 2, confidence: 'sure', seeders: 40 }), true, 'aspoň dabing');
  assert.strictEqual(W.autoAllowed(store, item, { kind: 'quality', tier: 1, confidence: 'sure', seeders: 40 }), false, 'stejný jazyk v lepší kvalitě ne');
  assert.strictEqual(W.autoAllowed(store, item, { kind: 'language', tier: 3, confidence: 'sure', seeders: 40, otherEdition: true }), false, 'jiná verze filmu ne');
  assert.strictEqual(W.autoAllowed(store, item, { kind: 'cutmatch', tier: 3, confidence: 'sure', seeders: 40 }), false);
  assert.strictEqual(W.autoAllowed(store, { ...item, key: 'radarr:2' }, mergeCand()), false, 'jiná položka');

  // Po 14 dnech, nebo s vypnutým nastavením, už ne
  store.s.firstGrab.follow['radarr:1'] = Date.now() - 1000;
  assert.strictEqual(W.autoAllowed(store, item, mergeCand()), false);
  store.s.firstGrab.follow['radarr:1'] = Date.now() + 1000;
  store.settings.firstGrabComplete = false;
  assert.strictEqual(W.autoAllowed(store, item, mergeCand()), false);
});

test('stažení s oběma jazyky nic dalšího nespouští; vypnuté dokončení taky ne', async () => {
  const both = flow({ movieFile: { id: 11, mediaInfo: { audioLanguages: 'cze/eng' }, quality: q(1080).quality } });
  await both.ctx.firstGrab.tick();
  both.imported();
  await both.ctx.downloads.tick();
  assert.deepStrictEqual(both.enqueued, []);
  assert.deepStrictEqual(both.store.s.firstGrab.follow, {});

  const off = flow({ settings: { firstGrabComplete: false } });
  await off.ctx.firstGrab.tick();
  off.imported();
  await off.ctx.downloads.tick();
  assert.deepStrictEqual(off.enqueued, []);
  assert.deepStrictEqual(off.store.s.firstGrab.follow, {});
});

test('další série už hlídaného seriálu se po stažení taky hned dohledává', () => {
  const store = storeOf({ autoWatchNew: 'auto' });
  const enqueued = [];
  const ctx = { store, searcher: { enqueue: (k) => enqueued.push(k) }, downloads: { active: () => [] } };
  const fg = new FirstGrab(ctx);
  const s2 = { ...season(2), missing: undefined, lastSearchedAt: new Date().toISOString(), current: { tier: 1, audioSource: 'mediainfo', fileIds: [5] }, firstRounds: 1, firstAvoid: ['x'] };
  store.s.watchSeries[7] = { auto: true };
  store.s.items[s2.key] = s2;
  assert.deepStrictEqual(W.watchFirst(store, [s2]), [], 'hlídání seriálu už běží – čas posledního hledání se nevynuluje');
  assert.deepStrictEqual(fg.followUp([s2]).map((x) => x.key), ['sonarr:7:2']);
  assert.deepStrictEqual(enqueued, ['sonarr:7:2']);
  assert.ok(!('firstAvoid' in s2) && !('firstRounds' in s2), 'pomocné údaje prvního stažení se uklidí');
  // Položka s hledaným jazykem „jen EN“ je hotová
  store.s.wantLangs['sonarr:7'] = ['sec'];
  assert.deepStrictEqual(fg.followUp([s2]), []);
});

test('když to nakonec stáhne Radarr sám, chybějící jazyk se pak doplní stejně', async () => {
  const { ctx, store, commands } = flow({ settings: { autoGrab: 'off' } });
  ctx.radarr.searchReleases = async () => [rel('dead', 'Film (2026)(CZ/EN)[1080p]', { seeders: 0 })];
  await ctx.firstGrab.tick();
  assert.deepStrictEqual(commands, [{ name: 'MoviesSearch', movieIds: [1] }]);
  assert.ok(!store.s.items['radarr:1'], 'položka předaná Radarru');
  const later = { key: 'radarr:1', app: 'radarr', arrId: 1, origLang: 'en', current: { tier: 1 } };
  assert.strictEqual(W.autoAllowed(store, later, mergeCand()), true);
  // Zrušené stažení nic neslibuje
  const cancelled = flow();
  await cancelled.ctx.firstGrab.tick();
  await cancelled.ctx.downloads.cancel(Object.values(cancelled.store.s.downloads)[0].id);
  assert.deepStrictEqual(cancelled.store.s.firstGrab.follow, {});
});

// --- Balík více sérií ---------------------------------------------------------------------------------

function packFlow({ manual = [], settings } = {}) {
  const store = storeOf(settings);
  const commands = [];
  const folders = [];
  const state = { files: [], queue: [], cmd: 'started' };
  const ep = (s, e) => ({ id: s * 100 + e, seasonNumber: s, episodeNumber: e });
  const sonarr = {
    enabled: true,
    get: async (path) => {
      if (path === '/episodefile') return state.files;
      if (path.startsWith('/command/')) return { status: state.cmd };
      if (path === '/history/series') return [];
      throw new Error(`neočekávané ${path}`);
    },
    queue: async () => state.queue,
    removeFromQueue: async () => {},
    manualImportList: async () => manual,
    manualImportFolder: async (folder, seriesId) => { folders.push([folder, seriesId]); return manual; },
    command: async (c) => { commands.push(c); return { id: 77 }; },
    searchReleases: async () => [],
  };
  const ctx = { store, sonarr, radarr: { enabled: false }, notify: { download: async () => {} }, searcher: { enqueue() {} }, merger: { active: () => [] } };
  ctx.downloads = new Downloads(ctx);
  attachJobs(ctx);
  ctx.firstGrab = new FirstGrab(ctx);
  for (const n of [1, 2, 3]) store.s.items[`sonarr:7:${n}`] = season(n);
  const d = {
    id: 'd1', first: true, active: true, state: 'downloading', app: 'sonarr', arrId: 7, season: 1, label: 'Seriál – 01.–03. série',
    itemKey: 'sonarr:7:1', itemKeys: ['sonarr:7:1', 'sonarr:7:2', 'sonarr:7:3'], seasons: [1, 2, 3], proposalId: 'p1',
    title: 'Serial S01-S03 (CZ/EN)[1080p]', guid: 'pack', candidate: { tier: 3, kind: 'first', arr: { quality: q(1080).quality, languages: [] } },
    prev: {}, prevFileIds: [], prevFileIdsByKey: { 'sonarr:7:1': [], 'sonarr:7:2': [], 'sonarr:7:3': [] }, grabbedAt: Date.now() - 3600e3, attempt: 1,
    parts: [{ guid: 'pack', title: 'Serial S01-S03 (CZ/EN)[1080p]', state: 'downloading', downloadId: 'A'.repeat(40), seenInQueue: true, lastSeenInQueue: Date.now() - 60e3, queueId: 5, outputPath: '/downloads/Serial.S01-S03' }],
  };
  store.s.downloads.d1 = d;
  store.s.proposals.p1 = { id: 'p1', first: true, itemKey: 'sonarr:7:1', status: 'grabbed', downloadId: 'd1', candidates: [] };
  const file = (s, e) => ({ id: s * 10 + e, seasonNumber: s, mediaInfo: { audioLanguages: 'cze/eng' }, quality: q(1080).quality });
  const pending = (s, e, rejections = [`Episode ${s}x0${e} was unexpected considering the Serial.S01-S03 folder name`]) => ({
    path: `/downloads/Serial.S01-S03/S0${s}/Serial.S0${s}E0${e}.mkv`, series: { id: 7 }, episodes: [ep(s, e)], quality: q(1080).quality, languages: [], rejections: rejections.map((reason) => ({ reason })),
  });
  return { ctx, store, d, state, commands, folders, file, pending };
}

test('balík více sérií: Sonarr naimportuje jen první sérii a stažení pustí z fronty → zbytek se doimportuje ze složky', async () => {
  const t = packFlow();
  t.state.files = [t.file(1, 1), t.file(1, 2)];
  const manual = [t.pending(2, 1), t.pending(2, 2), t.pending(3, 1), t.pending(1, 1, ['Episode file already imported at 12/25/2026']), { path: '/downloads/Serial.S01-S03/sample.mkv', series: { id: 7 }, episodes: [], rejections: [] }];
  t.ctx.sonarr.manualImportFolder = async (folder, seriesId) => { t.folders.push([folder, seriesId]); return manual; };

  await t.ctx.downloads.tick();
  assert.strictEqual(t.d.active, true, 'dokud import zbytku běží, stahování se neuzavírá (a torrent se nemaže)');
  assert.strictEqual(t.d.state, 'importing');
  assert.deepStrictEqual(t.folders, [['/downloads/Serial.S01-S03', 7]]);
  assert.strictEqual(t.commands.length, 1);
  assert.strictEqual(t.commands[0].name, 'ManualImport');
  assert.deepStrictEqual(t.commands[0].files.map((f) => f.episodeIds[0]), [201, 202, 301], 'jen série bez souborů; už naimportované a ukázka ne');
  assert.strictEqual(t.commands[0].files[0].downloadId, 'A'.repeat(40));
  assert.match(t.store.logs.join('\n'), /Sonarr naimportoval jen část balíku – importuji ještě 3 soubory pro 02\.–03\. sérii|importuji ještě 3 soubory/);

  await t.ctx.downloads.tick();
  assert.strictEqual(t.d.active, true, 'příkaz ještě běží');
  assert.strictEqual(t.commands.length, 1, 'import se nespouští podruhé');

  t.state.cmd = 'completed';
  t.state.files.push(t.file(2, 1), t.file(2, 2), t.file(3, 1));
  await t.ctx.downloads.tick();
  assert.strictEqual(t.d.state, 'done');
  assert.ok(!t.d.warning, t.d.warning);
  assert.ok([1, 2, 3].every((n) => !t.store.s.items[`sonarr:7:${n}`].missing), 'všechny tři série jsou v knihovně');
  assert.deepStrictEqual(t.store.s.firstGrab.queue, []);
  assert.ok(!t.commands.some((c) => c.name === 'SeasonSearch'), 'Sonarr nic znovu nehledá');
});

test('série, kterou balík opravdu nepřinesl: vlastní hledání bez toho balíku, Sonarr až po dvou kolech', async () => {
  const t = packFlow();
  t.state.files = [t.file(1, 1), t.file(2, 1)];
  await t.ctx.downloads.tick(); // ve složce nic dalšího není → import zbytku nemá co dělat
  assert.strictEqual(t.d.state, 'done');
  assert.match(t.d.warning, /03\. sér/);
  assert.deepStrictEqual(t.store.s.firstGrab.queue.map((j) => [j.key, j.reason]), [['sonarr:7:3', 'série zůstala bez souborů']]);
  assert.ok(!t.commands.some((c) => c.name === 'SeasonSearch'), 'Sonarr se zatím nevolá');
  const s3 = t.store.s.items['sonarr:7:3'];
  assert.ok(s3.missing);
  assert.deepStrictEqual(s3.firstAvoid, ['pack', 'serials01s03czen1080p']);

  // Nové hledání pro 3. sérii tentýž balík přeskočí – i z jiného indexeru
  const again = evaluateFirst(s3, [
    rel('pack', 'Serial S01-S03 (CZ/EN)[1080p]', { fullSeason: true, seasonNumber: 1, size: 30 * GB }),
    rel('pack2', 'Serial.S01-S03.(CZ/EN).[1080p]', { fullSeason: true, seasonNumber: 1, size: 30 * GB, indexerId: 9 }),
    rel('s3', 'Serial S03 (CZ/EN)[1080p]', { fullSeason: true, seasonNumber: 3, size: 10 * GB }),
  ], { store: t.store });
  assert.deepStrictEqual(again.candidates.map((c) => c.guid), ['s3']);
  assert.strictEqual(again.stats.ignored, 2);

  // Druhé kolo ještě vlastní, třetí už Sonarr
  await t.ctx.firstGrab.requeue(s3, 'balík sérii neobsahoval', { guid: 'other', title: 'Jiný balík' });
  assert.strictEqual(s3.firstRounds, 2);
  assert.ok(t.store.s.items['sonarr:7:3']);
  await t.ctx.firstGrab.requeue(s3, 'balík sérii neobsahoval', { guid: 'third', title: 'Třetí' });
  assert.deepStrictEqual(t.commands.filter((c) => c.name === 'SeasonSearch'), [{ name: 'SeasonSearch', seriesId: 7, seasonNumber: 3 }]);
  assert.ok(!t.store.s.items['sonarr:7:3'], 'položka předaná Sonarru');
});

test('balík zablokovaný ve frontě („was unexpected considering … folder name“) se vynuceně naimportuje celý', async () => {
  const t = packFlow();
  const manual = [t.pending(1, 1, ['Not an upgrade for existing episode file(s)']), t.pending(2, 1), t.pending(3, 1), t.pending(2, 2, ['Episode file already imported at 12/25/2026']), t.pending(3, 2, ['Unknown Series'])];
  t.ctx.sonarr.manualImportList = async () => manual;
  await t.ctx.downloads.forceImport(t.d, t.d.parts[0]);
  assert.deepStrictEqual(t.commands[0].files.map((f) => f.episodeIds[0]), [101, 201, 301]);
  // U běžného stažení jedné série to důvod k vynucení není
  const single = packFlow();
  single.d.seasons = null;
  single.ctx.sonarr.manualImportList = async () => [single.pending(2, 1)];
  await single.ctx.downloads.forceImport(single.d, single.d.parts[0]);
  assert.deepStrictEqual(single.commands, []);
});

test('import zbytku balíku, který nejde spustit, stahování nezasekne', async () => {
  const t = packFlow();
  t.state.files = [t.file(1, 1)];
  t.ctx.sonarr.manualImportFolder = async () => { throw new Error('sonarr GET /manualimport → HTTP 500'); };
  await t.ctx.downloads.tick();
  assert.strictEqual(t.d.state, 'done');
  assert.match(t.store.logs.join('\n'), /zbytek balíku \(.*\) se nepodařilo naimportovat: sonarr GET \/manualimport → HTTP 500/);
  assert.deepStrictEqual(t.store.s.firstGrab.queue.map((j) => j.key), ['sonarr:7:2', 'sonarr:7:3']);
  // Bez známé složky (starší záznam, qBittorrent nedostupný) taky ne
  const noFolder = packFlow();
  noFolder.state.files = [noFolder.file(1, 1)];
  delete noFolder.d.parts[0].outputPath;
  await noFolder.ctx.downloads.tick();
  assert.strictEqual(noFolder.d.state, 'done');
  assert.deepStrictEqual(noFolder.folders, []);
});

test('náhrada za mrtvý balík pokrývá jen část sérií: zbylé jdou do vlastního hledání, ne Sonarru', async () => {
  const t = packFlow();
  const rest = await t.ctx.downloads.returnUncovered(t.d, { id: 'd2', itemKey: 'sonarr:7:1', itemKeys: ['sonarr:7:1'] }, 'mrtvý torrent');
  assert.deepStrictEqual(rest, ['sonarr:7:2', 'sonarr:7:3']);
  assert.deepStrictEqual(t.store.s.firstGrab.queue.map((j) => j.key), ['sonarr:7:2', 'sonarr:7:3']);
  assert.deepStrictEqual(t.commands, []);
  assert.ok(t.store.s.items['sonarr:7:2'].missing && t.store.s.items['sonarr:7:3'].missing);
});
