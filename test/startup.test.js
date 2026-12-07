const test = require('node:test');
const assert = require('node:assert');
const { connectWithWait, startupWaitMs, permanent } = require('../src/startup');

// Hodiny, které posouvá jen sleep – test nečeká doopravdy
function clock() {
  let t = 0;
  const sleeps = [];
  return { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, sleeps };
}
const failing = (times, error = new Error('fetch failed')) => {
  let calls = 0;
  const fn = async () => { calls++; if (calls <= times) throw error; return { version: '6.0' }; };
  return Object.assign(fn, { calls: () => calls });
};

test('služba, která odpoví hned, se nezdrží a nic se nehlásí', async () => {
  const c = clock();
  let waits = 0;
  const r = await connectWithWait(failing(0), { deadline: 90_000, ...c, onWait: () => waits++ });
  assert.deepStrictEqual([r.version, c.sleeps.length, waits], ['6.0', 0, 0]);
});

test('služba, která po restartu ještě neběží: čeká se a po naběhnutí se připojí bez chyby', async () => {
  const c = clock();
  const fn = failing(3);
  const waits = [];
  const r = await connectWithWait(fn, { deadline: 90_000, ...c, onWait: (e, left) => waits.push([e.message, left]) });
  assert.strictEqual(r.version, '6.0');
  assert.strictEqual(fn.calls(), 4);
  assert.deepStrictEqual(c.sleeps, [3000, 3000, 3000]);
  assert.deepStrictEqual(waits, [['fetch failed', 90_000]], 'čekání se ohlásí jen jednou');
});

test('služba, která nenaběhne vůbec: po lhůtě poslední chyba, nečeká se déle než lhůta', async () => {
  const c = clock();
  const fn = failing(Infinity);
  await assert.rejects(connectWithWait(fn, { deadline: 10_000, delayMs: 4000, ...c }), /fetch failed/);
  assert.deepStrictEqual(c.sleeps, [4000, 4000, 2000]);
  assert.strictEqual(c.now(), 10_000);
});

test('špatný klíč nebo adresa (HTTP 4xx) se hlásí hned, chyba serveru (5xx) se zkouší znovu', async () => {
  const c = clock();
  const bad = failing(Infinity, new Error('radarr GET /system/status → HTTP 401'));
  await assert.rejects(connectWithWait(bad, { deadline: 90_000, ...c }), /HTTP 401/);
  assert.deepStrictEqual([bad.calls(), c.sleeps.length], [1, 0]);
  const starting = failing(2, new Error('sonarr GET /system/status → HTTP 503'));
  assert.strictEqual((await connectWithWait(starting, { deadline: 90_000, ...c })).version, '6.0');
  assert.ok(permanent(new Error('HTTP 404')) && !permanent(new Error('HTTP 502')) && !permanent(new Error('fetch failed')));
});

test('bez lhůty (STARTUP_WAIT_SEC=0) se chová jako dřív: jeden pokus', async () => {
  const c = clock();
  const fn = failing(1);
  await assert.rejects(connectWithWait(fn, { deadline: 0, ...c }), /fetch failed/);
  assert.deepStrictEqual([fn.calls(), c.sleeps.length], [1, 0]);
});

test('STARTUP_WAIT_SEC: výchozí 90 s, 0 vypíná, nesmysl a záporné hodnoty neprojdou', () => {
  assert.strictEqual(startupWaitMs({}), 90_000);
  assert.strictEqual(startupWaitMs({ STARTUP_WAIT_SEC: '' }), 90_000);
  assert.strictEqual(startupWaitMs({ STARTUP_WAIT_SEC: '0' }), 0);
  assert.strictEqual(startupWaitMs({ STARTUP_WAIT_SEC: '30' }), 30_000);
  assert.strictEqual(startupWaitMs({ STARTUP_WAIT_SEC: 'abc' }), 90_000);
  assert.strictEqual(startupWaitMs({ STARTUP_WAIT_SEC: '-5' }), 0);
  assert.strictEqual(startupWaitMs({ STARTUP_WAIT_SEC: '99999' }), 600_000);
});
