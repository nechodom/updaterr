// Files beside a video that carry its name: subtitles (Bazarr), .nfo and the like. When a new file takes the
// place of the old one, Radarr/Sonarr delete these together with it. So they are kept in the backup before
// the import and put back beside the new file after it, under its name.
//
// An import by hand also loses the name of the release the video came from. Radarr/Sonarr score a file by it, and
// a lower score makes them download the same release again, over the merged file. So that name is given back too.
const fs = require('node:fs');
const path = require('node:path');
const I18N = require('./i18n');

const VIDEO_RE = /\.(mkv|mp4|m4v|avi|ts|m2ts|mov|wmv|webm|mpg|mpeg)$/i;
const SETTLE_MS = 30_000; // they are deleted a moment after the import is over
const stem = (file) => path.basename(file, path.extname(file));

function sidecars(file) {
  const name = `${stem(file)}.`;
  return fs.readdirSync(path.dirname(file), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.startsWith(name) && e.name !== path.basename(file) && !VIDEO_RE.test(e.name))
    .map((e) => e.name.slice(name.length - 1)); // ".tr.srt"
}

function copy(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  return true;
}

// Before the import. Throws when one can't be kept, and then nothing may be imported.
function keep(file, backupDir, { episodeIds = null, sceneName = null } = {}) {
  const suffixes = sidecars(file);
  for (const s of suffixes) {
    const to = path.join(backupDir, stem(file) + s);
    fs.mkdirSync(backupDir, { recursive: true });
    if (!fs.existsSync(to)) copy(file.slice(0, -path.extname(file).length) + s, to);
  }
  return { stem: stem(file), suffixes, episodeIds, sceneName };
}

// The file the server has now
// `seen` holds the lists of the series for one putBack(): a season is many files of the same series
async function currentFile(client, j, kept, seen) {
  if (j.app === 'radarr') return (await client.get(`/movie/${j.arrId}`))?.movieFile || null;
  seen.eps ??= await client.get('/episode', { seriesId: j.arrId });
  const id = seen.eps.find((e) => kept.episodeIds?.includes(e.id) && e.episodeFileId)?.episodeFileId;
  if (id) seen.files ??= await client.get('/episodefile', { seriesId: j.arrId });
  return (id && seen.files.find((f) => f.id === id)) || null;
}

async function restoreNames(ctx, j, client, seen) {
  for (const k of (j.beside || []).filter((x) => x.sceneName && !x.named)) {
    k.named = true;
    try {
      const file = await currentFile(client, j, k, seen);
      if (!file) throw new Error(I18N.t('merge.beside.noFile'));
      if (file.sceneName === k.sceneName) continue;
      const kind = j.app === 'radarr' ? 'moviefile' : 'episodefile';
      const saved = await client.put(`/${kind}/${file.id}`, { ...await client.get(`/${kind}/${file.id}`), sceneName: k.sceneName });
      // Radarr/Sonarr quietly keep the old name when the new one doesn't look like a release name to them
      if (saved && saved.sceneName !== k.sceneName) throw new Error(I18N.t('merge.beside.nameIgnored'));
    } catch (e) {
      ctx.store.log('warn', I18N.t('merge.beside.nameFailed', { label: j.label, name: k.sceneName, error: e.message }));
    }
  }
}

// After the import. What is there already stays as it is. Returns false while it is too early.
async function putBack(ctx, j, client, now = Date.now()) {
  const seen = {};
  await restoreNames(ctx, j, client, seen); // at once: the next check for upgrades can come any minute
  const list = (j.beside || []).filter((k) => k.suffixes.length);
  if (!list.length) return true;
  if (now - (j.importAt || 0) < SETTLE_MS) return false;
  const back = [];
  for (const k of list) {
    try {
      const file = (await currentFile(client, j, k, seen))?.path;
      if (!file) throw new Error(I18N.t('merge.beside.noFile'));
      const to = file.slice(0, -path.extname(file).length);
      for (const s of k.suffixes) if (!fs.existsSync(to + s) && copy(path.join(j.backupDir, k.stem + s), to + s)) back.push(stem(file) + s);
    } catch (e) {
      ctx.store.log('warn', I18N.t('merge.beside.failed', { label: j.label, files: k.suffixes.map((s) => k.stem + s).join(', '), dir: j.backupDir, error: e.message }));
    }
  }
  j.beside = [];
  if (back.length) ctx.store.log('info', I18N.t('merge.beside.back', { label: j.label, files: back.join(', ') }));
  return true;
}

module.exports = { sidecars, keep, putBack, SETTLE_MS };
