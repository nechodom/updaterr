// Minimal NZBGet client (JSON-RPC over HTTP basic auth) – Usenet "donor" releases of which only the audio track is
// used, just like qbit.js does for torrents. API: https://nzbget.com/documentation/api/
const zlib = require('node:zlib');
const { t } = require('./i18n');

// The .nzb could not be fetched from the indexer (not NZBGet's fault) – code 'fetch', same as in qbit.js
const fetchError = (msg) => Object.assign(new Error(msg), { code: 'fetch' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Queue statuses. Anything that is not listed here is some stage of post-processing (par check, unpack, scripts…)
const QUEUED = new Set(['QUEUED', 'FETCHING']);
const LOADING = new Set(['DOWNLOADING', 'PAUSED']);

// Finished with this history status, but the files are not usable: [why (nzbget.why.*), is the release to blame?].
// A full disk or a failed move is a local problem – the same release may be fine next time.
const FAILED = {
  'FAILURE/PAR': ['par', true], 'FAILURE/UNPACK': ['unpack', true], 'FAILURE/HEALTH': ['health', true], 'FAILURE/BAD': ['bad', true],
  'FAILURE/SCAN': ['scan', true], 'FAILURE/FETCH': ['scan', true], 'FAILURE/MOVE': ['move', false],
  'WARNING/PASSWORD': ['password', true], 'WARNING/DAMAGED': ['par', true], 'WARNING/REPAIRABLE': ['par', true],
  'WARNING/HEALTH': ['health', true], 'WARNING/SKIPPED': ['scan', true], 'WARNING/SPACE': ['space', false],
  'DELETED/DUPE': ['dupe', true], 'DELETED/COPY': ['dupe', true], 'DELETED/GOOD': ['dupe', true],
  'DELETED/HEALTH': ['health', true], 'DELETED/BAD': ['bad', true], 'DELETED/SCAN': ['scan', true],
};

// Verdict on a history record: { state: 'done' | 'failed' | 'removed', why, blame }
function verdict(h) {
  const status = String(h.Status || '');
  if (status === 'DELETED/MANUAL') return { state: 'removed' };
  if (FAILED[status]) return { state: 'failed', why: FAILED[status][0], blame: FAILED[status][1] };
  // WARNING/SCRIPT: the download itself is fine, only a user script failed
  if (/^SUCCESS\//.test(status) || status === 'WARNING/SCRIPT') {
    // SUCCESS/GOOD and SUCCESS/MARK are set by hand and say nothing about the repair and unpack results
    if (h.UnpackStatus === 'PASSWORD') return { state: 'failed', why: 'password', blame: true };
    if (h.UnpackStatus === 'FAILURE') return { state: 'failed', why: 'unpack', blame: true };
    if (h.UnpackStatus === 'SPACE') return { state: 'failed', why: 'space', blame: false };
    if (h.ParStatus === 'FAILURE' && h.UnpackStatus !== 'SUCCESS') return { state: 'failed', why: 'par', blame: true };
    return { state: 'done' };
  }
  return { state: 'failed', why: 'other', blame: false }; // a status we don't know: don't use it, don't blame it
}

// Deleting a history record: NZBGet deletes the files of a download that was deleted, could not be repaired or could not
// be unpacked; everything else stays on the disk (HistoryCoordinator::HistoryDelete)
const leavesFiles = (h) => !/^DELETED\//.test(String(h.Status || '')) && !(h.DeleteStatus && h.DeleteStatus !== 'NONE') &&
  h.ParStatus !== 'FAILURE' && h.UnpackStatus !== 'FAILURE' && h.UnpackStatus !== 'PASSWORD';

// 64-bit sizes come as two unsigned 32-bit halves
const bytes = (x, name) => (x[`${name}Lo`] != null || x[`${name}Hi`] != null
  ? (Number(x[`${name}Hi`]) || 0) * 2 ** 32 + (Number(x[`${name}Lo`]) || 0) : (Number(x[`${name}MB`]) || 0) * 1024 ** 2);

// Is `tag` in `text` as a whole word? ("ujob-ab-1" is not in "x.ujob-ab-10" nor in "x.ujob-ab-1-2")
const hasTag = (text, tag) => Boolean(tag) && String(text || '').split(/[^A-Za-z0-9-]+/).includes(tag);

// NZB ids start again from 1 when NZBGet loses its queue folder, so an id alone does not prove a download is ours.
// Every download carries its tag in the name and in a post-processing parameter.
const PARAM = 'updaterr';
const owned = (x, tag) => (x.Parameters || []).some((p) => p.Name === PARAM && p.Value === tag) || hasTag(x.NZBName, tag) || hasTag(x.Name, tag);

// Name of the .nzb = name of the download and of its folder: release title + tag, at most ~180 bytes
function nzbName(title, tag) {
  // eslint-disable-next-line no-control-regex
  let s = String(title || 'donor').replace(/[\\/:*?"<>|{}\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  while (Buffer.byteLength(s) > 180) s = [...s].slice(0, -1).join('');
  return `${s || 'donor'}.${tag}.nzb`;
}

const versionNum = (v) => { const [a, b] = String(v).match(/\d+/g) || []; return (Number(a) || 0) * 1000 + (Number(b) || 0); };

class NzbgetClient {
  constructor({ url, username, password } = {}) {
    // http://user:password@host is how NZBGet's own docs write the address; fetch would refuse it (and print it)
    const m = String(url || '').match(/^(https?:\/\/)([^/@]*)@(.*)$/i);
    const [user, pass] = m ? m[2].split(/:(.*)/s).map((x) => { try { return decodeURIComponent(x); } catch { return x; } }) : [];
    this.url = (m ? m[1] + m[3] : String(url || '')).replace(/\/+$/, '').replace(/\/jsonrpc$/i, '');
    this.username = user || username || 'nzbget';
    this.password = password || pass || '';
    this.ver = null;
    this.snap = null;
    this.snapshotMs = 3000;   // queue and history are read once for all parts of a set
    this.removeWaitMs = 1000; // pause between two looks whether a deleted download is gone
  }

  // NZBGet may run without a password (empty ControlPassword), so the address alone is enough
  get enabled() { return Boolean(this.url); }

  async rpc(method, params = []) {
    const res = await fetch(`${this.url}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`).toString('base64')}` },
      body: JSON.stringify({ version: '1.1', id: 1, method, params }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new Error(t('nzbget.loginFailed', { status: res.status }));
    if (!res.ok) throw new Error(`NZBGet ${method} → HTTP ${res.status}: ${text.slice(0, 200)}`);
    let out;
    try { out = JSON.parse(text); } catch { throw new Error(t('nzbget.badReply', { method })); }
    if (out?.error) throw Object.assign(new Error(`NZBGet ${method}: ${out.error.message || JSON.stringify(out.error)}`), { rpc: true });
    return out?.result;
  }

  async version() {
    this.ver = await this.rpc('version');
    return this.ver;
  }

  // KeepHistory=0: finished downloads leave no record, so neither their result nor their folder can be found out.
  // A user without the right to read the settings: nothing is known, go on.
  async historyOff() {
    const options = await this.rpc('config').catch(() => null);
    const value = Array.isArray(options) ? options.find((o) => o.Name === 'KeepHistory')?.Value : null;
    return /^\s*0+\s*$/.test(String(value ?? ''));
  }

  /**
   * Adds a download and returns its NZB id. The .nzb is fetched here (through the Radarr/Sonarr link) and uploaded,
   * because NZBGet might not reach the link. `tag` identifies the download, see owned().
   */
  async add({ downloadUrl, title, tag, category }) {
    if (!downloadUrl) throw fetchError(t('nzbget.noLink'));
    const content = (await this.fetchNzb(downloadUrl)).toString('base64');
    const v = versionNum(await this.version());
    // DupeMode FORCE: download it even if the user already has a duplicate in the history
    const head = [nzbName(title, tag), content, category, 0, false, false, '', 0, 'FORCE'];
    const pp = ['*Unpack:', 'yes', PARAM, tag]; // name, value, name, value…
    const withAuto = [...head, false, pp];      // AutoCategory: since v25.3
    const without = [...head, pp];
    const [first, second] = v >= 25003 ? [withAuto, without] : [without, withAuto];
    this.snap = null;
    let id;
    try {
      id = await this.rpc('append', first).catch((e) => {
        // Test builds may still have (or already have) the other signature; nothing was added in that case
        if (e.rpc && /param/i.test(e.message)) return this.rpc('append', second);
        throw e;
      });
    } catch (e) {
      // The reply got lost (timeout), but the download may be there – don't leave it behind as an orphan
      const found = e.rpc ? null : await this.find(tag).catch(() => null);
      if (!found) throw e;
      id = found.NZBID;
    }
    if (!(Number(id) > 0)) throw new Error(t('nzbget.rejected'));
    this.snap = null;
    return Number(id);
  }

  async fetchNzb(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw fetchError(t('nzbget.fetchFailed', { status: res.status }));
    let buf = Buffer.from(await res.arrayBuffer());
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      try { buf = zlib.gunzipSync(buf); } catch { throw fetchError(t('nzbget.notNzb')); }
    }
    const start = buf.subarray(0, 65536).toString('utf8');
    if (/<nzb[\s>]/i.test(start)) return buf;
    // Newznab reports errors (download limit reached…) with HTTP 200 and <error code="…" description="…"/>
    const why = start.match(/<error\b[^>]*\bdescription="([^"]*)"/i)?.[1];
    throw fetchError(why ? t('nzbget.indexerError', { error: why }) : t('nzbget.notNzb'));
  }

  // Queue and history. The history is read after the queue: a download that finishes in between is then in both
  // lists, never in neither.
  async snapshot() {
    if (this.snap && Date.now() - this.snap.at < this.snapshotMs) return this.snap;
    const snap = { at: Date.now(), groups: (await this.rpc('listgroups', [0])) || [], history: null };
    this.snap = snap;
    return snap;
  }

  async search(match) {
    const snap = await this.snapshot();
    const q = snap.groups.find(match);
    if (q) return { where: 'queue', x: q };
    snap.history ??= (await this.rpc('history', [false])) || [];
    const h = snap.history.find(match);
    return h ? { where: 'history', x: h } : null;
  }

  lookup(id, tag) { return this.search((x) => Number(x.NZBID) === Number(id) && owned(x, tag)); }
  async find(tag) { this.snap = null; return (await this.search((x) => owned(x, tag)))?.x || null; }

  /**
   * One download: { state, status, … }
   *   queued | loading | post – in the queue: size, left, progress, speed, step (changes as post-processing moves on),
   *     destDir (with InterDir set, the intermediate folder)
   *   done | failed | removed – in the history: dir (where the files are), destDir, why + blame (failed)
   *   gone – NZBGet does not know it (any more)
   */
  async status(id, tag) {
    const hit = await this.lookup(id, tag);
    if (!hit) return { state: 'gone' };
    const { x } = hit;
    const size = bytes(x, 'FileSize');
    if (hit.where === 'history') {
      return { ...verdict(x), status: x.Status, size, dirs: [...new Set([x.FinalDir, x.DestDir].filter(Boolean))], destDir: x.DestDir || null };
    }
    const status = String(x.Status || '');
    if (!QUEUED.has(status) && !LOADING.has(status)) {
      return { state: 'post', status, destDir: x.DestDir || null, size, left: 0, progress: 1, speed: 0, step: `${status}:${x.PostStageProgress ?? ''}` };
    }
    // Extra par files stay paused and are fetched only when needed – they don't count (a paused download is all paused)
    const paused = status === 'PAUSED' ? 0 : bytes(x, 'PausedSize');
    const total = Math.max(0, size - paused);
    const left = Math.max(0, bytes(x, 'RemainingSize') - paused);
    const state = QUEUED.has(status) ? 'queued' : 'loading';
    return { state, status, destDir: x.DestDir || null, size: total, left, progress: total ? Math.min(1, Math.max(0, (total - left) / total)) : 0, speed: status === 'DOWNLOADING' ? await this.speed() : 0 };
  }

  // Total download speed (B/s) – NZBGet doesn't report it per download. Only for display.
  async speed() {
    const snap = await this.snapshot();
    snap.speed ??= Number((await this.rpc('status').catch(() => null))?.DownloadRate) || 0;
    return snap.speed;
  }

  // v18 dropped the Offset argument
  async edit(command, id) {
    const v = versionNum(this.ver || await this.version());
    this.snap = null;
    return this.rpc('editqueue', v >= 18000 ? [command, '', [Number(id)]] : [command, 0, '', [Number(id)]]);
  }

  /**
   * Removes a download from the queue and the history. Deleting takes NZBGet a moment (and a download stopped during
   * post-processing first moves to the history), so it is checked and repeated.
   * Returns { gone, dirs, leftIn } – dirs = the DestDir values NZBGet reported for it, leftIn = the folder in which
   * NZBGet leaves the files (null = it deletes them itself, see leavesFiles()).
   */
  async remove(id, tag, { tries = 5 } = {}) {
    const dirs = new Set();
    let leftIn = null;
    for (let i = 0; ; i++) {
      this.snap = null;
      const hit = await this.lookup(id, tag);
      if (!hit) return { gone: true, dirs: [...dirs], leftIn };
      if (hit.x.DestDir) dirs.add(hit.x.DestDir);
      leftIn = hit.where === 'history' && leavesFiles(hit.x) ? hit.x.FinalDir || hit.x.DestDir || null : null;
      if (i >= tries) return { gone: false, dirs: [...dirs], leftIn };
      if (i) await sleep(this.removeWaitMs);
      const status = String(hit.x.Status || '');
      await this.edit(hit.where === 'history' ? 'HistoryFinalDelete' : QUEUED.has(status) || LOADING.has(status) ? 'GroupFinalDelete' : 'PostDelete', id);
    }
  }
}

module.exports = { NzbgetClient, verdict, hasTag, nzbName };
