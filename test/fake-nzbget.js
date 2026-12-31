// Fake NZBGet for the tests: JSON-RPC over HTTP with a queue, a history and real folders, plus an indexer (/nzb/…).
// It behaves like the real one where it matters: files of a finished download stay after its history record is
// deleted (those of a failed or deleted one don't), KeepHistory=0 leaves no record at all, a download stopped during post-processing goes to the history first, ids are plain numbers.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const split = (name, n) => ({ [`${name}Lo`]: n % 2 ** 32, [`${name}Hi`]: Math.floor(n / 2 ** 32), [`${name}MB`]: Math.round(n / 1024 ** 2) });

async function fakeNzbget(root, { version = '25.3', username = 'nzbget', password = 'secret', signature = null } = {}) {
  const s = {
    root, version, username, password,
    autoCategory: signature ? signature === 'new' : Number(version.split('.')[0]) * 100 + Number(version.split('.')[1]) >= 2503,
    queue: [], history: [], calls: [], appends: [], fetched: [], nextId: 1,
    refuse: new Map(),   // /nzb/<name> → { status, body }
    failHttp: 0,         // answer everything with this HTTP status
    dropReply: null,     // method whose reply gets lost (the work is done)
    busyDeletes: 0,      // how many delete commands are ignored
    keepHistory: '30',   // option KeepHistory
  };

  const add = (name, category, pp, id = s.nextId++) => {
    const params = [];
    for (let i = 0; i < pp.length; i += 2) params.push({ Name: pp[i], Value: pp[i + 1] });
    const x = { NZBID: id, NZBName: name, Kind: 'NZB', Category: category, DestDir: path.join(root, category, name), FinalDir: '', Status: 'QUEUED',
      Parameters: params, ...split('FileSize', 6 * 1024 ** 3), ...split('RemainingSize', 6 * 1024 ** 3), ...split('PausedSize', 0) };
    s.queue.push(x);
    return x;
  };
  const drop = (list, x) => { const i = list.indexOf(x); if (i >= 0) list.splice(i, 1); };

  s.byName = (part) => [...s.queue, ...s.history].find((x) => x.NZBName.includes(part));
  s.addForeign = (name, category = 'updaterr') => add(name, category, []);
  s.progress = (x, left, status = 'DOWNLOADING', extra = {}) => Object.assign(x, { Status: status, ...split('RemainingSize', left), ...extra });
  // Finish a download: files = { 'relative/name.mkv': size }
  s.finish = (x, status, files = {}, extra = {}) => {
    drop(s.queue, x);
    Object.assign(x, { Status: status, DeleteStatus: /^DELETED\/|\/HEALTH$/.test(status) ? status.split('/')[1] : 'NONE',
      ParStatus: status === 'FAILURE/PAR' ? 'FAILURE' : 'SUCCESS',
      UnpackStatus: { 'FAILURE/UNPACK': 'FAILURE', 'WARNING/PASSWORD': 'PASSWORD', 'WARNING/SPACE': 'SPACE' }[status] || 'SUCCESS', ...extra });
    for (const [name, size] of Object.entries(files)) {
      const f = path.join(x.DestDir, name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, Buffer.alloc(size));
    }
    if (s.keepHistory !== '0') s.history.unshift(x);
    return x;
  };

  const methods = {
    version: () => s.version,
    config: () => [{ Name: 'MainDir', Value: root }, { Name: 'KeepHistory', Value: s.keepHistory }],
    status: () => ({ DownloadRate: 5 * 1024 ** 2 }),
    listgroups: () => s.queue,
    history: () => s.history,
    append: (p) => {
      const pp = p[s.autoCategory ? 10 : 9];
      if ((s.autoCategory && typeof p[9] !== 'boolean') || !Array.isArray(pp)) return { error: { name: 'JSONRPCError', code: 2, message: 'Invalid parameter' } };
      const [filename, content, category, priority, top, paused, dupeKey, dupeScore, dupeMode] = p;
      s.appends.push({ filename, content: Buffer.from(content, 'base64').toString(), category, priority, top, paused, dupeKey, dupeScore, dupeMode, args: p.length, pp });
      return add(filename.replace(/\.nzb$/, ''), category, pp).NZBID;
    },
    editqueue: (p) => {
      const old = Number(s.version.split('.')[0]) < 18;
      if (p.length !== (old ? 4 : 3)) return { error: { name: 'JSONRPCError', code: 2, message: 'Invalid parameter' } };
      const [command, ids] = [p[0], p.at(-1)];
      if (s.busyDeletes > 0) { s.busyDeletes--; return true; }
      for (const id of ids) {
        const q = s.queue.find((x) => x.NZBID === id);
        const h = s.history.find((x) => x.NZBID === id);
        if (command === 'GroupFinalDelete' && q) { drop(s.queue, q); fs.rmSync(q.DestDir, { recursive: true, force: true }); }
        else if (command === 'PostDelete' && q) { drop(s.queue, q); q.Status = 'DELETED/MANUAL'; q.DeleteStatus = 'MANUAL'; s.history.unshift(q); }
        else if (command === 'HistoryFinalDelete' && h) {
          drop(s.history, h);
          if (h.DeleteStatus !== 'NONE' || h.ParStatus === 'FAILURE' || /^(FAILURE|PASSWORD)$/.test(h.UnpackStatus)) fs.rmSync(h.DestDir, { recursive: true, force: true });
        }
        else return false;
      }
      return true;
    },
  };

  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/nzb/')) {
      const name = req.url.slice(5);
      s.fetched.push(name);
      const r = s.refuse.get(name) || { status: 200, body: `<?xml version="1.0"?>\n<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><!-- ${name} --></nzb>` };
      res.statusCode = r.status;
      return res.end(r.body);
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if (s.failHttp) { res.statusCode = s.failHttp; return res.end('down'); }
    if (req.headers.authorization !== `Basic ${Buffer.from(`${s.username}:${s.password}`).toString('base64')}`) { res.statusCode = 401; return res.end('no'); }
    const { method, params } = JSON.parse(Buffer.concat(chunks).toString());
    s.calls.push([method, ...(method === 'append' ? [] : params)]);
    const out = methods[method] ? methods[method](params) : { error: { message: `Invalid procedure ${method}` } };
    if (s.dropReply === method) { s.dropReply = null; return req.socket.destroy(); }
    return res.end(JSON.stringify(out?.error ? { version: '1.1', error: out.error } : { version: '1.1', result: out }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}`;
  s.nzb = (name) => `${s.url}/nzb/${name}`;
  s.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  s.deletes = () => s.calls.filter((c) => c[0] === 'editqueue').map((c) => [c[1], ...c.at(-1)]);
  return s;
}

// Client for the fake that doesn't wait or cache
function clientFor(fake, extra = {}) {
  const { NzbgetClient } = require('../src/nzbget');
  const c = new NzbgetClient({ url: fake.url, username: fake.username, password: fake.password, ...extra });
  c.snapshotMs = 0;
  c.removeWaitMs = 1;
  return c;
}

module.exports = { fakeNzbget, clientFor };
