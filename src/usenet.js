// Usenet donors through NZBGet – the other side of the client interface described in donors.js.
// Differences from torrents: NZBGet picks the folder, there is no file selection, no seeding, and the download is
// finished only after repair and unpacking.
//
// Deleting: NZBGet deletes its record; of a finished download it leaves the files. Those are deleted here, but only
// the download's own folder – see ownFolder().
const fs = require('node:fs');
const path = require('node:path');
const { t } = require('./i18n');
const { hasTag } = require('./nzbget');

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|ts|m2ts|mov|wmv)$/i;
const SAMPLE = /(^|[^a-z0-9])sample([^a-z0-9]|$)/i;
const GRACE_MS = 2 * 60e3;       // network shares show a new folder with a delay
const GIVE_UP_MS = 7 * 86400e3;  // how long to keep trying to delete a download

// Videos in the folder of a finished download (names relative to it), without samples. Symlinks are not followed.
function videosIn(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = path.join(rel, e.name);
      if (e.isDirectory()) walk(name);
      else if (e.isFile() && VIDEO_EXT.test(e.name) && !SAMPLE.test(name)) out.push({ name, path: path.join(dir, name), size: fs.statSync(path.join(dir, name)).size });
    }
  };
  walk('');
  return out;
}

/**
 * Is `dir` a folder that belongs to nothing but the download with this tag? Every download is named
 * "<release>.<tag>", so its folder carries the tag. A category folder, the root, somebody else's download or a folder
 * a script moved the files to does not.
 */
function ownFolder(dir, tag) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const clean = dir.replace(/\/+$/, '');
  if (path.normalize(clean) !== clean) return false; // "..", "//"
  if (clean.split('/').length < 3) return false;     // the root or a folder right in it
  return hasTag(path.basename(clean), tag);
}

class UsenetDonors {
  constructor(ctx) {
    this.ctx = ctx;
    this.graceMs = GRACE_MS;
  }

  get client() {
    if (!this.ctx.nzbget?.enabled) throw new Error(t('err.mergeNeedsNzbget'));
    return this.ctx.nzbget;
  }

  // Downloads NZBGet has not deleted yet (unreachable, still busy): { [tag]: { id, tag, label, title, dirs, since } }
  get removals() { return (this.ctx.store.s.nzbRemovals ||= {}); }

  async prepare() {
    await this.client.version();
    if (await this.client.historyOff()) throw new Error(t('nzbget.historyOff'));
  }

  async add(x, { tags }) {
    x.nzbId = await this.client.add({ downloadUrl: x.downloadUrl, title: x.title, tag: tags.at(-1), category: this.ctx.store.settings.nzbgetCategory });
  }

  async track(x, { tag }) {
    const { title } = x;
    const s = await this.client.status(x.nzbId, tag);
    if (s.state === 'gone' || s.state === 'removed') return { fail: { reason: t('merge.nzb.gone', { title }) } };
    if (s.destDir) x.destDir = s.destDir;
    if (s.state === 'failed') {
      return { fail: { reason: t('merge.nzb.failed', { title, why: t(`nzbget.why.${s.why}`), status: s.status }), blame: s.blame, code: 'torrent' } };
    }
    if (s.state === 'done') return this.finished(x, s);
    const gb = (s.left / 1024 ** 3).toFixed(1);
    return {
      size: s.size, left: s.left, progress: s.progress, speed: s.speed, seeds: null, eta: s.speed > 0 ? s.left / s.speed : null,
      // (paused by hand is not "without progress" either: the user resumes it, or cancels the job)
      waiting: s.state === 'queued' || s.status === 'PP_QUEUED' || s.status === 'PAUSED', paused: s.status === 'PAUSED', step: s.step || null, complete: false,
      text: s.status === 'PAUSED' ? t('merge.nzb.paused', { gb })
        : s.state === 'queued' ? t('merge.nzb.queued', { gb })
        : s.state === 'post' ? t('merge.nzb.post', { step: s.status.toLowerCase().replace(/_/g, ' ') })
        : t('merge.nzb.progress', { gb, speed: (s.speed / 1024 ** 2).toFixed(1) }),
    };
  }

  // Finished in NZBGet: the folder must be visible here, under the same path, with a video in it
  finished(x, s) {
    let missing = null;
    for (const dir of s.dirs) {
      try {
        if (!videosIn(dir).length) continue;
        x.savePath = dir;
        delete x.pathMissingAt;
        return { size: s.size, left: 0, progress: 1, speed: 0, seeds: null, complete: true, text: '' };
      } catch (e) {
        missing ||= { path: dir, error: e.code || e.message };
      }
    }
    if (!missing && s.dirs.length) return { fail: { reason: t('merge.nzb.noVideo', { title: x.title }), blame: true } };
    const params = { title: x.title, path: missing?.path || '?', error: missing?.error || '?' };
    x.pathMissingAt ||= Date.now();
    if (Date.now() - x.pathMissingAt >= this.graceMs) return { fail: { reason: t('merge.nzb.noPath', params), keep: true } };
    return { size: s.size, left: 0, progress: 1, speed: 0, seeds: null, waiting: true, complete: false, text: t('merge.nzb.pathWaiting', params) };
  }

  async files(x) {
    try {
      return videosIn(x.savePath);
    } catch (e) {
      throw Object.assign(new Error(t('merge.nzb.noPath', { title: x.title, path: x.savePath, error: e.code || e.message })), { keepDownload: true });
    }
  }

  stalled(x, hours) { return t('merge.nzb.stalled', { hours, title: x.title }); }

  /**
   * The download is no longer needed: remove it from NZBGet together with its files.
   * Returns 'deleted' | 'gone' (there was none) | 'kept' (settings, or remove = false) | 'later' (NZBGet did not do it
   * yet; tick() tries again).
   */
  async release(x, { tag, label, remove = true }) {
    const { store } = this.ctx;
    if (!remove || store.settings.qbitKeepTorrents || x.keepDownload) return 'kept';
    if (!x.nzbId) return 'gone';
    const rec = { id: x.nzbId, tag, label, title: x.title, dirs: x.destDir ? [x.destDir] : [], savePath: x.savePath || null, since: Date.now() };
    let error = null;
    try {
      if (await this.removeNow(rec)) return 'deleted';
    } catch (e) {
      error = e.message;
    }
    this.removals[tag] = rec;
    store.log('warn', t('merge.nzb.deleteLater', { label, title: x.title, error: error || t('merge.nzb.stillBusy') }));
    store.save();
    return 'later';
  }

  async removeNow(rec) {
    const r = await this.client.remove(rec.id, rec.tag);
    rec.dirs = [...new Set([...rec.dirs, ...r.dirs])];
    rec.leftIn = r.leftIn || rec.leftIn || null;
    if (!r.gone) return false;
    const visible = !rec.leftIn || fs.existsSync(rec.leftIn);
    for (const dir of rec.dirs) this.deleteFolder(dir, rec);
    // A script moved the files elsewhere (FinalDir): that folder may hold other things too, so only say where they are
    const at = rec.savePath || rec.leftIn;
    const moved = at && !rec.dirs.some((d) => at === d || at.startsWith(`${d}/`));
    if (moved && fs.existsSync(at)) this.filesLeft(rec, at, t('merge.nzb.notOwnFolder'));
    // NZBGet's folder isn't mounted here: nothing could be deleted
    else if (!visible) this.filesLeft(rec, rec.leftIn, t('merge.nzb.notVisible'));
    return true;
  }

  // Files NZBGet left behind
  deleteFolder(dir, rec) {
    try {
      const st = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (!st) return;
      if (!st.isDirectory() || !ownFolder(dir, rec.tag)) { this.filesLeft(rec, dir, t('merge.nzb.notOwnFolder')); return; }
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      this.filesLeft(rec, dir, e.code || e.message);
    }
  }

  filesLeft({ label, title }, dir, error) {
    this.ctx.store.log('warn', t('merge.nzb.filesLeft', { label, title, path: dir, error }));
  }

  async tick() {
    const { store } = this.ctx;
    const recs = Object.entries(this.removals);
    if (!recs.length || !this.ctx.nzbget?.enabled) return;
    for (const [tag, rec] of recs) {
      const keep = store.settings.qbitKeepTorrents; // "never delete" was turned on in the meantime
      const done = keep || await this.removeNow(rec).catch(() => false);
      if (!done && Date.now() - rec.since < GIVE_UP_MS) continue;
      if (done && !keep) store.log('info', t('merge.nzb.deleted', { label: rec.label, title: rec.title }));
      if (!done) store.log('warn', t('merge.nzb.deleteGaveUp', { label: rec.label, title: rec.title }));
      delete this.removals[tag];
    }
    store.save();
  }
}

module.exports = { UsenetDonors, videosIn, ownFolder };
