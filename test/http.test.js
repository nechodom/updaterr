const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const http = require('node:http');
const zlib = require('node:zlib');
const { send, publicCand } = require('../src/http');

test('kandidát pro web nemá odkazy ke stažení (API klíč Prowlarru) ani interní data Radarru', () => {
  const c = publicCand({ guid: 'g', title: 'T', downloadUrl: 'http://prowlarr/1/download?apikey=SECRET', magnetUrl: 'magnet:?xt=x', arr: { q: 1 }, arrRejections: ['x'], infoUrl: 'https://t/1' });
  assert.ok(!JSON.stringify(c).includes('SECRET'));
  assert.strictEqual(c.magnetUrl, undefined);
  assert.strictEqual(c.arr, undefined);
  assert.strictEqual(c.infoUrl, 'https://t/1');
  assert.strictEqual(publicCand(null), null);
  // Sada epizod: odkazy jsou i u dílů a jejich záložních zdrojů
  const set = publicCand({ guid: 's', parts: [{ title: 'E01', downloadUrl: 'http://x/1?apikey=SECRET', alts: [{ title: 'E01b', magnetUrl: 'magnet:?xt=y', downloadUrl: 'http://x/2?apikey=SECRET' }] }] });
  assert.ok(!JSON.stringify(set).includes('SECRET') && !JSON.stringify(set).includes('magnet:'));
  assert.strictEqual(set.parts[0].alts[0].title, 'E01b');
});

test('JSON: gzip pro velké odpovědi, ETag a 304 pro nezměněná data', async () => {
  const data = { list: Array.from({ length: 500 }, (_, i) => ({ i, title: `Film ${i}` })) };
  const server = http.createServer((req, res) => send(res, 200, data));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const get = (headers) => new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  try {
    const a = await get({ 'Accept-Encoding': 'gzip' });
    assert.strictEqual(a.res.statusCode, 200);
    assert.strictEqual(a.res.headers['content-encoding'], 'gzip');
    assert.deepStrictEqual(JSON.parse(zlib.gunzipSync(a.body)), data);
    const etag = a.res.headers.etag;
    assert.ok(etag);
    const b = await get({ 'If-None-Match': etag });
    assert.strictEqual(b.res.statusCode, 304);
    assert.strictEqual(b.body.length, 0);
    const c = await get({});
    assert.strictEqual(c.res.headers['content-encoding'], undefined);
    assert.deepStrictEqual(JSON.parse(c.body), data);
  } finally { server.close(); }
});

test('CSRF: změny z cizí stránky se odmítnou, ntfy tlačítka (bez Originu) a webhooky projdou', () => {
  const { csrfBlocked } = require('../src/http');
  const req = (method, headers = {}) => ({ method, headers: { host: '192.168.1.10:5290', ...headers } });
  const p = '/api/proposals/abc/grab/123';
  assert.strictEqual(csrfBlocked(req('POST', { origin: 'http://192.168.1.10:5290', 'sec-fetch-site': 'same-origin' }), p), false, 'vlastní web');
  assert.strictEqual(csrfBlocked(req('POST'), p), false, 'ntfy tlačítko / curl bez Originu');
  assert.strictEqual(csrfBlocked(req('POST', { origin: 'https://zla.stranka.pri' }), p), true);
  assert.strictEqual(csrfBlocked(req('POST', { 'sec-fetch-site': 'cross-site' }), p), true, 'formulář z cizí stránky bez Originu');
  assert.strictEqual(csrfBlocked(req('PUT', { origin: 'http://192.168.1.10:9999', 'sec-fetch-site': 'same-site' }), '/api/settings'), true, 'jiný port = jiný web');
  assert.strictEqual(csrfBlocked(req('DELETE', { origin: 'null' }), '/api/bad-donors/x'), true);
  assert.strictEqual(csrfBlocked(req('GET', { origin: 'https://zla.stranka.pri', 'sec-fetch-site': 'cross-site' }), '/api/overview'), false, 'čtení se neblokuje');
  assert.strictEqual(csrfBlocked(req('POST', { origin: 'https://radarr.example', 'sec-fetch-site': 'cross-site' }), '/api/webhook/radarr'), false);
  assert.strictEqual(csrfBlocked(req('POST', { origin: 'https://updaterr.example', 'x-forwarded-host': 'updaterr.example' }), p), false, 'za reverzní proxy');
});

test('heslo a token: porovnání nezávisí na délce ani na tom, kde se liší; prázdné nikdy nesedí', () => {
  const { sameSecret } = require('../src/http');
  assert.strictEqual(sameSecret('tajné heslo', 'tajné heslo'), true);
  assert.strictEqual(sameSecret('tajné hesl', 'tajné heslo'), false);
  assert.strictEqual(sameSecret('x'.repeat(5000), 'tajné heslo'), false, 'jiná délka nevadí (timingSafeEqual by jinak spadl)');
  assert.strictEqual(sameSecret(undefined, 'tajné heslo'), false);
  assert.strictEqual(sameSecret(null, 'null'), false);
  assert.strictEqual(sameSecret('', ''), false);
});

test('špatná hesla: 10 za minutu adresu na minutu zablokuje, do logu jde jeden řádek za minutu', () => {
  const { loginGuard } = require('../src/http');
  let now = 1_000_000;
  const g = loginGuard({ now: () => now });
  assert.strictEqual(g.blocked('10.0.0.5'), false);
  assert.strictEqual(g.fail('10.0.0.5'), true, 'první špatný pokus se zapíše');
  for (let i = 2; i <= 9; i++) assert.strictEqual(g.fail('10.0.0.5'), false, 'další už ne');
  assert.strictEqual(g.blocked('10.0.0.5'), false, 'devět pokusů ještě projde');
  now += 30_000;
  g.fail('10.0.0.5');
  assert.strictEqual(g.blocked('10.0.0.5'), true);
  assert.strictEqual(g.blocked('10.0.0.6'), false, 'jiná adresa zablokovaná není');
  now += 59_000;
  assert.strictEqual(g.blocked('10.0.0.5'), true);
  now += 2000;
  assert.strictEqual(g.blocked('10.0.0.5'), false, 'po minutě zase smí');
  assert.strictEqual(g.fail('10.0.0.5'), true, 'nové okno, nový řádek v logu');
  // Pár překlepů rozložených v čase nikoho nezablokuje
  for (let i = 0; i < 30; i++) { now += 61_000; g.fail('10.0.0.7'); }
  assert.strictEqual(g.blocked('10.0.0.7'), false);
  // Počítadla nerostou bez omezení
  for (let i = 0; i < 5000; i++) g.fail(`fd00::${i.toString(16)}`);
  assert.ok(g.size() <= 1000, `v paměti zůstalo ${g.size()} adres`);
});
