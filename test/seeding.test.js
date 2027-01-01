const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const { Seeding, criteriaOf, satisfied } = require('../src/seeding');
const { plan } = require('../src/cleanup');
const { DEFAULT_SETTINGS, validateSettings } = require('../src/store');

const indexer = (id, fields) => ({ id, fields: Object.entries(fields).map(([name, value]) => ({ name, value })) });

function mk(settings = {}, torrents = []) {
  const calls = [];
  const logs = [];
  const qbit = {
    enabled: true,
    list: torrents,
    async byTag(tag) { return this.list.find((t) => t.tag === tag) || null; },
    async byHashes(hs) { return this.list.filter((t) => hs.includes(t.hash)); },
    async delete(hash, files) { calls.push(['delete', hash, files]); this.list = this.list.filter((t) => !String(hash).split('|').includes(t.hash)); },
    async setShareLimits(hash, o) { calls.push(['limits', hash, o]); },
  };
  const store = { settings: { ...DEFAULT_SETTINGS, ...settings }, s: {}, save() {}, log(level, msg) { logs.push(msg); } };
  const arr = { enabled: true, async get() { return [indexer(1, { 'seedCriteria.seedRatio': 1.5, 'seedCriteria.seedTime': 120, 'seedCriteria.seasonPackSeedTime': 600 }), indexer(2, {})]; } };
  const ctx = { store, qbit, radarr: arr, sonarr: arr };
  return { ctx, seeding: new Seeding(ctx), calls, logs, qbit, store };
}

test('požadavky indexeru: poměr, doba, balík sezóny bere delší dobu, nic = null', () => {
  const i = indexer(1, { 'seedCriteria.seedRatio': 2, 'seedCriteria.seedTime': 60, 'seedCriteria.seasonPackSeedTime': 300 });
  assert.deepStrictEqual(criteriaOf(i), { ratio: 2, minutes: 60 });
  assert.deepStrictEqual(criteriaOf(i, { pack: true }), { ratio: 2, minutes: 300 });
  assert.deepStrictEqual(criteriaOf(indexer(1, { 'seedCriteria.seedTime': 60 }), { pack: true }), { ratio: null, minutes: 60 });
  assert.strictEqual(criteriaOf(indexer(1, { 'seedCriteria.seedRatio': null, 'seedCriteria.seedTime': 0 })), null);
  assert.strictEqual(criteriaOf(undefined), null);
});

test('splněno je při dosažení poměru NEBO doby; bez požadavků vždy', () => {
  const c = { ratio: 1.5, minutes: 120 };
  assert.strictEqual(satisfied({ ratio: 0.2, seeding_time: 60 }, c), false);
  assert.strictEqual(satisfied({ ratio: 1.5, seeding_time: 60 }, c), true);
  assert.strictEqual(satisfied({ ratio: 0.2, seeding_time: 7200 }, c), true);
  assert.strictEqual(satisfied({ ratio: 0 }, null), true);
});

test('výchozí nastavení: torrent se smaže hned a na indexery se nikdo neptá (dosavadní chování)', async () => {
  const { seeding, calls } = mk({}, [{ hash: 'aa', tag: 'ujob-1', progress: 1, ratio: 0 }]);
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'aa', tag: 'ujob-1' }), 'deleted');
  assert.deepStrictEqual(calls, [['delete', 'aa', true]]);
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, tag: 'ujob-nic' }), 'gone');
});

test('nikdy nemazat: torrent zůstane i po chybě a dostane zpět globální limity seedování', async () => {
  const { seeding, calls } = mk({ qbitKeepTorrents: true }, [{ hash: 'aa', tag: 'ujob-1', progress: 0.3, ratio: 0 }]);
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'aa', tag: 'ujob-1', remove: true }), 'kept');
  assert.deepStrictEqual(calls, [['limits', 'aa', {}]]);
});

test('donor, který má zůstat (remove: false), dostane limity podle indexeru', async () => {
  const { seeding, calls } = mk({ seedRespectIndexer: true }, [{ hash: 'aa', tag: 'ujob-1', progress: 1, ratio: 0 }]);
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, tag: 'ujob-1', remove: false }), 'kept');
  assert.deepStrictEqual(calls, [['limits', 'aa', { ratio: 1.5, minutes: 120, inactive: -1 }]]);
});

test('požadavky indexeru: dostažený torrent se podrží a smaže až po doseedování, nedostažený hned', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-seed-'));
  const donor = path.join(dir, 'donor');
  fs.mkdirSync(donor);
  fs.writeFileSync(path.join(donor, 'a.mkv'), 'x');
  const { seeding, calls, logs, qbit, store } = mk({ seedRespectIndexer: true }, [
    { hash: 'aa', tag: 'ujob-1', progress: 1, ratio: 0.1, seeding_time: 60, name: 'Donor' },
    { hash: 'bb', tag: 'ujob-2', progress: 0.4, ratio: 0 },
    { hash: 'cc', tag: 'ujob-3', progress: 1, ratio: 0 },
  ]);
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'aa', tag: 'ujob-1', dir: donor, root: dir, label: 'Film' }), 'held');
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'bb', tag: 'ujob-2' }), 'deleted', 'nedostažený torrent žádné požadavky neplní');
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 2, hash: 'cc', tag: 'ujob-3' }), 'deleted', 'indexer bez požadavků');
  assert.deepStrictEqual(Object.keys(store.s.seedHolds), ['aa']);
  assert.match(logs[0], /zůstává v qBittorrentu.*poměr 1.5 nebo 2 h/);
  // Podruhé (úklid celé úlohy) se nic nezdvojí
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'aa', tag: 'ujob-1', dir: donor, root: dir, label: 'Film' }), 'held');
  assert.strictEqual(logs.length, 1);

  await seeding.tick();
  assert.ok(fs.existsSync(donor), 'ještě nedoseedováno');
  qbit.list.find((t) => t.hash === 'aa').seeding_time = 3 * 3600;
  await seeding.tick();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'delete').map((c) => c[1]), ['bb', 'cc', 'aa']);
  assert.ok(!fs.existsSync(dir), 'soubory i prázdná složka úlohy jsou pryč');
  assert.deepStrictEqual(store.s.seedHolds, {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test('podržený torrent, který z qBittorrentu zmizel, se jen uklidí; „nikdy nemazat“ podržené pustí', async () => {
  const a = mk({ seedRespectIndexer: true }, []);
  a.store.s.seedHolds = { aa: { label: 'Film', ratio: 2 } };
  await a.seeding.tick();
  assert.deepStrictEqual(a.store.s.seedHolds, {});
  assert.deepStrictEqual(a.calls, []);

  const b = mk({ seedRespectIndexer: true, qbitKeepTorrents: true }, [{ hash: 'aa', progress: 1, ratio: 9 }]);
  b.store.s.seedHolds = { aa: { label: 'Film', ratio: 2 } };
  await b.seeding.tick();
  assert.deepStrictEqual(b.store.s.seedHolds, {});
  assert.deepStrictEqual(b.calls, [['limits', 'aa', {}]]);
});

test('úklid po importu: torrent, který ještě nedoseedoval, se nechá na příště', () => {
  const d = { state: 'done', parts: [{ downloadId: 'AA' }] };
  const t = { hash: 'aa', progress: 1, ratio: 0.2, seeding_time: 10 };
  assert.deepStrictEqual(plan([d], [t], new Set(), (x) => satisfied(x, { ratio: 1 })), []);
  assert.deepStrictEqual(plan([d], [{ ...t, ratio: 1.2 }], new Set(), (x) => satisfied(x, { ratio: 1 }))[0].hashes, ['aa']);
});

test('Radarr chvíli neodpovídá: platí naposledy načtené požadavky indexeru, torrent se předčasně nesmaže', async () => {
  const { seeding, ctx, logs } = mk({ seedRespectIndexer: true });
  assert.deepStrictEqual(await seeding.criteria('radarr', 1), { ratio: 1.5, minutes: 120 });
  let asked = 0;
  ctx.radarr.get = async () => { asked++; throw new Error('radarr GET /indexer → HTTP 503'); };
  seeding.cache.radarr.at = 0; // paměť (10 min) vypršela zrovna při výpadku
  const crit = await seeding.criteria('radarr', 1);
  assert.deepStrictEqual(crit, { ratio: 1.5, minutes: 120 });
  assert.strictEqual(await seeding.criteria('radarr', 2), null, 'indexer bez požadavků je pořád bez požadavků');
  assert.strictEqual(asked, 1, 'hned znovu se neptá');
  const d = { state: 'done', parts: [{ downloadId: 'AA' }] };
  assert.deepStrictEqual(plan([d], [{ hash: 'aa', progress: 1, ratio: 0.01, seeding_time: 60 }], new Set(), (t) => satisfied(t, crit)), []);
  seeding.cache.radarr.at = 0;
  await seeding.criteria('radarr', 1);
  assert.strictEqual(logs.length, 1, 'výpadek se do logu zapíše jednou, ne při každém dotazu');
});

test('požadavky indexeru nejsou známé (Radarr od startu neodpovídá): torrent zůstane a rozhodne se, až odpoví', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-seed-'));
  const donor = path.join(dir, 'donor');
  fs.mkdirSync(donor);
  const { seeding, ctx, calls, logs, qbit, store } = mk({ seedRespectIndexer: true }, [
    { hash: 'aa', tag: 'ujob-1', progress: 1, ratio: 0.1, seeding_time: 60, name: 'Donor' },
    { hash: 'bb', tag: 'ujob-2', progress: 1, ratio: 0, seeding_time: 0, name: 'Donor 2' },
    { hash: 'cc', tag: 'ujob-3', progress: 0.5, ratio: 0 },
  ]);
  const answer = ctx.radarr.get;
  ctx.radarr.get = async () => { throw new Error('fetch failed'); };
  const unknown = await seeding.criteria('radarr', 1);
  // úklid po importu (cleanup.js) torrent tohle kolo přeskočí
  const d = { state: 'done', parts: [{ downloadId: 'AA' }] };
  assert.deepStrictEqual(plan([d], qbit.list, new Set(), (t) => satisfied(t, unknown)), []);
  // donor po sloučení
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'aa', tag: 'ujob-1', dir: donor, root: dir, label: 'Film' }), 'held');
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 2, hash: 'bb', tag: 'ujob-2', label: 'Film 2' }), 'held');
  assert.strictEqual(await seeding.release({ app: 'radarr', indexerId: 1, hash: 'cc', tag: 'ujob-3' }), 'deleted', 'nedostažený torrent žádné požadavky neplní');
  assert.deepStrictEqual(calls, [['delete', 'cc', true]]);
  assert.match(logs.find((m) => m.includes('Donor')), /zůstává v qBittorrentu.*Radarr/);
  seeding.cache = {};
  await seeding.tick();
  assert.deepStrictEqual(Object.keys(store.s.seedHolds), ['aa', 'bb'], 'dokud Radarr neodpovídá, nic se nemaže');
  assert.ok(fs.existsSync(donor));
  // Radarr zase běží: indexer 1 má požadavky (ještě nesplněné), indexer 2 žádné
  ctx.radarr.get = answer;
  seeding.cache = {};
  await seeding.tick();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'delete').map((c) => c[1]), ['cc', 'bb']);
  assert.deepStrictEqual(Object.keys(store.s.seedHolds), ['aa']);
  assert.strictEqual(store.s.seedHolds.aa.minutes, 120);
  assert.ok(!store.s.seedHolds.aa.unknown);
  qbit.list.find((t) => t.hash === 'aa').seeding_time = 3 * 3600;
  await seeding.tick();
  assert.deepStrictEqual(store.s.seedHolds, {});
  assert.ok(!fs.existsSync(dir));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('úklid po importu: požadavky indexeru nejsou známé → torrent se nechá na příště, ne smaže', async () => {
  const { TorrentCleanup } = require('../src/cleanup');
  const { ctx, calls, store, qbit } = mk({ seedRespectIndexer: true }, [{ hash: 'aa', progress: 1, ratio: 0, seeding_time: 30, added_on: 1 }]);
  qbit.req = async () => qbit.list;
  store.s.downloads = { d1: { id: 'd1', state: 'done', app: 'radarr', label: 'Film', finishedAt: Date.now(), candidate: { indexerId: 1 }, parts: [{ downloadId: 'AA' }] } };
  ctx.downloads = { active: () => [] };
  ctx.merger = { active: () => [] };
  ctx.seeding = new Seeding(ctx);
  const answer = ctx.radarr.get;
  ctx.radarr.get = async () => { throw new Error('ECONNREFUSED'); };
  await new TorrentCleanup(ctx).tick();
  assert.deepStrictEqual(calls, [], 'bez odpovědi Radarru se nemaže');
  assert.ok(!store.s.downloads.d1.torrentsRemoved);
  ctx.radarr.get = answer;
  ctx.seeding.cache = {};
  await new TorrentCleanup(ctx).tick();
  assert.deepStrictEqual(calls, [], 'požadavek 2 h ještě není splněný');
  qbit.list[0].seeding_time = 3 * 3600;
  await new TorrentCleanup(ctx).tick();
  assert.deepStrictEqual(calls, [['delete', 'aa', true]]);
  assert.ok(store.s.downloads.d1.torrentsRemoved);
});

test('nová nastavení jsou ve výchozím stavu vypnutá a jdou uložit', () => {
  for (const k of ['qbitKeepTorrents', 'seedRespectIndexer', 'mergeOnly']) assert.strictEqual(DEFAULT_SETTINGS[k], false, k);
  const { values, errors } = validateSettings({ qbitKeepTorrents: true, seedRespectIndexer: true, mergeOnly: true }, DEFAULT_SETTINGS);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(values, { qbitKeepTorrents: true, seedRespectIndexer: true, mergeOnly: true });
});

// --- Slučování stop: úklid úlohy --------------------------------------------------------------------
const { Merger } = require('../src/merge');

function mergeJob(settings, torrents) {
  const m = mk(settings, torrents);
  m.store.s = { merges: {}, items: {}, proposals: {}, badDonors: {}, ignoredGuids: {} };
  m.qbit.deleteTags = async (tags) => { m.calls.push(['tags', tags]); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-merge-'));
  fs.mkdirSync(path.join(dir, 'donor'));
  fs.mkdirSync(path.join(dir, 'out'));
  fs.writeFileSync(path.join(dir, 'donor', 'a.mkv'), 'x');
  const j = { id: '1', app: 'radarr', label: 'Film', title: 'Donor', hash: 'aa', dir, candidate: { indexerId: 1 } };
  return { ...m, merger: new Merger(m.ctx), j, dir };
}

test('slučování: výchozí úklid smaže donor i složku úlohy', async () => {
  const { merger, j, dir, calls } = mergeJob({}, [{ hash: 'aa', tag: 'ujob-1', progress: 1 }]);
  await merger.cleanup(j, { deleteTorrent: true });
  assert.deepStrictEqual(calls.map((c) => c[0]), ['delete', 'tags']);
  assert.ok(!fs.existsSync(dir));
});

test('slučování: „nikdy nemazat“ platí i po chybě a zrušení – torrent i soubory donoru zůstanou', async () => {
  const { merger, j, dir, calls } = mergeJob({ qbitKeepTorrents: true }, [{ hash: 'aa', tag: 'ujob-1', progress: 0.5 }]);
  await merger.cleanup(j, { deleteTorrent: true }); // takhle volá fail() i cancelNow()
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'delete'), []);
  assert.deepStrictEqual(calls[0], ['limits', 'aa', {}]);
  assert.ok(fs.existsSync(path.join(dir, 'donor', 'a.mkv')), 'soubory torrentu zůstaly');
  assert.ok(!fs.existsSync(path.join(dir, 'out')), 'rozpracovaný výstup se uklidí');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('slučování: donor, který ještě nedoseedoval, zůstane i se soubory do splnění požadavků indexeru', async () => {
  const { merger, j, dir, calls, store } = mergeJob({ seedRespectIndexer: true }, [{ hash: 'aa', tag: 'ujob-1', progress: 1, ratio: 0, seeding_time: 0 }]);
  await merger.cleanup(j, { deleteTorrent: true });
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'delete'), []);
  assert.ok(fs.existsSync(path.join(dir, 'donor', 'a.mkv')));
  assert.strictEqual(store.s.seedHolds.aa.minutes, 120);
  fs.rmSync(dir, { recursive: true, force: true });
});
