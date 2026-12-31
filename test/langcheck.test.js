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
