// Usenet releases as audio donors: which are offered, and whole merge jobs with a fake NZBGet
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('../src/i18n').setLocale('en');
const A = require('../src/audio');
const { evaluateReleases, evaluateMergeSet, searchItem } = require('../src/search');
const { Merger } = require('../src/merge');
const { attachJobs } = require('../src/jobs');
const { Notifier } = require('../src/notify');
const { evaluateFirst } = require('../src/firstgrab');
const { DEFAULT_SETTINGS } = require('../src/store');
const { UsenetDonors } = require('../src/usenet');
const { fakeNzbget, clientFor } = require('./fake-nzbget');

const GB = 1024 ** 3;
const ON = { enabled: true };
const OFF = { enabled: false };
const mkStore = (extra = {}) => {
  const logs = [];
  return { settings: { ...DEFAULT_SETTINGS, stagingDir: '/tmp/updaterr-test', verifySpeech: false, ...extra }, logs, save() {}, countSearch() {}, log: (level, msg) => logs.push(msg),
    s: { ignoredGuids: {}, groupSnooze: {}, items: {}, watchSeries: {}, merges: {}, proposals: {}, badDonors: {}, badDonorsBackfilled: true, mismatchUnblocked: true, retimeUnblocked: true } };
};
const film = (extra = {}) => ({ key: 'radarr:1', app: 'radarr', arrId: 1, title: 'Film', year: 2020, origLang: 'en',
  current: { tier: 1, audio: 'eng', audioSource: 'mediainfo', quality: 'Bluray-1080p', res: 1080, qrank: 40, fileIds: [11], files: 1, size: 9 * GB, langs: ['en'] }, ...extra });
const rel = (guid, extra = {}) => ({ guid, indexerId: 1, indexer: 'Tracker', title: `Film (2020)(CZ)[1080p] ${guid}`, seeders: 50, leechers: 1, size: 3 * GB, protocol: 'torrent', ageHours: 240,
  quality: { quality: { name: 'Bluray-1080p', resolution: 1080, source: 'bluray' } }, languages: [], rejections: [], downloadUrl: `http://x/${guid}`, ...extra });
const nzb = (guid, extra = {}) => rel(guid, { protocol: 'usenet', indexer: 'NZB', indexerId: 2, seeders: undefined, leechers: undefined, ...extra });
const donors = (ctx, releases, item = film()) => evaluateReleases(item, releases, { store: mkStore(), ...ctx }).merges;
const ids = (list) => list.map((c) => c.guid);

// --- Which donors are offered -------------------------------------------------------------------------

test('film: a donor is offered only when its client is there', () => {
  const both = [rel('t'), nzb('n')];
  assert.deepStrictEqual(ids(donors({ qbit: ON, nzbget: OFF }, both)), ['t']);
  assert.deepStrictEqual(ids(donors({ qbit: ON }, both)), ['t'], 'no NZBGet at all = as before');
  assert.deepStrictEqual(ids(donors({ qbit: OFF, nzbget: ON }, both)), ['n']);
  assert.deepStrictEqual(ids(donors({ qbit: ON, nzbget: ON }, both)).sort(), ['n', 't']);
  assert.deepStrictEqual(donors({ qbit: OFF, nzbget: OFF }, both), []);
  // a whole season too
  const show = { ...film(), key: 'sonarr:3:1', app: 'sonarr', arrId: 3, season: 1, current: { ...film().current, files: 3 } };
  const pack = nzb('p', { title: 'Show S01 (CZ)[1080p]', fullSeason: true, seasonNumber: 1, mappedSeasonNumber: 1 });
  assert.deepStrictEqual(ids(donors({ qbit: OFF, nzbget: ON }, [pack], show)), ['p']);
  assert.deepStrictEqual(ids(donors({ qbit: ON, nzbget: OFF }, [pack], show)), []);
});

test('film: Usenet has no seeders – no rule, no warning, age instead of them', () => {
  const [c] = donors({ nzbget: ON }, [nzb('n')]);
  assert.deepStrictEqual([c.seeders, c.leechers, c.protocol, c.ageDays, c.warnings], [null, null, 'usenet', 10, []]);
  const line = Notifier.prototype.candidateLine.call({}, c, 0);
  assert.match(line, /Usenet, 10 days old/);
  assert.doesNotMatch(line, /undefined|\?|null/);
  // a whole-file replacement from Usenet looks as it always did
  assert.match(Notifier.prototype.candidateLine.call({}, { ...c, kind: 'language', tier: 3 }, 0), /\?↑ \?↓/);
});

test('film: Usenet counts as a well seeded torrent, the smaller one wins when equal', () => {
  const order = (...r) => ids(donors({ qbit: ON, nzbget: ON }, r));
  assert.deepStrictEqual(order(rel('t', { seeders: 5, size: 2 * GB }), nzb('n')).slice(0, 1), ['n'], 'better than a weak torrent');
  assert.deepStrictEqual(order(rel('t', { seeders: 900 }), nzb('n', { size: 2.9 * GB })).slice(0, 1), ['t'], 'not better than a very strong one');
  assert.deepStrictEqual(order(rel('t', { seeders: 80, size: 2 * GB }), nzb('n')).slice(0, 1), ['t']);
  assert.deepStrictEqual(order(rel('t', { seeders: 80 }), nzb('n', { size: 2 * GB })).slice(0, 1), ['n']);
  // the right cut and both languages first, as before
  assert.deepStrictEqual(order(rel('t', { seeders: 5, title: 'Film (2020)(CZ/EN)[1080p]' }), nzb('n')).slice(0, 1), ['t']);
  assert.deepStrictEqual(order(rel('t', { seeders: 5 }), nzb('n', { title: 'Film.2020.Extended.CZ.1080p' })).slice(0, 1), ['t']);
});

test('film: 40 hex characters in a Usenet link are not an info hash', () => {
  const store = mkStore();
  const key = 'a'.repeat(40);
  const { rememberBadDonor } = require('../src/merge');
  const link = (g) => ({ downloadUrl: `http://indexer/get/${g}?apikey=${key}` });
  rememberBadDonor(store, { id: 'j', itemKey: 'radarr:1', title: 'Other', guid: 'x', candidate: nzb('x', link('x')) }, 'broken');
  assert.deepStrictEqual(ids(donors({ nzbget: ON, store }, [nzb('n', link('n'))])), ['n']);
});

test('another cut: the audio may come from Usenet', () => {
  const item = film();
  item.current.sceneName = 'Film.2020.Extended.1080p.BluRay.x264-GRP';
  const releases = [rel('base', { title: 'Film.2020.1080p.BluRay.x264-GRP', size: 9 * GB }), nzb('n', { title: 'Film.2020.720p.CZ-GRP', quality: { quality: { name: 'Bluray-720p', resolution: 720 } } })];
  // the donor of the other cut itself goes to `merges`; with only a qBittorrent there is neither
  const run = (ctx) => evaluateReleases(item, releases, { store: mkStore(), ...ctx });
  assert.deepStrictEqual([run({ qbit: ON }).merges.length, run({ qbit: ON }).combos.length], [0, 0]);
  const [combo] = run({ qbit: ON, nzbget: ON }).combos;
  assert.deepStrictEqual([combo.guid, combo.donor.guid, combo.donor.protocol, combo.donor.seeders, combo.seeders], ['base', 'n', 'usenet', null, 50]);
  assert.match(combo.notes[0], /Usenet, 10 days old/);
  assert.ok(!combo.warnings.some((w) => /few seeders/.test(w)));
});

test('first download: the missing language may come from Usenet', () => {
  const item = { ...film(), missing: true, current: { tier: 0 } };
  const releases = [rel('en', { title: 'Film.2020.1080p.BluRay.x264-GRP' }), nzb('cz')];
  const plan = (ctx) => evaluateFirst(item, releases, { store: mkStore(), ...ctx }).candidates.find((c) => c.guid === 'en').plan;
  assert.strictEqual(plan({ qbit: ON }), undefined);
  assert.strictEqual(plan({ qbit: OFF, nzbget: ON }).donor, releases[1].title);
});

// --- Sets of single episodes ----------------------------------------------------------------------------

const season = () => ({ key: 'sonarr:3:1', app: 'sonarr', arrId: 3, season: 1, title: 'Show', origLang: 'en',
  current: { tier: 1, audio: 'eng', audioSource: 'mediainfo', quality: 'WEBDL-1080p', res: 1080, qrank: 34, files: 2, fileIds: [201, 202] } });
const seasonFiles = {
  episodes: [1, 2].map((n) => ({ id: 100 + n, seasonNumber: 1, episodeNumber: n, hasFile: true, episodeFileId: 200 + n })),
  files: Object.fromEntries([1, 2].map((n) => [200 + n, { id: 200 + n, mediaInfo: { audioLanguages: 'English' } }])),
};
const ep = (make, guid, n, extra = {}) => make(guid, { title: `Show S01E0${n} (CZ)[1080p] ${guid}`, size: 1 * GB, fullSeason: false, seasonNumber: 1, mappedSeasonNumber: 1,
  mappedEpisodeInfo: [{ id: 100 + n, seasonNumber: 1, episodeNumber: n }], ...extra });

test('episode set: torrents and Usenet together, also as each other\'s fallback', () => {
  const releases = [ep(nzb, 'n1', 1), ep(rel, 't1', 1, { seeders: 9 }), ep(rel, 't2', 2, { seeders: 9 })];
  const run = (ctx, r = releases) => evaluateMergeSet(season(), r, { store: mkStore(), ...ctx }, seasonFiles);
  const c = run({ qbit: ON, nzbget: ON });
  assert.deepStrictEqual(c.parts.map((x) => [x.guid, x.protocol, x.seeders, x.alts.map((y) => [y.guid, y.protocol])]),
    [['n1', 'usenet', null, [['t1', 'torrent']]], ['t2', 'torrent', 9, []]]);
  assert.deepStrictEqual([c.seeders, c.protocol], [9, 'torrent'], 'seeders of the weakest torrent');
  assert.match(c.notes[1], /each from its own release/);
  assert.deepStrictEqual(run({ qbit: ON }).parts.map((x) => x.guid), ['t1', 't2']);
  assert.match(run({ qbit: ON }).notes[1], /each from its own torrent/);
  assert.strictEqual(run({ nzbget: ON }), null, 'E02 is only in a torrent');
  const all = run({ nzbget: ON }, [...releases, ep(nzb, 'n2', 2)]);
  assert.deepStrictEqual([all.seeders, all.leechers, all.protocol, all.warnings], [null, null, 'usenet', []]);
});

// --- Whole jobs -------------------------------------------------------------------------------------------

/**
 * Library with one film (or a season of two episodes), fake NZBGet, fake ffprobe / sync / mkvmerge. The donor's tracks
 * depend on the file content: 'c…' has the dub, anything else doesn't.
 */
async function world({ app = 'radarr', settings = {}, qbit = OFF, releases = [], indexers = [] }, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-use-'));
  const real = { ...A };
  const fake = await fakeNzbget(path.join(root, 'usenet'));
  try {
    const lib = path.join(root, 'library');
    fs.mkdirSync(lib);
    const store = mkStore({ stagingDir: path.join(root, 'staging'), ...settings });
    const film1 = app === 'radarr';
    const item = film1 ? film() : season();
    store.s.items[item.key] = item;
    const quality = { quality: { name: 'Bluray-1080p', resolution: 1080, source: 'bluray' } };
    const file = (id, n, langs) => ({ id, path: path.join(lib, film1 ? 'Film.mkv' : `Show.S01E0${n}.mkv`), quality, size: 9 * GB, seasonNumber: 1, mediaInfo: { audioLanguages: langs, videoCodec: 'x265' } });
    const files = new Map(film1 ? [[11, file(11, 0, 'English')]] : [1, 2].map((n) => [200 + n, file(200 + n, n, 'English')]));
    for (const f of files.values()) fs.writeFileSync(f.path, 'target');
    const imports = [];
    const arr = {
      enabled: true,
      languageObjs: async (codes) => codes.map((name) => ({ id: 0, name })),
      searchReleases: async () => releases.map((r) => ({ ...r })),
      get: async (p) => {
        if (p.startsWith('/movie')) return { movieFile: [...files.values()][0] };
        if (p === '/indexer') return indexers;
        if (p === '/episode') return [1, 2].map((n) => ({ id: 100 + n, seasonNumber: 1, episodeNumber: n, hasFile: true, episodeFileId: files.has(200 + n) ? 200 + n : 300 + n }));
        return [...files.values()];
      },
      command: async (c) => {
        for (const f of c.files) {
          const n = film1 ? 0 : f.episodeIds[0] - 100;
          const [was, now] = film1 ? [11, 12] : [200 + n, 300 + n];
          files.delete(was);
          files.set(now, file(now, n, 'English/Czech'));
          fs.renameSync(f.path, files.get(now).path);
          imports.push(n);
        }
        return { id: 1 };
      },
    };
    const track = (i, lang) => ({ index: i + 1, audioIndex: i, lang, from: 'tag', codec: 'ac3', channels: 6, default: i === 0 });
    const used = [];
    A.measureFps = async () => 24;
    A.checkSync = async () => ({ ok: true, offsetMs: 40, matched: '8/8', anchors: [] });
    A.probe = async (f) => {
      const text = fs.readFileSync(f).toString();
      const langs = text === 'target' ? ['en'] : text === 'merged' ? ['en', 'cs'] : text.startsWith('c') ? ['cs'] : ['de'];
      return { file: f, duration: 6000, startTime: 0, size: 1, video: { fps: 24 }, audio: langs.map((l, i) => track(i, l)) };
    };
    A.run = async (cmd, args) => {
      if (args[0] === '-J') {
        const cz = fs.readFileSync(args[1]).toString().startsWith('c');
        return JSON.stringify({ tracks: [{ id: 0, type: 'video' }, { id: 1, type: 'audio', codec: 'AC-3', properties: { language: cz ? 'cze' : 'eng', audio_channels: 6 } }] });
      }
      used.push(path.relative(root, args.at(-1)));
      fs.writeFileSync(args[1], 'merged');
      return '';
    };
    const sent = [];
    const ctx = { store, qbit, nzbget: clientFor(fake), radarr: arr, sonarr: arr, downloads: { active: () => [] },
      notify: { download: async (j, kind) => sent.push(kind), proposal: async () => {} } };
    ctx.usenet = new UsenetDonors(ctx);
    ctx.usenet.graceMs = 0;
    ctx.merger = new Merger(ctx);
    attachJobs(ctx);
    // Finished download: files with the given content
    const finish = (tag, status, contents = {}, extra) => {
      const x = fake.finish(fake.byName(tag), status, {}, extra);
      for (const [name, text] of Object.entries(contents)) {
        fs.mkdirSync(path.dirname(path.join(x.DestDir, name)), { recursive: true });
        fs.writeFileSync(path.join(x.DestDir, name), text);
      }
      return x;
    };
    const jobs = () => Object.values(store.s.merges);
    // The process ends and starts again with the state from the disk
    const restart = () => {
      store.s = JSON.parse(JSON.stringify(store.s));
      ctx.usenet = new UsenetDonors(ctx);
      ctx.usenet.graceMs = 0;
      ctx.merger = new Merger(ctx);
      return jobs().at(-1);
    };
    const approve = async () => {
      const { proposal } = await searchItem(ctx, store.s.items[item.key], { silent: true });
      return ctx.grab(proposal.id, proposal.candidates.findIndex((c) => c.kind === 'merge'));
    };
    // Something else in NZBGet and in its folders, which must survive everything
    const foreign = fake.finish(fake.addForeign('Foreign release'), 'SUCCESS/ALL', { 'keep.mkv': 5 });
    await fn({ root, store, ctx, item, fake, finish, jobs, restart, approve, imports, used, sent, releases });
    assert.ok(fs.existsSync(path.join(foreign.DestDir, 'keep.mkv')), 'foreign files survive');
    assert.ok(fake.history.includes(foreign));
    assert.ok(fs.readdirSync(lib).length >= 1);
  } finally {
    Object.assign(A, real);
    await fake.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const usenetDir = (root) => fs.readdirSync(path.join(root, 'usenet', 'updaterr'));

test('whole job: approval → download → merge → import → clean-up, with NZBGet only', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const j = await w.approve();
    assert.deepStrictEqual([j.protocol, j.nzbId, j.state], ['usenet', 2, 'downloading']);
    assert.ok(w.store.logs.some((l) => /downloading audio from .*\(NZB, Usenet, 10 days old\)/.test(l)));
    assert.ok(w.store.logs.some((l) => /proposal – best .*Usenet, 10 days old/.test(l)));
    const x = w.fake.byName(`ujob-${j.id}`);
    assert.strictEqual(x.Category, 'updaterr');
    await w.ctx.merger.tick();
    assert.match(j.message, /waiting in the NZBGet queue/);
    w.fake.progress(x, 3 * GB);
    await w.ctx.merger.tick();
    assert.deepStrictEqual([j.progress, j.state], [0.5, 'downloading']);
    assert.match(j.message, /3\.0 GB left, 5\.0 MB\/s/);
    w.fake.progress(x, 0, 'UNPACKING');
    await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'downloading', 'unpacking is not finished yet');
    // scrambled names: the largest video counts, the sample doesn't
    w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', { '9f3a/b7c1.mkv': 'cccc', 'extra.mkv': 'x', 'Sample/s.mkv': 'xxxxxxxxxxxx', 'a.nfo': 'info' });
    await w.ctx.merger.tick();
    assert.deepStrictEqual(w.used, [`usenet/updaterr/${x.NZBName}/9f3a/b7c1.mkv`]);
    await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'done');
    assert.deepStrictEqual(w.sent, ['done']);
    assert.strictEqual(w.store.s.items['radarr:1'].current.tier, 3);
    assert.deepStrictEqual(usenetDir(w.root), ['Foreign release']);
    assert.strictEqual(w.fake.history.length, 1);
    assert.ok(!fs.existsSync(j.dir));
    assert.deepStrictEqual(w.store.s.badDonors, {});
  });
});

test('whole job: donors are kept → NZBGet keeps the download, only our working folder goes', async () => {
  await world({ settings: { mergeDeleteDonor: false } }, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const j = await w.approve();
    const x = w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', { 'a.mkv': 'cz' });
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'done');
    assert.ok(fs.existsSync(path.join(x.DestDir, 'a.mkv')));
    assert.strictEqual(w.fake.history.length, 2);
    assert.deepStrictEqual(w.fake.deletes(), []);
    assert.ok(!fs.existsSync(j.dir));
  });
});

test('a failed download: remembered as bad, the next donor follows', async () => {
  for (const [status, why] of [['FAILURE/PAR', /could not be repaired/], ['FAILURE/HEALTH', /articles are missing/], ['WARNING/PASSWORD', /password/], ['FAILURE/UNPACK', /unpacking failed/]]) {
    await world({}, async (w) => {
      w.releases.push(nzb('n1', { downloadUrl: w.fake.nzb('n1'), size: 2 * GB }), nzb('n2', { downloadUrl: w.fake.nzb('n2') }));
      const j = await w.approve();
      assert.strictEqual(j.guid, 'n1');
      w.finish(`ujob-${j.id}`, status, { 'rest.rar': 'x' });
      await w.ctx.merger.tick();
      assert.strictEqual(j.state, 'failed');
      assert.match(j.message, why);
      assert.deepStrictEqual(Object.values(w.store.s.badDonors).map((b) => [b.guids, b.code]), [[['n1'], 'torrent']]);
      const next = w.store.s.merges[j.replacedBy];
      assert.deepStrictEqual([next.guid, next.state, next.attempt], ['n2', 'downloading', 2]);
      assert.deepStrictEqual(usenetDir(w.root), ['Foreign release'], 'leftovers of the failed one are gone');
    });
  }
});

test('a donor without the dub or without a video: the next one follows', async () => {
  for (const files of [{ 'a.mkv': 'x' }, { 'a.nfo': 'x', 'sample.mkv': 'c' }]) {
    await world({}, async (w) => {
      w.releases.push(nzb('n1', { downloadUrl: w.fake.nzb('n1'), size: 2 * GB }), nzb('n2', { downloadUrl: w.fake.nzb('n2') }));
      const j = await w.approve();
      w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', files);
      await w.ctx.merger.tick();
      assert.strictEqual(w.store.s.merges[j.replacedBy]?.guid, 'n2');
      assert.ok(w.store.s.ignoredGuids.n1);
    });
  }
});

test('not the donor\'s fault: full disk, deleted by hand, NZBGet down', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const clean = (j, re) => {
      assert.strictEqual(j.state, 'failed');
      assert.match(j.message, re);
      assert.deepStrictEqual([w.store.s.badDonors, w.store.s.ignoredGuids], [{}, {}]);
      assert.strictEqual(w.store.s.proposals[j.proposalId].status, 'pending', 'can be approved again');
    };
    let j = await w.approve();
    w.finish(`ujob-${j.id}`, 'WARNING/SPACE');
    await w.ctx.merger.tick();
    clean(j, /not enough disk space/);
    j = await w.approve();
    w.finish(`ujob-${j.id}`, 'DELETED/MANUAL');
    await w.ctx.merger.tick();
    clean(j, /disappeared from NZBGet/);

    j = await w.approve();
    w.fake.failHttp = 503;
    for (let i = 0; i < 5; i++) await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'downloading', 'waiting');
    assert.match(j.message, /503/);
    w.fake.failHttp = 0;
    await w.ctx.merger.tick();
    assert.match(j.message, /queue/);
    // down for long → the job waits and says so (giving up could not delete the download anyway); it can be
    // cancelled, and the download is deleted once NZBGet is back
    w.fake.failHttp = 503;
    for (let i = 0; i < 25; i++) await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'downloading');
    assert.match(j.message, /503/);
    await w.ctx.merger.cancel(j.id);
    assert.strictEqual(j.state, 'cancelled');
    assert.deepStrictEqual([w.store.s.badDonors, w.store.s.ignoredGuids], [{}, {}]);
    assert.strictEqual(w.store.s.proposals[j.proposalId].status, 'pending', 'can be approved again');
    w.fake.failHttp = 0;
    await w.ctx.usenet.tick();
    assert.strictEqual(w.fake.queue.length, 0);
    // and approving while it is down says so
    w.fake.failHttp = 503;
    await assert.rejects(w.approve(), /503/);
  });
});

test('stalled: no progress for stallHours, but not while queued or unpacking', async () => {
  await world({ settings: { retryOnStall: false } }, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const j = await w.approve();
    const x = w.fake.byName(`ujob-${j.id}`);
    const later = async () => { j.lastProgressAt = Date.now() - 4 * 3600e3; await w.ctx.merger.tick(); return j.state; };
    assert.strictEqual(await later(), 'downloading', 'in the queue');
    w.fake.progress(x, 5 * GB);
    assert.strictEqual(await later(), 'downloading', 'less is left');
    w.fake.progress(x, 5 * GB, 'PAUSED');
    assert.strictEqual(await later(), 'downloading', 'paused by hand in NZBGet');
    assert.match(j.message, /paused in NZBGet/);
    w.fake.progress(x, 0, 'REPAIRING', { PostStageProgress: 100 });
    await w.ctx.merger.tick();
    w.fake.progress(x, 0, 'REPAIRING', { PostStageProgress: 200 });
    assert.strictEqual(await later(), 'downloading', 'the repair moves on');
    assert.strictEqual(await later(), 'failed', 'nothing moves');
    assert.match(j.message, /No progress for 3 h/);
    assert.strictEqual(Object.values(w.store.s.badDonors)[0].code, 'torrent');
    assert.strictEqual(w.fake.byName(`ujob-${j.id}`), undefined);
  });
});

test('the folder of NZBGet is not visible here: clear message with the path, the download stays', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const j = await w.approve();
    const x = w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', { 'a.mkv': 'cz' });
    const real = x.DestDir;
    x.DestDir = `/not/mounted/here/${x.NZBName}`;
    w.ctx.usenet.graceMs = 60e3;
    await w.ctx.merger.tick();
    assert.match(j.message, /waiting for the folder \/not\/mounted\/here/);
    w.ctx.usenet.graceMs = 0;
    await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'failed');
    assert.ok(j.message.includes(x.DestDir) && /same path/.test(j.message));
    assert.deepStrictEqual([w.store.s.badDonors, w.store.s.ignoredGuids], [{}, {}]);
    assert.ok(w.fake.history.includes(x));
    assert.deepStrictEqual(w.fake.deletes(), []);
    assert.ok(fs.existsSync(path.join(real, 'a.mkv')));
  });
});

test('restart in the middle: while downloading and while merging', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    let j = await w.approve();
    w.fake.progress(w.fake.byName(`ujob-${j.id}`), GB);
    await w.ctx.merger.tick();
    j = w.restart();
    await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'downloading');
    w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', { 'a.mkv': 'cz' });
    await w.ctx.merger.checkDownload(j);
    assert.strictEqual(j.state, 'ready');
    j.state = 'processing';
    j = w.restart();
    assert.strictEqual(j.state, 'ready');
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.strictEqual(j.state, 'done');
    assert.strictEqual(w.fake.appends.length, 1);
    assert.deepStrictEqual(usenetDir(w.root), ['Foreign release']);
  });
});

test('cancel: while downloading, while unpacking, and after it finished', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    for (const at of ['QUEUED', 'DOWNLOADING', 'UNPACKING', 'done']) {
      const j = await w.approve();
      const tag = `ujob-${j.id}`;
      if (at === 'done') w.finish(tag, 'SUCCESS/ALL', { 'a.mkv': 'cz' });
      else w.fake.progress(w.fake.byName(tag), GB, at);
      await w.ctx.merger.cancel(j.id);
      assert.strictEqual(j.state, 'cancelled', at);
      assert.strictEqual(w.fake.byName(tag), undefined, at);
      assert.strictEqual(w.store.s.proposals[j.proposalId].status, 'pending');
      assert.ok(!usenetDir(w.root).some((d) => d.includes(tag)), at);
    }
    assert.deepStrictEqual(w.store.s.badDonors, {});
  });
});

test('approving without the right client', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const { proposal } = await searchItem(w.ctx, w.item, { silent: true });
    w.ctx.nzbget.url = '';
    await assert.rejects(w.ctx.grab(proposal.id, 0), /qBittorrent .* or NZBGet/);
    w.ctx.qbit = ON;
    await assert.rejects(w.ctx.grab(proposal.id, 0), /needs access to NZBGet/);
    w.ctx.qbit = OFF;
    w.ctx.nzbget.url = w.fake.url;
    proposal.candidates[0].protocol = 'torrent';
    await assert.rejects(w.ctx.grab(proposal.id, 0), /qBittorrent \(QBIT_PASSWORD/);
    assert.strictEqual(proposal.status, 'pending');
  });
});

test('an old proposal: the release is looked up again, without a seeder check', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const { proposal } = await searchItem(w.ctx, w.item, { silent: true });
    proposal.searchedAt = 0;
    const j = await w.ctx.grab(proposal.id, 0);
    assert.deepStrictEqual([j.candidate.seeders, j.candidate.ageDays], [null, 10]);
  });
});

// qBittorrent in memory, saves into the folder it is told to
function memoryQbit() {
  const q = { enabled: true, torrents: {}, down: false };
  const guard = (fn) => async (...a) => { if (q.down) throw new Error('fetch failed'); return fn(...a); };
  Object.assign(q, {
    ensureCategory: guard(() => {}), unlimitShare: guard(() => {}), setFilePriority: guard(() => {}), setShareLimits: guard(() => {}), deleteTags: guard(() => {}),
    add: guard(({ tags, savepath, downloadUrl }) => {
      const tag = tags.split(',').at(-1);
      q.torrents[tag] = { hash: `h-${tag}`, save_path: savepath, progress: 0, amount_left: 1e9, size: 1e9, num_seeds: 7, dlspeed: 0, state: 'downloading', url: downloadUrl, files: [] };
    }),
    byTag: guard((tag) => q.torrents[tag] || null),
    files: guard((h) => Object.values(q.torrents).find((x) => x.hash === h)?.files || []),
    byHashes: guard((hs) => Object.values(q.torrents).filter((x) => hs.includes(x.hash))),
    delete: guard((h) => { for (const [k, x] of Object.entries(q.torrents)) if (x.hash === h) { fs.rmSync(x.save_path, { recursive: true, force: true }); delete q.torrents[k]; } }),
    finish: (tag, name, text) => {
      const x = q.torrents[tag];
      fs.mkdirSync(x.save_path, { recursive: true });
      fs.writeFileSync(path.join(x.save_path, name), text);
      Object.assign(x, { progress: 1, amount_left: 0, files: [{ index: 0, name, size: text.length, priority: 1 }] });
    },
  });
  return q;
}

test('episode set from both: each finished episode is merged at once, both clients are cleaned', async () => {
  const qbit = memoryQbit();
  await world({ app: 'sonarr', qbit }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(rel, 't2', 2));
    const j = await w.approve();
    assert.deepStrictEqual(j.parts.map((x) => [x.guid, x.protocol]), [['n1', 'usenet'], ['t2', 'torrent']]);
    assert.ok(w.store.logs.some((l) => /audio from 2 episode releases \(NZB, Tracker, min\. 50 seeders\)/.test(l)));
    await w.ctx.merger.tick();
    // the name says nothing about the episode – the part decides
    const x = w.finish(j.parts[0].tag, 'SUCCESS/ALL', { 'k2j3h4.mkv': 'ccc', 'other.mkv': 'x' });
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.deepStrictEqual(w.imports, [1]);
    assert.match(w.used[0], /k2j3h4\.mkv$/);
    assert.ok(!fs.existsSync(x.DestDir), 'a processed one is deleted at once');
    assert.strictEqual(j.state, 'downloading');
    qbit.finish(j.parts[1].tag, 'whatever.mkv', 'cc');
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.deepStrictEqual([j.state, w.imports], ['done', [1, 2]]);
    assert.deepStrictEqual(qbit.torrents, {});
    assert.deepStrictEqual(usenetDir(w.root), ['Foreign release']);
    assert.ok(!fs.existsSync(j.dir));
  });
});

test('episode set: the part\'s own episode is taken, not a bigger other one', async () => {
  await world({ app: 'sonarr' }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const j = await w.approve();
    w.finish(j.parts[0].tag, 'SUCCESS/ALL', { 'Show.S01E02.mkv': 'xxxxxxxx', 'Show.S01E01.mkv': 'cc' });
    w.finish(j.parts[1].tag, 'SUCCESS/ALL', { 'Show.S01E02-GRP/abc.mkv': 'cc', 'zzz.mkv': 'xxxxx' });
    await w.ctx.merger.tick();
    assert.deepStrictEqual(w.used.map((f) => f.split('/').slice(3).join('/')), ['Show.S01E01.mkv', 'Show.S01E02-GRP/abc.mkv']);
  });
});

test('episode set: a failed Usenet part is replaced by a torrent and the other way round', async () => {
  const qbit = memoryQbit();
  await world({ app: 'sonarr', qbit }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(rel, 't1', 1, { seeders: 9 }),
      ep(rel, 't2', 2, { seeders: 500 }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const j = await w.approve();
    assert.deepStrictEqual(j.parts.map((x) => x.guid), ['n1', 't2']);
    w.finish(j.parts[0].tag, 'FAILURE/PAR', { 'x.rar': 'x' });
    qbit.torrents[j.parts[1].tag].state = 'error';
    qbit.torrents[j.parts[1].tag].files = [{ index: 0, name: 'a.mkv', size: 1, priority: 1 }];
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.deepStrictEqual(j.parts.map((x) => [x.guid, x.protocol, x.state]), [['t1', 'torrent', undefined], ['n2', 'usenet', undefined]]);
    assert.strictEqual(j.parts[0].nzbId, undefined);
    assert.strictEqual(j.parts[1].hash, undefined);
    assert.deepStrictEqual(usenetDir(w.root), ['Foreign release']);
    w.finish(j.parts[1].tag, 'SUCCESS/ALL', { 'a.mkv': 'cc' });
    qbit.finish(j.parts[0].tag, 'b.mkv', 'cc');
    for (let i = 0; i < 4; i++) await w.ctx.merger.tick();
    assert.deepStrictEqual([j.state, w.imports.sort()], ['done', [1, 2]]);
  });
});

test('episode set: one client down does not stop the other', async () => {
  const qbit = memoryQbit();
  await world({ app: 'sonarr', qbit }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(rel, 't2', 2));
    const j = await w.approve();
    await w.ctx.merger.tick();
    w.fake.failHttp = 503;
    j.parts[0].lastProgressAt = Date.now() - 9 * 3600e3;
    qbit.finish(j.parts[1].tag, 'b.mkv', 'cc');
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.deepStrictEqual(w.imports, [2], 'the torrent is merged meanwhile');
    assert.ok(!j.parts[0].state, 'the Usenet one is neither stalled nor bad');
    w.fake.failHttp = 0;
    w.finish(j.parts[0].tag, 'SUCCESS/ALL', { 'a.mkv': 'cc' });
    for (let i = 0; i < 3; i++) await w.ctx.merger.tick();
    assert.deepStrictEqual([j.state, w.imports], ['done', [2, 1]]);
  });
  // down already at the start: its fallback source is used
  await world({ app: 'sonarr', qbit: memoryQbit() }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(rel, 't1', 1, { seeders: 9 }), ep(rel, 't2', 2));
    w.fake.failHttp = 503;
    const j = await w.approve();
    assert.deepStrictEqual(j.parts.map((x) => x.guid), ['t1', 't2']);
    assert.deepStrictEqual(w.store.s.badDonors, {});
  });
});

test('episode set: invisible folder → the torrent instead, the finished download stays; cancel cleans the rest', async () => {
  const qbit = memoryQbit();
  await world({ app: 'sonarr', qbit }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n1b', 1, { downloadUrl: w.fake.nzb('n1b'), size: 1.2 * GB }), ep(rel, 't1', 1, { seeders: 9 }),
      ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const j = await w.approve();
    const x = w.finish(j.parts[0].tag, 'SUCCESS/ALL', { 'a.mkv': 'cc' });
    const real = x.DestDir;
    x.DestDir = '/not/mounted/x';
    await w.ctx.merger.tick();
    assert.strictEqual(j.parts[0].guid, 't1', 'not the other Usenet release, it would end the same way');
    assert.ok(w.fake.history.includes(x));
    await w.ctx.merger.cancel(j.id);
    assert.strictEqual(w.fake.queue.length, 0);
    assert.deepStrictEqual(qbit.torrents, {});
    assert.ok(fs.existsSync(path.join(real, 'a.mkv')));
    assert.deepStrictEqual(w.store.s.badDonors, {});
  });
});

test('season pack from Usenet: files by episode', async () => {
  await world({ app: 'sonarr' }, async (w) => {
    w.releases.push(nzb('p', { title: 'Show S01 (CZ)[1080p]', fullSeason: true, seasonNumber: 1, mappedSeasonNumber: 1, downloadUrl: w.fake.nzb('p') }));
    const j = await w.approve();
    w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', { 'Show.S01E01.mkv': 'cc', 'Show.S01E02-GRP/x9.mkv': 'cc' });
    await w.ctx.merger.tick();
    await w.ctx.merger.tick();
    assert.deepStrictEqual([j.state, w.imports], ['done', [1, 2]]);
  });
});

test('episode set: a full disk does not start the same release again and again', async () => {
  await world({ app: 'sonarr' }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n1b', 1, { downloadUrl: w.fake.nzb('n1b'), size: 1.2 * GB }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const j = await w.approve();
    for (let i = 0; i < 4 && !j.parts[0].state; i++) {
      w.finish(j.parts[0].tag, 'WARNING/SPACE');
      await w.ctx.merger.tick();
    }
    assert.strictEqual(j.parts[0].state, 'failed');
    assert.deepStrictEqual(w.fake.fetched, ['n1', 'n2', 'n1b']);
    assert.deepStrictEqual(w.store.s.badDonors, {});
  });
});

// Set of two: E01 is a torrent without the dub (its fallback n1 is on Usenet), E02 is on Usenet. Runs until E01 moved to n1.
async function swappedToUsenet(w, qbit) {
  w.releases.push(ep(rel, 't1', 1, { seeders: 500 }), ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
  const j = await w.approve();
  assert.deepStrictEqual(j.parts.map((x) => x.guid), ['t1', 'n2']);
  const { tag, dir } = j.parts[0];
  await w.ctx.merger.tick();
  qbit.finish(tag, 'a.mkv', 'x');
  await w.ctx.merger.tick();
  await w.ctx.merger.tick();
  assert.deepStrictEqual(j.parts.map((x) => x.guid), ['n1', 'n2']);
  return { j, tag, file: path.join(dir, 'a.mkv') };
}
const mergeRest = async (w, j) => {
  for (const x of j.parts) w.finish(x.tag, 'SUCCESS/ALL', { 'a.mkv': 'cc' });
  for (let i = 0; i < 4 && j.active; i++) await w.ctx.merger.tick();
  assert.deepStrictEqual([j.state, w.imports.sort()], ['done', [1, 2]]);
};

test('episode set: a torrent that is never deleted keeps its files after its episode moved to Usenet', async () => {
  for (const end of ['done', 'cancel', 'donor kept']) {
    const qbit = memoryQbit();
    await world({ app: 'sonarr', qbit, settings: { qbitKeepTorrents: true, mergeDeleteDonor: end !== 'donor kept' } }, async (w) => {
      const { j, tag, file } = await swappedToUsenet(w, qbit);
      if (end === 'cancel') await w.ctx.merger.cancel(j.id);
      else await mergeRest(w, j);
      assert.ok(qbit.torrents[tag], end);
      assert.ok(fs.existsSync(file), `${end}: the files are still there`);
    });
  }
});

test('episode set: a torrent held for seeding keeps its files too, and goes with the job folder once it has seeded', async () => {
  const qbit = memoryQbit();
  const indexers = [{ id: 1, fields: [{ name: 'seedCriteria.seedRatio', value: 1 }] }];
  await world({ app: 'sonarr', qbit, indexers, settings: { seedRespectIndexer: true } }, async (w) => {
    const { j, tag, file } = await swappedToUsenet(w, qbit);
    await mergeRest(w, j);
    assert.ok(qbit.torrents[tag] && fs.existsSync(file));
    await w.ctx.merger.seeding.tick();
    assert.ok(fs.existsSync(file), 'ratio not met yet');
    qbit.torrents[tag].ratio = 1.2;
    await w.ctx.merger.seeding.tick();
    assert.deepStrictEqual(qbit.torrents, {});
    assert.ok(!fs.existsSync(j.dir), 'nothing is left of the job');
  });
  // seeded before the job ended: the clean-up of the job takes everything
  const q2 = memoryQbit();
  await world({ app: 'sonarr', qbit: q2, indexers, settings: { seedRespectIndexer: true } }, async (w) => {
    const { j, tag } = await swappedToUsenet(w, q2);
    q2.torrents[tag].ratio = 1.2;
    await mergeRest(w, j);
    assert.deepStrictEqual(q2.torrents, {});
    assert.ok(!fs.existsSync(j.dir));
  });
});

test('episode set: qBittorrent does not answer while a torrent is being replaced → its files wait for the clean-up', async () => {
  const qbit = memoryQbit();
  await world({ app: 'sonarr', qbit, settings: { qbitKeepTorrents: true } }, async (w) => {
    const byTag = qbit.byTag;
    const { swapPart } = w.ctx.merger;
    w.ctx.merger.swapPart = async function swap(...a) {
      qbit.byTag = async () => { throw new Error('fetch failed'); };
      try { return await swapPart.apply(this, a); } finally { qbit.byTag = byTag; }
    };
    const { j, tag, file } = await swappedToUsenet(w, qbit);
    await mergeRest(w, j);
    assert.ok(qbit.torrents[tag] && fs.existsSync(file));
  });
});

test('episode set: an invisible folder or a full disk does not download the whole set again', async () => {
  for (const [status, extra, why] of [['SUCCESS/ALL', true, /can't be read here/], ['WARNING/SPACE', false, /not enough disk space/]]) {
    await world({ app: 'sonarr' }, async (w) => {
      w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
      const j = await w.approve();
      for (let i = 0; i < 6; i++) {
        for (const x of [...w.fake.queue]) {
          w.fake.finish(x, status);
          if (extra) x.DestDir = `/not/mounted/${x.NZBName}`;
        }
        await w.ctx.merger.tick();
      }
      assert.deepStrictEqual(w.jobs().map((x) => [x.state, x.attempt]), [['failed', 1]]);
      assert.match(j.message, why);
      assert.deepStrictEqual(w.fake.fetched, ['n1', 'n2']);
      assert.strictEqual(w.store.s.proposals[j.proposalId].status, 'pending', 'can be approved again');
    });
  }
});

test('episode set: the other episode was merged → the one with an invisible folder is not downloaded again by itself', async () => {
  await world({ app: 'sonarr' }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const j = await w.approve();
    w.finish(j.parts[0].tag, 'SUCCESS/ALL').DestDir = '/not/mounted/x';
    w.finish(j.parts[1].tag, 'SUCCESS/ALL', { 'a.mkv': 'cc' });
    for (let i = 0; i < 4; i++) await w.ctx.merger.tick();
    assert.deepStrictEqual([j.state, w.imports, w.jobs().length], ['done', [2], 1]);
    assert.deepStrictEqual(w.fake.fetched, ['n1', 'n2']);
  });
});

test('episode set: a bad Usenet release still starts another attempt', async () => {
  await world({ app: 'sonarr' }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const j = await w.approve();
    w.releases.push(ep(nzb, 'n1b', 1, { downloadUrl: w.fake.nzb('n1b') }), ep(nzb, 'n2b', 2, { downloadUrl: w.fake.nzb('n2b') }));
    w.ctx.sonarr = { ...w.ctx.sonarr }; // searches are remembered per client
    for (const x of j.parts) w.finish(x.tag, 'FAILURE/PAR');
    await w.ctx.merger.tick();
    assert.deepStrictEqual(w.store.s.merges[j.replacedBy]?.parts.map((x) => x.guid), ['n1b', 'n2b']);
  });
});

test('clean-up with NZBGet\'s folder out of sight: the log says where the files are, unless NZBGet deletes them', async () => {
  for (const [status, end, left] of [['SUCCESS/ALL', 'cancel', true], ['WARNING/SPACE', 'tick', true], ['FAILURE/UNPACK', 'tick', false]]) {
    await world({ settings: { retryOnStall: false } }, async (w) => {
      w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
      const j = await w.approve();
      const x = w.finish(`ujob-${j.id}`, status, { 'a.mkv': 'cz' });
      x.DestDir = `/not/mounted/here/${x.NZBName}`;
      w.ctx.usenet.graceMs = 60e3;
      await w.ctx.merger.tick();
      if (end === 'cancel') await w.ctx.merger.cancel(j.id);
      assert.strictEqual(j.active, false);
      assert.strictEqual(w.fake.byName(x.NZBName), undefined);
      const says = w.store.logs.filter((l) => l.includes(`were left in ${x.DestDir}`));
      assert.strictEqual(says.length, left ? 1 : 0, status);
    });
  }
});

test('KeepHistory=0: nothing is downloaded and the reason is said; a torrent of the set is used instead', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    w.fake.keepHistory = '0';
    await assert.rejects(w.approve(), /KeepHistory/);
    assert.deepStrictEqual([w.fake.appends.length, w.jobs().length], [0, 0]);
  });
  await world({ app: 'sonarr', qbit: memoryQbit() }, async (w) => {
    w.releases.push(ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1') }), ep(rel, 't1', 1, { seeders: 9 }), ep(rel, 't2', 2));
    w.fake.keepHistory = '0';
    const j = await w.approve();
    assert.deepStrictEqual(j.parts.map((x) => x.guid), ['t1', 't2']);
  });
});

test('the record disappeared from the history before it was seen: our folder is deleted all the same', async () => {
  await world({}, async (w) => {
    w.releases.push(nzb('n', { downloadUrl: w.fake.nzb('n') }));
    const j = await w.approve();
    w.fake.progress(w.fake.byName(`ujob-${j.id}`), GB);
    await w.ctx.merger.tick();
    const x = w.finish(`ujob-${j.id}`, 'SUCCESS/ALL', { 'a.mkv': 'cz' });
    w.fake.history.splice(w.fake.history.indexOf(x), 1);
    await w.ctx.merger.tick();
    assert.match(j.message, /disappeared from NZBGet/);
    assert.deepStrictEqual(usenetDir(w.root), ['Foreign release']);
  });
});

test('candidates without any torrent show their age in notifications and logs, never "? seeders"', async () => {
  const D = require('../src/donors');
  const item = film();
  item.current.sceneName = 'Film.2020.Extended.1080p.BluRay.x264-GRP';
  const releases = [nzb('base', { title: 'Film.2020.1080p.BluRay.x264-GRP', size: 9 * GB }), nzb('n', { title: 'Film.2020.720p.CZ-GRP', quality: { quality: { name: 'Bluray-720p', resolution: 720 } } })];
  const [combo] = evaluateReleases(item, releases, { store: mkStore(), qbit: OFF, nzbget: ON }).combos;
  for (const text of [Notifier.prototype.candidateLine.call({}, combo, 0), D.candidateAlive(combo)]) {
    assert.match(text, /Usenet, 10 days old/);
    assert.doesNotMatch(text, /\?/);
  }
  // the torrent of a set died and its Usenet fallback took over when the set was approved
  await world({ app: 'sonarr', qbit: memoryQbit() }, async (w) => {
    w.releases.push(ep(rel, 't1', 1, { seeders: 500 }), ep(nzb, 'n1', 1, { downloadUrl: w.fake.nzb('n1'), ageHours: 720 }), ep(nzb, 'n2', 2, { downloadUrl: w.fake.nzb('n2') }));
    const { proposal } = await searchItem(w.ctx, w.item, { silent: true });
    assert.strictEqual(proposal.candidates[0].protocol, 'torrent');
    w.releases[0].seeders = 0;
    proposal.searchedAt = 0;
    const j = await w.ctx.grab(proposal.id, 0);
    const c = proposal.candidates[0];
    assert.deepStrictEqual(j.parts.map((x) => x.guid), ['n1', 'n2']);
    assert.deepStrictEqual([c.protocol, c.seeders, c.leechers, c.ageDays], ['usenet', null, null, 30]);
    assert.match(D.candidateAlive(c), /Usenet, 30 days old/);
  });
});
