const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs');
const L = require('../src/lang');
const { syncLibrary, fileState } = require('../src/library');
const { detectNew, missingMovies } = require('../src/firstgrab');
const { DEFAULT_SETTINGS } = require('../src/store');

const movie = (id, extra = {}) => ({ id, title: `Film ${id}`, year: 2026, monitored: true, hasFile: false, isAvailable: true, images: [], originalLanguage: { name: 'English' }, ...extra });

function setup(movies, { primed = true } = {}) {
  const store = {
    settings: { ...DEFAULT_SETTINGS, firstGrab: true },
    s: { items: {}, proposals: {}, firstGrab: { known: {}, primed: primed ? { radarr: true } : {}, queue: [] } },
    save() {}, log() {},
  };
  const radarr = { enabled: true, get: async (path) => { assert.strictEqual(path, '/movie'); return movies; } };
  const ctx = { store, radarr, sonarr: { enabled: false }, firstGrab: { tracked: () => false }, busyKeys: () => new Set() };
  return { ctx, store };
}

test('film, kterému uživatel smazal soubor, není po načtení knihovny „nově přidaný“ (první stažení ho nestáhne znovu)', async () => {
  L.configure({ primary: 'cs', secondary: 'en' });
  const movies = [movie(5), movie(6)];
  const { ctx, store } = setup(movies);
  store.s.items['radarr:5'] = { key: 'radarr:5', app: 'radarr', arrId: 5, current: { tier: 3, fileIds: [1] } };
  // Načtení knihovny přijde dřív než další průchod prvního stažení (tlačítko Načíst, start po výpadku)
  await syncLibrary(ctx);
  assert.ok(!store.s.items['radarr:5'], 'položka bez souboru z knihovny zmizela');
  const fresh = detectNew(store.s.firstGrab, 'radarr', missingMovies(movies), store.s.items);
  assert.deepStrictEqual(fresh.map((x) => x.key), ['radarr:6'], 'nový je jen film, který v knihovně nikdy nebyl');
  // Film smazaný i z Radarru v paměti nezůstane
  detectNew(store.s.firstGrab, 'radarr', missingMovies([movie(6)]), store.s.items);
  assert.deepStrictEqual(Object.keys(store.s.firstGrab.known), ['radarr:6']);
});

test('bez prvního průchodu (vypnuté první stažení) si načtení knihovny nic nepamatuje', async () => {
  L.configure({ primary: 'cs', secondary: 'en' });
  const { ctx, store } = setup([movie(5)], { primed: false });
  store.s.items['radarr:5'] = { key: 'radarr:5', app: 'radarr', arrId: 5, current: { tier: 3, fileIds: [1] } };
  await syncLibrary(ctx);
  assert.deepStrictEqual(store.s.firstGrab.known, {});
  // starší stav bez záznamu o prvním stažení
  const old = setup([movie(5)]);
  delete old.store.s.firstGrab;
  old.store.s.items['radarr:5'] = { key: 'radarr:5', app: 'radarr', arrId: 5, current: { tier: 3, fileIds: [1] } };
  await syncLibrary(old.ctx);
  assert.ok(!old.store.s.items['radarr:5']);
});

test('jazyk z názvu: neznámý jazyk („Unknown“) není druhý ani primární jazyk, ani když žádný nastavený není', () => {
  const file = (...names) => ({ mediaInfo: { audioLanguages: '' }, languages: names.map((name) => ({ name })) });
  try {
    L.configure({ primary: 'en', secondary: '' });
    assert.strictEqual(L.secondary(), null);
    assert.strictEqual(fileState(file('Unknown'), 'en').tier, 0, 'bez druhého jazyka');
    assert.strictEqual(fileState(file('English'), 'en').tier, 3, 'anglický originál s angličtinou je cíl');
    L.configure({ primary: '', secondary: '' });
    assert.strictEqual(fileState(file('Unknown'), 'en').tier, 0, 'bez primárního jazyka');
    L.configure({ primary: 'cs', secondary: 'en' });
    assert.strictEqual(fileState(file('Unknown'), 'en').tier, 0);
    assert.strictEqual(fileState(file('Czech', 'English'), 'en').tier, 3);
    assert.strictEqual(fileState(file('English'), 'en').tier, 1);
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});
