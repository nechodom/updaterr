'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { QbitClient } = require('../src/qbit');

test('qbit.add: .torrent, který indexer nevydá (HTTP 429), je chyba s code fetch', async () => {
  const srv = http.createServer((req, res) => { res.statusCode = 429; res.end('slow down'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const q = new QbitClient({ url: 'http://127.0.0.1:1', password: 'x' });
    await assert.rejects(q.add({ downloadUrl: `http://127.0.0.1:${srv.address().port}/t`, savepath: '/x', category: 'c', tags: 't' }),
      (e) => e.code === 'fetch' && /HTTP 429/.test(e.message));
    await assert.rejects(q.add({ savepath: '/x', category: 'c', tags: 't' }), (e) => e.code === 'fetch');
  } finally { srv.close(); }
});
