const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/lang');
const { applyLangCheck } = require('../src/langcheck');

// Položka ověřená poslechem (stopa "eng", slyšet čeština) při hledané češtině
const heardItem = () => ({
  key: 'radarr:1', origLang: 'cs',
  current: { tier: 1, audio: 'eng', fileIds: [7] },
  langCheck: { fileIds: [7], corrected: true, tier: 3, audio: 'cze', files: [{ id: 7, tier: 3, tracks: [{ tag: 'en', used: 'cs', corrected: true }] }] },
});

test('poslech: úroveň se počítá podle aktuálních jazyků, ne podle uložené z doby ověření', () => {
  try {
    L.configure({ primary: 'cs', secondary: 'en' });
    assert.strictEqual(applyLangCheck(heardItem()).current.tier, 3, 'český film s českou řečí = cíl');
    // Po změně hledaného jazyka na němčinu je to soubor bez hledaných jazyků
    L.configure({ primary: 'de', secondary: 'en' });
    const it = applyLangCheck(heardItem());
    assert.strictEqual(it.current.tier, 0);
    assert.strictEqual(it.current.audioSource, 'poslech');
    // Starý záznam bez stop – zůstane uložená úroveň
    const old = heardItem();
    delete old.langCheck.files;
    assert.strictEqual(applyLangCheck(old).current.tier, 3);
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('poslech: stopy za čtvrtou platí podle značky – dabing v páté stopě z položky nezmizí', async () => {
  const A = require('../src/audio');
  const S = require('../src/speech');
  const { checkFile } = require('../src/langcheck');
  const { probe } = A;
  const { detectStream } = S;
  L.configure({ primary: 'cs', secondary: 'en' });
  A.probe = async () => ({ file: '/x/film.mkv', duration: 6000, startTime: 0, audio: ['en', 'de', 'fr', null, 'cs'].map((lang, i) => ({ index: i + 1, lang })) });
  S.detectStream = async (file, index) => ({ lang: [null, 'en', 'de', 'fr', 'es'][index], confidence: 0.9, samples: 3 });
  try {
    const r = await checkFile({ id: 1, path: '/x/film.mkv' }, 'en');
    assert.strictEqual(r.tier, 3);
    assert.strictEqual(r.tracks.length, 5);
    assert.strictEqual(r.tracks[4].used, 'cs');
    assert.strictEqual(r.tracks[4].detected, null, 'pátou stopu nikdo neposlouchal');
  } finally {
    Object.assign(A, { probe });
    Object.assign(S, { detectStream });
  }
});

test('poslech: položka čekajícího návrhu, u které se nic nezapsalo, se neposlouchá dokola a neblokuje frontu', async () => {
  const S = require('../src/speech');
  const { LangChecker } = require('../src/langcheck');
  const { available } = S;
  S.available = () => true;
  try {
    const items = {
      a: { key: 'a', app: 'radarr', title: 'A', year: 2001, current: { tier: 1, fileIds: [1] } },
      b: { key: 'b', app: 'radarr', title: 'B', year: 2002, current: { tier: 1, fileIds: [2] } },
    };
    const store = { s: { items, proposals: { p1: { status: 'pending', itemKey: 'a' } } }, settings: { verifySpeech: true }, save() {}, log() {} };
    const lc = new LangChecker({ store, searcher: { busy: false }, busyKeys: () => new Set() });
    const heard = [];
    // Co vrátí verify(), když Radarr hlásí jiný soubor než knihovna nebo žádný: nic se k položce nezapíše
    lc.verify = async (_ctx, item) => { heard.push(item.key); return { changed: false }; };
    lc.enqueueAll(['b']);
    for (let i = 0; i < 4; i++) await lc.tick();
    assert.deepStrictEqual(heard, ['a', 'b']);
    assert.strictEqual(lc.queue.items.length, 0);
  } finally {
    S.available = available;
  }
});

test('poslech: soubor, který knihovna ještě nezná, se vůbec neposlouchá', async () => {
  const A = require('../src/audio');
  const { verify } = require('../src/langcheck');
  const { probe } = A;
  let probed = 0;
  A.probe = async (file) => { probed++; return { file, duration: 6000, startTime: 0, audio: [] }; };
  try {
    const item = { key: 'radarr:1', app: 'radarr', arrId: 1, title: 'Film', year: 2001, origLang: 'en', current: { tier: 1, fileIds: [7] } };
    const logs = [];
    const ctx = {
      store: { s: { items: { [item.key]: item } }, settings: {}, save() {}, log: (level, msg) => logs.push(msg) },
      radarr: { get: async () => ({ movieFile: { id: 8, path: '/x/novy.mkv' } }) }, // Radarr už má jiný soubor
    };
    assert.deepStrictEqual(await verify(ctx, item), { changed: false });
    assert.strictEqual(probed, 0);
    assert.strictEqual(item.langCheck, undefined);
    assert.strictEqual(logs.length, 1);
  } finally {
    A.probe = probe;
  }
});

test('poslech: výpadek Radarru/Sonarru položku neoznačí jako neúspěšnou a nechá ji ve frontě', async () => {
  const { LangChecker } = require('../src/langcheck');
  const item = { key: 'radarr:1', title: 'Film', current: { fileIds: [1] } };
  const lc = new LangChecker({ store: { settings: {}, s: { items: { 'radarr:1': item }, proposals: {} }, save() {}, log() {} } });
  const entry = { key: item.key };
  lc.queue.items.push(entry);
  lc.verify = async () => { throw new Error('fetch failed'); };
  await lc.check(item, 'test', entry);
  assert.strictEqual(item.langCheck, undefined);
  assert.deepStrictEqual(lc.queue.items, [entry]);
  assert.ok(lc.retryAt > Date.now());
  lc.verify = async () => { throw new Error('soubor nejde přečíst'); };
  await lc.check(item, 'test', entry);
  assert.ok(item.langCheck.error);
  assert.deepStrictEqual(lc.queue.items, []);
});
