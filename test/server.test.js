// Brány serveru (src/server.js): heslo, veřejné adresy, náhled jen pro čtení, statické soubory, parametry adres.
// Server se jen načte (nespouští se): požadavky jdou na dočasný port na 127.0.0.1 a data do dočasné složky.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

// Žádná služba z prostředí vývojáře: test nesmí nikam volat
for (const k of Object.keys(process.env)) {
  if (/^(RADARR|SONARR|QBIT|NZBGET|JELLYSEERR|TELEGRAM|NTFY|STAGING)_|^(PUBLIC_URL|PRIMARY_LANGUAGE|UPDATE_CHECK|PORT)$/.test(k)) delete process.env[k];
}
const PASSWORD = 'správné heslo';
const TOKEN = 'tajný-token';
Object.assign(process.env, { AUTH_PASSWORD: PASSWORD, WEBHOOK_TOKEN: TOKEN });

const realLog = console.log;
console.log = () => {}; // log serveru do výstupu testů nepatří
const open = [];

// server.js čte READ_ONLY a DATA_DIR při načtení: každá instance má vlastní data a vlastní počítadlo špatných hesel
async function start({ readOnly = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-server-'));
  Object.assign(process.env, { DATA_DIR: dir, READ_ONLY: readOnly ? 'true' : '' });
  delete require.cache[require.resolve('../src/server')];
  const srv = require('../src/server');
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  open.push({ srv, dir });
  const port = srv.server.address().port;
  const call = (method, url, { password, body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, method, path: url, agent: false,
      headers: { ...(password !== undefined ? { Authorization: `Basic ${Buffer.from(`kdokoli:${password}`).toString('base64')}` } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* text */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
  return { ...srv, call };
}

test.after(() => {
  console.log = realLog;
  for (const { srv, dir } of open) {
    srv.server.closeAllConnections();
    srv.server.close();
    clearTimeout(srv.ctx.store.timer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

let main;
test.before(async () => { main = await start(); });

test('heslo: bez něj nebo se špatným 401 (web i API), se správným 200; kontrola zdraví heslo nechce', async () => {
  const none = await main.call('GET', '/api/overview');
  assert.strictEqual(none.status, 401);
  assert.match(none.headers['www-authenticate'], /^Basic /);
  assert.strictEqual((await main.call('GET', '/')).status, 401, 'ani web bez hesla');
  assert.strictEqual((await main.call('GET', '/api/overview', { password: 'špatné' })).status, 401);
  assert.strictEqual((await main.call('GET', '/api/overview', { password: '' })).status, 401);
  const health = await main.call('GET', '/api/health');
  assert.strictEqual(health.status, 200);
  assert.deepStrictEqual(health.json, { ok: true });
  const ok = await main.call('GET', '/api/overview', { password: PASSWORD });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.json.readOnly, false);
  assert.strictEqual(ok.json.version, require('../package.json').version);
  assert.strictEqual(ok.json.repoUrl, 'https://github.com/nechodom/updaterr', 'odkaz na projekt pro „O aplikaci“');
  const web = await main.call('GET', '/', { password: PASSWORD });
  assert.strictEqual(web.status, 200);
  assert.match(web.headers['content-type'], /text\/html/);
});

test('webhook: bez hesla, ale jen se správným tokenem', async () => {
  const hook = (url) => main.call('POST', url, { body: { eventType: 'Test' } });
  assert.strictEqual((await hook('/api/webhook/radarr')).status, 401, 'bez tokenu');
  assert.strictEqual((await hook('/api/webhook/radarr?token=jiny')).status, 401, 'špatný token');
  assert.strictEqual((await hook(`/api/webhook/sonarr?token=${encodeURIComponent(TOKEN)}x`)).status, 401);
  const ok = await hook(`/api/webhook/radarr?token=${encodeURIComponent(TOKEN)}`);
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(ok.json, { ok: true });
  assert.strictEqual((await hook(`/api/webhook/jina?token=${encodeURIComponent(TOKEN)}`)).status, 404, 'neznámá aplikace');
  // Adresa webhooku neotevírá nic dalšího
  assert.strictEqual((await main.call('GET', '/api/webhook/../settings')).status, 401);
  assert.strictEqual((await main.call('GET', '/api/webhook/%2e%2e/settings')).status, 401);
});

test('statické soubory: ven ze složky webu se nedá dostat ani zakódovanou cestou', async () => {
  const get = (url) => main.call('GET', url, { password: PASSWORD });
  assert.strictEqual((await get('/app.js')).status, 200);
  for (const url of ['/..%2f..%2fpackage.json', '/..%2fpackage.json', '/%2e%2e%2fpackage.json', '/..%2fsrc%2fserver.js', '/%2fetc%2fpasswd', '/..%5c..%5cpackage.json', '/locales/..%2f..%2fpackage.json']) {
    const r = await get(url);
    assert.strictEqual(r.status, 404, url);
    assert.ok(!r.text.includes('"name"'), url);
  }
  assert.strictEqual((await get('/%E0%A4%A')).status, 400, 'rozbité kódování spadnout nesmí');
});

test('parametr adresy pojmenovaný jako vlastnost každého objektu (__proto__) → 404 a nic se nepřepíše', async () => {
  const props = ['watch', 'status', 'ignoredUntil', 'lastSearchedAt', 'updatedAt', 'altAudio'];
  try {
    const post = (url) => main.call('POST', url, { password: PASSWORD, body: {} });
    for (const url of ['/api/items/__proto__/watch', '/api/items/__proto__/ignore', '/api/items/__proto__/check', '/api/items/constructor/watch',
      '/api/proposals/__proto__/reject', '/api/proposals/__proto__/grab/abc', '/api/proposals/abc/grab/__proto__', '/api/items/toString/languages']) {
      assert.strictEqual((await post(url)).status, 404, url);
    }
    for (const k of props) assert.strictEqual({}[k], undefined, `Object.prototype.${k}`);
    // Neznámá položka dál odpovídá 404 s vlastní hláškou
    const unknown = await post('/api/items/radarr%3A999/watch');
    assert.strictEqual(unknown.status, 404);
    assert.ok(unknown.json.error);
  } finally {
    for (const k of props) delete Object.prototype[k];
  }
});

test('jedna položka: otevřený detail si bere jen ji, neznámá je 404', async () => {
  const { store } = main.ctx;
  const keep = store.s.items;
  try {
    store.s.items = { 'radarr:7': { key: 'radarr:7', app: 'radarr', arrId: 7, title: 'Film', year: 2020, current: { tier: 1, fileIds: [1] } },
      'radarr:8': { key: 'radarr:8', app: 'radarr', arrId: 8, title: 'Chybí', missing: true, current: { tier: 0, fileIds: [] } } };
    const one = await main.call('GET', `/api/items/${encodeURIComponent('radarr:7')}`, { password: PASSWORD });
    assert.deepStrictEqual([one.status, one.json.key], [200, 'radarr:7']);
    const list = await main.call('GET', '/api/items', { password: PASSWORD });
    assert.deepStrictEqual(one.json, list.json.find((x) => x.key === 'radarr:7'), 'stejný tvar jako v seznamu');
    assert.strictEqual((await main.call('GET', '/api/items/radarr%3A404', { password: PASSWORD })).status, 404);
    assert.strictEqual((await main.call('GET', '/api/items/radarr%3A8', { password: PASSWORD })).status, 404, 'položka bez souboru v seznamu není');
  } finally { store.s.items = keep; }
});

test('ostatní série: díry jen mezi nejnižší a nejvyšší staženou (série číslované rokem)', () => {
  const { store } = main.ctx;
  const season = (id, n, tier) => [`sonarr:${id}:${n}`, { key: `sonarr:${id}:${n}`, app: 'sonarr', arrId: id, season: n, current: { tier } }];
  const keep = store.s.items;
  try {
    store.s.items = Object.fromEntries([season(5, 2019, 1), season(5, 2021, 3), season(6, 1, 2), season(6, 2, 2), season(6, 4, 3), season(7, 2, 1), season(7, 3, 1)]);
    assert.deepStrictEqual(main.otherSeasons({ itemKey: 'sonarr:5:2019' }), [{ season: 2020, tier: null }, { season: 2021, tier: 3 }]);
    assert.deepStrictEqual(main.otherSeasons({ itemKey: 'sonarr:6:1' }), [{ season: 2, tier: 2 }, { season: 3, tier: null }, { season: 4, tier: 3 }]);
    // běžné číslování: chybějící první série v přehledu zůstává
    assert.deepStrictEqual(main.otherSeasons({ itemKey: 'sonarr:7:2' }), [{ season: 1, tier: null }, { season: 3, tier: 1 }]);
    assert.deepStrictEqual(main.otherSeasons({ itemKey: 'sonarr:404:1' }), []);
  } finally { store.s.items = keep; }
});

test('náhled jen pro čtení: měnit jde jen stav v data/, nic, co stahuje nebo maže', async () => {
  const ro = await start({ readOnly: true });
  const call = (method, url, body = {}) => ro.call(method, url, { password: PASSWORD, body });
  assert.strictEqual((await ro.call('GET', '/api/overview', { password: PASSWORD })).json.readOnly, true);
  for (const [method, url] of [['POST', '/api/backups/x/delete'], ['POST', '/api/backups/retention'], ['POST', '/api/proposals/x/grab/y'], ['POST', '/api/items/x/check'],
    ['POST', '/api/items/x/syncfix'], ['POST', '/api/downloads/x/cancel'], ['DELETE', '/api/bad-donors/x'], ['POST', '/api/notify/test'], ['POST', '/api/gpu/check'],
    ['POST', '/api/check-all'], ['DELETE', '/api/verify-all'], ['POST', `/api/webhook/radarr?token=${encodeURIComponent(TOKEN)}`]]) {
    assert.strictEqual((await call(method, url)).status, 403, `${method} ${url}`);
  }
  const saved = await call('PUT', '/api/settings', { recheckDays: 21 });
  assert.strictEqual(saved.status, 200);
  assert.strictEqual(saved.json.settings.recheckDays, 21);
  assert.strictEqual((await call('POST', '/api/notifications/read')).status, 200);
  assert.strictEqual((await ro.call('POST', '/api/backups/x/delete')).status, 401, 'heslo platí i v náhledu');
});

test('zkoušení hesel: po 10 špatných za minutu dostane adresa 429 i se správným heslem; do logu jeden řádek', async () => {
  const srv = await start();
  for (let i = 0; i < 15; i++) assert.strictEqual((await srv.call('GET', '/api/overview')).status, 401); // bez hesla se nepočítá
  assert.strictEqual((await srv.call('GET', '/api/overview', { password: PASSWORD })).status, 200);
  for (let i = 0; i < 10; i++) assert.strictEqual((await srv.call('GET', '/api/overview', { password: `pokus ${i}` })).status, 401, `pokus ${i}`);
  const blocked = await srv.call('GET', '/api/overview', { password: PASSWORD });
  assert.strictEqual(blocked.status, 429);
  assert.strictEqual(blocked.headers['retry-after'], '60');
  assert.strictEqual((await srv.call('GET', '/')).status, 429);
  assert.strictEqual((await srv.call('GET', '/api/health')).status, 200, 'kontrola zdraví běží dál');
  assert.strictEqual((await srv.call('POST', `/api/webhook/radarr?token=${encodeURIComponent(TOKEN)}`, { body: { eventType: 'Test' } })).status, 200, 'webhook taky');
  const warns = srv.ctx.store.s.log.filter((l) => l.level === 'warn' && l.msg.includes('127.0.0.1'));
  assert.strictEqual(warns.length, 1, 'jeden řádek za minutu, ne za každý pokus');
});
