// Subtitles and other files beside a video that Radarr/Sonarr delete together with it
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../src/sidecars');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-side-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const film = path.join(root, 'Film (2020)');
  fs.mkdirSync(path.join(film, 'Film (2020) 1080p.trickplay'), { recursive: true });
  const put = (name, text = name) => fs.writeFileSync(path.join(film, name), text);
  for (const n of ['Film (2020) 1080p.mkv', 'Film (2020) 1080p.tr.srt', 'Film (2020) 1080p.en.forced.ass', 'Film (2020) 1080p.nfo',
    'Film (2020) 1080p.sample.mkv', 'Film (2020) 1080p Extended.tr.srt', 'poster.jpg']) put(n);
  const log = [];
  return { film, put, log, backup: path.join(root, 'backup', 'job'), file: path.join(film, 'Film (2020) 1080p.mkv'), ctx: { store: { log: (level, msg) => log.push([level, msg]) } } };
}

test('files with the name of the video belong to it, other videos and films do not', (t) => {
  const { file } = setup(t);
  assert.deepStrictEqual(S.sidecars(file).sort(), ['.en.forced.ass', '.nfo', '.tr.srt']);
});

test('they come back beside the new file, under its name, and never over a newer one', async (t) => {
  const { file, film, put, backup, ctx, log } = setup(t);
  const kept = S.keep(file, backup);
  // What Radarr does: the old video goes with everything it knows about, a file with another name comes
  for (const s of ['.mkv', '.tr.srt', '.en.forced.ass', '.nfo']) fs.rmSync(path.join(film, 'Film (2020) 1080p' + s));
  put('Film (2020) 2160p.mkv');
  put('Film (2020) 2160p.nfo', 'newer');
  const client = { get: async () => ({ movieFile: { path: path.join(film, 'Film (2020) 2160p.mkv') } }) };
  const j = { app: 'radarr', arrId: 1, label: 'Film', backupDir: backup, beside: [kept], importAt: 1000 };
  assert.strictEqual(await S.putBack(ctx, j, client, 1000 + S.SETTLE_MS - 1), false, 'Radarr may still be deleting');
  assert.ok(!fs.existsSync(path.join(film, 'Film (2020) 2160p.tr.srt')));
  assert.strictEqual(await S.putBack(ctx, j, client, 1000 + S.SETTLE_MS), true);
  assert.strictEqual(fs.readFileSync(path.join(film, 'Film (2020) 2160p.tr.srt'), 'utf8'), 'Film (2020) 1080p.tr.srt');
  assert.strictEqual(fs.readFileSync(path.join(film, 'Film (2020) 2160p.nfo'), 'utf8'), 'newer');
  assert.strictEqual(log.length, 1);
  assert.strictEqual(await S.putBack(ctx, j, client, 1000 + S.SETTLE_MS), true, 'a second time does nothing');
  assert.strictEqual(log.length, 1);
});

test('episodes: each file goes to the file its episode has now', async (t) => {
  const { film, put, backup, ctx } = setup(t);
  for (const n of [1, 2]) { put(`Show - S01E0${n}.mkv`); put(`Show - S01E0${n}.tr.srt`, `sub ${n}`); }
  const beside = [1, 2].map((n) => S.keep(path.join(film, `Show - S01E0${n}.mkv`), backup, { episodeIds: [100 + n] }));
  for (const n of [1, 2]) fs.rmSync(path.join(film, `Show - S01E0${n}.tr.srt`));
  const asked = [];
  const client = { get: async (p) => (asked.push(p), p === '/episode' ? [{ id: 101, episodeFileId: 9 }, { id: 102, episodeFileId: 8 }]
    : [{ id: 8, path: path.join(film, 'Show - S01E02.mkv') }, { id: 9, path: path.join(film, 'Show - S01E01.mkv') }]) };
  await S.putBack(ctx, { app: 'sonarr', arrId: 1, backupDir: backup, beside, importAt: 0 }, client);
  for (const n of [1, 2]) assert.strictEqual(fs.readFileSync(path.join(film, `Show - S01E0${n}.tr.srt`), 'utf8'), `sub ${n}`);
  assert.deepStrictEqual(asked, ['/episode', '/episodefile'], 'the lists of the series are read once, not per episode');
});

test('when the new file is unknown they stay in the backup and the log says so', async (t) => {
  const { file, backup, ctx, log } = setup(t);
  const j = { app: 'radarr', arrId: 1, label: 'Film', backupDir: backup, beside: [S.keep(file, backup)], importAt: 0 };
  assert.strictEqual(await S.putBack(ctx, j, { get: async () => ({}) }), true);
  assert.strictEqual(log[0][0], 'warn');
  assert.ok(log[0][1].includes('Film (2020) 1080p.tr.srt') && log[0][1].includes(backup));
  assert.ok(fs.existsSync(path.join(backup, 'Film (2020) 1080p.tr.srt')));
});

test('the name of the release is given back at once, so that the server does not download it again', async (t) => {
  const { file, film, backup, ctx, log } = setup(t);
  const kept = S.keep(file, backup, { sceneName: 'Film.2020.1080p.WEB-DL-GRP' });
  const puts = [];
  const now = { id: 7, path: path.join(film, 'Film (2020) 1080p.mkv'), quality: 'q', sceneName: null };
  const client = { get: async (p) => (p === '/movie/1' ? { movieFile: now } : now), put: async (p, body) => { puts.push([p, body]); } };
  const j = { app: 'radarr', arrId: 1, label: 'Film', backupDir: backup, beside: [kept], importAt: 1000 };
  assert.strictEqual(await S.putBack(ctx, j, client, 1001), false, 'the files wait, the name does not');
  assert.deepStrictEqual(puts, [['/moviefile/7', { ...now, sceneName: 'Film.2020.1080p.WEB-DL-GRP' }]]);
  await S.putBack(ctx, j, client, 1002);
  assert.strictEqual(puts.length, 1, 'once');
  assert.deepStrictEqual(log, []);

  j.beside = [{ ...kept, suffixes: [], named: false }];
  client.put = async () => ({ ...now, sceneName: null });
  await S.putBack(ctx, j, client);
  assert.ok(log[0][0] === 'warn' && log[0][1].includes('Film.2020.1080p.WEB-DL-GRP'), 'the server kept the old name without an error');
  log.length = 0;

  j.beside = [{ ...kept, suffixes: [], named: false }];
  client.put = async () => { throw new Error('nope'); };
  assert.strictEqual(await S.putBack(ctx, j, client), true, 'a failure does not hold up the job');
  assert.ok(log[0][0] === 'warn' && log[0][1].includes('Film.2020.1080p.WEB-DL-GRP'));
});
