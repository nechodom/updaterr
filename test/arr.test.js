const test = require('node:test');
const assert = require('node:assert');
const { ArrClient } = require('../src/arr');

// Fronta po stránkách: `total` záznamů, stránka nejvýš 1000 (víc Radarr/Sonarr nevydá)
function client(kind, total, { noTotal = false, lie = false } = {}) {
  const c = new ArrClient(kind, 'http://arr', 'key');
  const pages = [];
  c.get = async (path, query) => {
    assert.strictEqual(path, '/queue');
    pages.push(query.page);
    const from = (query.page - 1) * query.pageSize;
    const n = lie ? query.pageSize : Math.max(0, Math.min(query.pageSize, total - from));
    const records = Array.from({ length: n }, (_, i) => ({ id: from + i + 1 }));
    return noTotal ? { records } : { page: query.page, pageSize: query.pageSize, totalRecords: total, records };
  };
  return { c, pages };
}

test('fronta: jedna stránka stačí, když se na ni vejde všechno', async () => {
  const { c, pages } = client('radarr', 3);
  assert.deepStrictEqual((await c.queue()).map((r) => r.id), [1, 2, 3]);
  assert.deepStrictEqual(pages, [1]);
  const empty = client('radarr', 0);
  assert.deepStrictEqual(await empty.c.queue(), []);
  assert.deepStrictEqual(empty.pages, [1]);
});

test('fronta Sonarru s víc než 1000 záznamy (záznam na každou epizodu) se načte celá', async () => {
  const { c, pages } = client('sonarr', 2500);
  const records = await c.queue();
  assert.strictEqual(records.length, 2500);
  assert.strictEqual(records.at(-1).id, 2500, 'i stahování z poslední stránky se najde');
  assert.deepStrictEqual(pages, [1, 2, 3]);
});

test('fronta: odpověď bez počtu záznamů nebo s nesmyslným počtem nezacyklí', async () => {
  const a = client('sonarr', 5, { noTotal: true });
  assert.strictEqual((await a.c.queue()).length, 5);
  assert.deepStrictEqual(a.pages, [1]);
  const b = client('sonarr', Infinity, { lie: true });
  const records = await b.c.queue();
  assert.ok(b.pages.length <= 20, `nejvýš pár stránek, bylo ${b.pages.length}`);
  assert.strictEqual(records.length, b.pages.length * 1000);
});
