const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
require('../src/i18n').setLocale('en');
const { NzbgetClient, verdict, hasTag, nzbName } = require('../src/nzbget');
const { UsenetDonors, ownFolder, videosIn } = require('../src/usenet');
const { DEFAULT_SETTINGS } = require('../src/store');
const { connectWithWait } = require('../src/startup');
const { fakeNzbget, clientFor } = require('./fake-nzbget');

// Runs fn with a fake NZBGet and a temporary folder
async function withFake(opts, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-nzb-'));
  const fake = await fakeNzbget(path.join(root, 'complete'), opts);
  try { await fn(fake, clientFor(fake), root); } finally { await fake.close(); fs.rmSync(root, { recursive: true, force: true }); }
}

test('append: with AutoCategory since 25.3, without it before', async () => {
  for (const [version, args] of [['25.3', 11], ['26.1', 11], ['25.2', 10], ['24.8', 10], ['16.4', 10]]) {
    await withFake({ version }, async (fake, client) => {
      const id = await client.add({ downloadUrl: fake.nzb('a'), title: 'Film: 2020 {{x}}/CZ', tag: 'ujob-1', category: 'updaterr' });
      assert.strictEqual(id, 1);
      const a = fake.appends[0];
      assert.strictEqual(a.args, args, version);
      assert.deepStrictEqual([a.category, a.dupeMode, a.paused, a.top, a.priority], ['updaterr', 'FORCE', false, false, 0]);
      assert.strictEqual(a.filename, 'Film 2020 x CZ.ujob-1.nzb');
      assert.match(a.content, /<nzb /, 'the .nzb is uploaded, not a link');
      assert.deepStrictEqual(a.pp, ['*Unpack:', 'yes', 'updaterr', 'ujob-1']);
    });
  }
});

test('append: a test build with the other signature than its version says', async () => {
  await withFake({ version: '25.3-testing', signature: 'old' }, async (fake, client) => {
    assert.strictEqual(await client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag: 'ujob-1', category: 'c' }), 1);
    assert.deepStrictEqual(fake.appends.map((a) => a.args), [10], 'added once');
  });
  await withFake({ version: '25.2', signature: 'new' }, async (fake, client) => {
    assert.strictEqual(await client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag: 'ujob-1', category: 'c' }), 1);
    assert.deepStrictEqual(fake.appends.map((a) => a.args), [11]);
  });
});

test('append: a lost reply does not leave an orphan', async () => {
  await withFake({}, async (fake, client) => {
    fake.dropReply = 'append';
    assert.strictEqual(await client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag: 'ujob-1', category: 'c' }), 1);
    assert.strictEqual(fake.queue.length, 1);
  });
});

test('.nzb the indexer does not hand out: code fetch, NZBGet gets nothing', async () => {
  await withFake({}, async (fake, client) => {
    const add = (name) => client.add({ downloadUrl: fake.nzb(name), title: 'A', tag: 'ujob-1', category: 'c' });
    fake.refuse.set('limit', { status: 429, body: 'slow down' });
    fake.refuse.set('quota', { status: 200, body: '<?xml version="1.0"?><error code="500" description="Request limit reached"/>' });
    fake.refuse.set('html', { status: 200, body: '<html>log in</html>' });
    fake.refuse.set('gz', { status: 200, body: zlib.gzipSync('<nzb></nzb>') });
    await assert.rejects(add('limit'), (e) => e.code === 'fetch' && /HTTP 429/.test(e.message));
    await assert.rejects(add('quota'), (e) => e.code === 'fetch' && /Request limit reached/.test(e.message));
    await assert.rejects(add('html'), (e) => e.code === 'fetch' && /other than an \.nzb/.test(e.message));
    await assert.rejects(client.add({ title: 'A', tag: 'ujob-1', category: 'c' }), (e) => e.code === 'fetch');
    assert.strictEqual(fake.appends.length, 0);
    await add('gz');
    assert.strictEqual(fake.appends[0].content, '<nzb></nzb>');
  });
});

test('wrong password: reported at once and clearly; unreachable: a temporary error', async () => {
  await withFake({}, async (fake) => {
    const bad = clientFor(fake, { password: 'x' });
    let waited = 0;
    await assert.rejects(connectWithWait(() => bad.version(), { deadline: Date.now() + 60e3, onWait: () => waited++ }), /NZBGET_USERNAME\/NZBGET_PASSWORD \(HTTP 401\)/);
    assert.strictEqual(waited, 0);
    fake.failHttp = 503;
    await assert.rejects(clientFor(fake).version(), /HTTP 503/);
  });
  const { isTransient } = require('../src/merge');
  await assert.rejects(new NzbgetClient({ url: 'http://127.0.0.1:1' }).version(), (e) => isTransient(e));
});

test('settings: the address turns it on, user and password may be part of it', () => {
  assert.strictEqual(new NzbgetClient({}).enabled, false);
  assert.strictEqual(new NzbgetClient().enabled, false);
  const c = new NzbgetClient({ url: 'http://nzbget:6789/' });
  assert.deepStrictEqual([c.enabled, c.url, c.username], [true, 'http://nzbget:6789', 'nzbget']);
  const u = new NzbgetClient({ url: 'http://me:p%40ss@nzbget:6789/jsonrpc' });
  assert.deepStrictEqual([u.url, u.username, u.password], ['http://nzbget:6789', 'me', 'p@ss']);
  assert.strictEqual(DEFAULT_SETTINGS.nzbgetCategory, 'updaterr');
});

test('history status → usable, bad release, or a local problem', () => {
  const of = (Status, extra = {}) => { const v = verdict({ Status, ...extra }); return v.state === 'failed' ? `${v.why}:${v.blame}` : v.state; };
  for (const s of ['SUCCESS/ALL', 'SUCCESS/UNPACK', 'SUCCESS/PAR', 'SUCCESS/HEALTH', 'SUCCESS/GOOD', 'SUCCESS/MARK', 'WARNING/SCRIPT']) assert.strictEqual(of(s), 'done', s);
  const bad = { 'FAILURE/PAR': 'par', 'FAILURE/UNPACK': 'unpack', 'FAILURE/HEALTH': 'health', 'FAILURE/BAD': 'bad', 'FAILURE/SCAN': 'scan', 'FAILURE/FETCH': 'scan',
    'WARNING/PASSWORD': 'password', 'WARNING/DAMAGED': 'par', 'WARNING/REPAIRABLE': 'par', 'WARNING/HEALTH': 'health', 'WARNING/SKIPPED': 'scan',
    'DELETED/DUPE': 'dupe', 'DELETED/COPY': 'dupe', 'DELETED/GOOD': 'dupe', 'DELETED/HEALTH': 'health', 'DELETED/BAD': 'bad' };
  for (const [s, why] of Object.entries(bad)) assert.strictEqual(of(s), `${why}:true`, s);
  assert.strictEqual(of('WARNING/SPACE'), 'space:false');
  assert.strictEqual(of('FAILURE/MOVE'), 'move:false');
  assert.strictEqual(of('DELETED/MANUAL'), 'removed');
  assert.strictEqual(of('WARNING/NEW'), 'other:false', 'an unknown status is not used and not blamed');
  assert.strictEqual(of('SUCCESS/GOOD', { UnpackStatus: 'FAILURE' }), 'unpack:true', 'marked by hand, but not unpacked');
  assert.strictEqual(of('SUCCESS/MARK', { ParStatus: 'FAILURE', UnpackStatus: 'NONE' }), 'par:true');
  assert.strictEqual(of('WARNING/SCRIPT', { UnpackStatus: 'PASSWORD' }), 'password:true');
});

test('status: queue, download, post-processing, history, gone', async () => {
  await withFake({}, async (fake, client) => {
    const id = await client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag: 'ujob-1', category: 'updaterr' });
    const x = fake.queue[0];
    const st = () => client.status(id, 'ujob-1');
    assert.strictEqual((await st()).state, 'queued');
    // 6 GB with 1 GB of paused par files, 2 GB still missing (sizes over 4 GB come in two halves)
    fake.progress(x, 3 * 1024 ** 3, 'DOWNLOADING', { PausedSizeLo: 1024 ** 3, PausedSizeHi: 0 });
    let s = await st();
    assert.deepStrictEqual([s.state, s.size, s.left, s.progress, s.speed], ['loading', 5 * 1024 ** 3, 2 * 1024 ** 3, 0.6, 5 * 1024 ** 2]);
    fake.progress(x, 3 * 1024 ** 3, 'PAUSED', { PausedSizeLo: 3 * 1024 ** 3 });
    assert.strictEqual((await st()).left, 3 * 1024 ** 3, 'a paused download is not finished');
    for (const status of ['PP_QUEUED', 'VERIFYING_SOURCES', 'REPAIRING', 'UNPACKING', 'MOVING', 'EXECUTING_SCRIPT', 'PP_FINISHED']) {
      fake.progress(x, 0, status, { PausedSizeLo: 0, PostStageProgress: 500 });
      s = await st();
      assert.deepStrictEqual([s.state, s.step], ['post', `${status}:500`], `${status} is not finished yet`);
    }
    fake.finish(x, 'SUCCESS/ALL', {}, { FinalDir: '/elsewhere' });
    s = await st();
    assert.deepStrictEqual([s.state, s.dirs, s.destDir], ['done', ['/elsewhere', x.DestDir], x.DestDir]);
    assert.strictEqual((await client.status(id + 1, 'ujob-1')).state, 'gone');
    // NZBGet lost its queue and counts from 1 again: the same id is now somebody else's download
    fake.history.length = 0;
    fake.queue.push({ ...x, NZBName: 'Something else', Parameters: [], Status: 'DOWNLOADING' });
    assert.strictEqual((await st()).state, 'gone');
  });
});

test('remove: from the queue, during post-processing, from the history; never a foreign download', async () => {
  await withFake({}, async (fake, client) => {
    const add = (tag) => client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag, category: 'updaterr' });
    fake.addForeign('Foreign');
    const [q, p, h] = [await add('ujob-1'), await add('ujob-2'), await add('ujob-3')];
    fake.progress(fake.byName('ujob-2'), 0, 'UNPACKING');
    fake.finish(fake.byName('ujob-3'), 'SUCCESS/ALL', { 'a.mkv': 1 });
    assert.strictEqual((await client.remove(q, 'ujob-1')).gone, true);
    assert.strictEqual((await client.remove(p, 'ujob-2')).gone, true);
    const r = await client.remove(h, 'ujob-3');
    assert.deepStrictEqual([r.gone, r.dirs.length, fs.existsSync(r.dirs[0])], [true, 1, true], 'the files of a finished download stay');
    assert.deepStrictEqual(fake.deletes(), [['GroupFinalDelete', q], ['PostDelete', p], ['HistoryFinalDelete', p], ['HistoryFinalDelete', h]]);
    // the id exists, but it isn't ours
    assert.deepStrictEqual(await client.remove(1, 'ujob-1'), { gone: true, dirs: [], leftIn: null });
    assert.deepStrictEqual(fake.queue.map((x) => x.NZBName), ['Foreign']);
    // NZBGet ignores the command for a while
    const b = await add('ujob-4');
    fake.busyDeletes = 2;
    assert.strictEqual((await client.remove(b, 'ujob-4')).gone, true);
    const c = await add('ujob-5');
    fake.busyDeletes = 99;
    assert.strictEqual((await client.remove(c, 'ujob-5', { tries: 2 })).gone, false);
  });
  await withFake({ version: '16.4' }, async (fake, client) => { // editqueue with Offset
    const id = await client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag: 'ujob-1', category: 'c' });
    assert.strictEqual((await client.remove(id, 'ujob-1')).gone, true);
  });
});

test('remove: says where NZBGet leaves files behind', async () => {
  await withFake({}, async (fake, client) => {
    const run = async (status, extra) => {
      const id = await client.add({ downloadUrl: fake.nzb('a'), title: 'A', tag: 'ujob-1', category: 'updaterr' });
      const x = fake.byName('ujob-1');
      if (status) fake.finish(x, status, { 'a.mkv': 1 }, extra);
      const { leftIn } = await client.remove(id, 'ujob-1');
      return leftIn === x.DestDir ? 'DestDir' : leftIn;
    };
    assert.strictEqual(await run('SUCCESS/ALL'), 'DestDir');
    assert.strictEqual(await run('SUCCESS/ALL', { FinalDir: '/elsewhere' }), '/elsewhere');
    assert.strictEqual(await run('WARNING/SPACE'), 'DestDir');
    for (const s of ['FAILURE/PAR', 'FAILURE/UNPACK', 'FAILURE/HEALTH', 'WARNING/PASSWORD', 'DELETED/MANUAL', null]) assert.strictEqual(await run(s), null, `${s}: NZBGet deletes them`);
  });
});

test('KeepHistory=0 is recognised; settings that cannot be read say nothing', async () => {
  await withFake({}, async (fake, client) => {
    assert.strictEqual(await client.historyOff(), false);
    fake.keepHistory = '0';
    assert.strictEqual(await client.historyOff(), true);
    fake.failHttp = 403;
    assert.strictEqual(await client.historyOff(), false);
  });
});

test('names and tags', () => {
  assert.ok(hasTag('Film (2020).ujob-ab-1', 'ujob-ab-1'));
  assert.ok(!hasTag('Film.ujob-ab-10', 'ujob-ab-1') && !hasTag('Film.ujob-ab-1-2', 'ujob-ab-1') && !hasTag('Film', '') && !hasTag(null, 'x'));
  const long = nzbName('Žluťoučký kůň '.repeat(40), 'ujob-1');
  assert.ok(Buffer.byteLength(long) < 200 && long.endsWith('.ujob-1.nzb'));
  assert.doesNotMatch(nzbName('../../etc/x', 'ujob-1'), /\/|^\./, 'no way out of the folder');
});

test('only the own folder of a download may be deleted', () => {
  const tag = 'ujob-ab-1';
  assert.ok(ownFolder('/data/usenet/updaterr/Film.ujob-ab-1', tag));
  assert.ok(ownFolder('/data/usenet/updaterr/Film.ujob-ab-1/', tag));
  for (const dir of ['/', '', null, undefined, 42, '/data', '/data/usenet', '/data/usenet/updaterr', '/data/usenet/updaterr/', 'Film.ujob-ab-1', './x/Film.ujob-ab-1',
    '/Film.ujob-ab-1', '/data/Film.ujob-ab-1/..', '/data/Film.ujob-ab-1/../Film.ujob-ab-1/../..', '/data//Film.ujob-ab-1', '/data/usenet/Film.ujob-ab-10', '/data/usenet/Film.ujob-ab-1-2',
    '/data/Film.ujob-ab-1/sub', 'C:\\usenet\\Film.ujob-ab-1']) assert.ok(!ownFolder(dir, tag), String(dir));
  assert.ok(!ownFolder('/data/usenet/Film', ''), 'no tag, no deleting');
});

test('videos: nested folders yes, samples and symlinks no', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-vid-'));
  try {
    for (const f of ['a8f3.mkv', 'sub/b.mp4', 'Sample/c.mkv', 'x_sample.mkv', 'film-sample.avi', 'info.nfo']) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), 'xx');
    }
    fs.symlinkSync('/etc', path.join(dir, 'link'));
    fs.symlinkSync(path.join(dir, 'a8f3.mkv'), path.join(dir, 'l.mkv'));
    assert.deepStrictEqual(videosIn(dir).map((v) => v.name).sort(), ['a8f3.mkv', 'sub/b.mp4']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// --- Deleting (UsenetDonors.release) ----------------------------------------------------------------

function donorsFor(fake, settings = {}) {
  const logs = [];
  const store = { settings: { ...DEFAULT_SETTINGS, ...settings }, s: {}, save() {}, log: (level, msg) => logs.push(msg) };
  const ctx = { store, nzbget: clientFor(fake) };
  return { ctx, store, logs, donors: new UsenetDonors(ctx) };
}
async function finished(fake, donors, tag, extra = {}) {
  const x = { title: 'Film', downloadUrl: fake.nzb('a') };
  await donors.add(x, { tags: ['ujob-1', tag] });
  const rec = fake.finish(fake.byName(tag), 'SUCCESS/ALL', { 'a.mkv': 3 }, extra);
  return { x, rec };
}

test('release: the download and its folder go, everything around stays', async () => {
  await withFake({}, async (fake, client, root) => {
    const { donors, store } = donorsFor(fake);
    const foreign = fake.finish(fake.addForeign('Foreign'), 'SUCCESS/ALL', { 'f.mkv': 3 });
    const { x, rec } = await finished(fake, donors, 'ujob-1-1');
    const other = await finished(fake, donors, 'ujob-1-10');
    fs.writeFileSync(path.join(root, 'complete', 'updaterr', 'loose.txt'), 'x');
    assert.ok((await donors.track(x, { tag: 'ujob-1-1' })).complete);
    assert.strictEqual(await donors.release(x, { tag: 'ujob-1-1', label: 'L' }), 'deleted');
    assert.ok(!fs.existsSync(rec.DestDir));
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'complete', 'updaterr')).sort(), ['Film.ujob-1-10', 'Foreign', 'loose.txt']);
    assert.deepStrictEqual(fake.history.map((h) => h.NZBID).sort(), [foreign.NZBID, other.rec.NZBID].sort());
    assert.deepStrictEqual(store.s.nzbRemovals || {}, {});
  });
});

test('release: a folder that is not clearly its own is left alone', async () => {
  await withFake({}, async (fake, client, root) => {
    const { donors, logs } = donorsFor(fake);
    const cat = path.join(root, 'complete', 'updaterr');
    for (const [i, dest] of [cat, root, '/', path.join(cat, 'Renamed by hand'), `${cat}/x.ujob-9-4/..`].entries()) {
      const tag = `ujob-9-${i}`;
      const { x, rec } = await finished(fake, donors, tag);
      fs.mkdirSync(path.join(cat, 'Renamed by hand'), { recursive: true });
      rec.DestDir = dest;
      await donors.release(x, { tag, label: 'L' });
      assert.ok(fs.existsSync(path.join(cat, `Film.${tag}`, 'a.mkv')), dest);
      assert.ok(fs.existsSync(path.join(cat, 'Renamed by hand')));
      assert.match(logs.at(-1), /were left in/);
    }
    // a symlink in place of the folder
    const { x, rec } = await finished(fake, donors, 'ujob-9-9');
    const target = path.join(root, 'library');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'film.mkv'), 'x');
    fs.rmSync(rec.DestDir, { recursive: true });
    fs.symlinkSync(target, rec.DestDir);
    await donors.release(x, { tag: 'ujob-9-9', label: 'L' });
    assert.ok(fs.existsSync(path.join(target, 'film.mkv')));
  });
});

test('release: files a script moved elsewhere stay, only a note is logged', async () => {
  await withFake({}, async (fake, client, root) => {
    const { donors, logs } = donorsFor(fake);
    const lib = path.join(root, 'sorted');
    fs.mkdirSync(lib);
    fs.writeFileSync(path.join(lib, 'film.mkv'), 'x');
    const { x, rec } = await finished(fake, donors, 'ujob-1', { FinalDir: lib });
    assert.ok((await donors.track(x, { tag: 'ujob-1' })).complete);
    assert.strictEqual(x.savePath, lib, 'FinalDir has priority');
    await donors.release(x, { tag: 'ujob-1', label: 'L' });
    assert.ok(!fs.existsSync(rec.DestDir));
    assert.ok(fs.existsSync(path.join(lib, 'film.mkv')));
    assert.ok(logs.some((l) => l.includes(lib)));
  });
});

test('release: kept when the settings say so', async () => {
  await withFake({}, async (fake) => {
    const keep = donorsFor(fake, { qbitKeepTorrents: true });
    const { x, rec } = await finished(fake, keep.donors, 'ujob-1');
    assert.strictEqual(await keep.donors.release(x, { tag: 'ujob-1', label: 'L' }), 'kept');
    const { donors } = donorsFor(fake);
    assert.strictEqual(await donors.release(x, { tag: 'ujob-1', label: 'L', remove: false }), 'kept');
    assert.deepStrictEqual(fake.deletes(), []);
    assert.ok(fs.existsSync(path.join(rec.DestDir, 'a.mkv')));
  });
});

test('release: NZBGet is down → remembered and deleted later', async () => {
  await withFake({}, async (fake) => {
    const { donors, store } = donorsFor(fake);
    const { x, rec } = await finished(fake, donors, 'ujob-1');
    fake.failHttp = 503;
    assert.strictEqual(await donors.release(x, { tag: 'ujob-1', label: 'L' }), 'later');
    assert.ok(fs.existsSync(rec.DestDir));
    store.s = JSON.parse(JSON.stringify(store.s)); // a restart
    await donors.tick();
    assert.strictEqual(Object.keys(store.s.nzbRemovals).length, 1);
    fake.failHttp = 0;
    await donors.tick();
    assert.deepStrictEqual(store.s.nzbRemovals, {});
    assert.ok(!fs.existsSync(rec.DestDir));
    assert.strictEqual(fake.history.length, 0);
  });
});
