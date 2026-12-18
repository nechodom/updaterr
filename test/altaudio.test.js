const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const L = require('../src/lang');
const { fileState, seasonState } = require('../src/library');
const { Merger, mergeCandidates, neededLangs, altLangs, clearAlt } = require('../src/merge');
const { candId } = require('../src/search');
const W = require('../src/watch');
const LC = require('../src/langcheck');
const { DEFAULT_SETTINGS } = require('../src/store');

// Knihovna s ruštinou jako dabingem a angličtinou jako druhým jazykem (issue #13)
const conf = () => L.configure({ primary: 'ru', secondary: 'en', extra: '' });

const GB = 1024 ** 3;
const rel = (guid, title, extra = {}) => ({ guid, indexerId: 1, indexer: 'X', title, seeders: 30, size: 4 * GB, protocol: 'torrent',
  quality: { quality: { name: 'Bluray-1080p', resolution: 1080, source: 'bluray' } }, languages: [], rejections: [], ...extra });
const mkStore = (settings = {}) => ({ settings: { ...DEFAULT_SETTINGS, verifySpeech: false, stagingDir: '/staging', ...settings }, s: { ignoredGuids: {}, items: {}, badDonors: {}, proposals: {}, wantLangs: {} }, save() {}, log() {} });
const H = { HARD_REJECT: /x^/, rejectionsOf: () => [], isLocalIndexer: () => false };
const ctxOf = (store = mkStore()) => ({ store, qbit: { enabled: true } });
const movie = (cur = {}, extra = {}) => ({ key: 'radarr:1', app: 'radarr', arrId: 1, origLang: 'en',
  current: { tier: 3, quality: 'Bluray-1080p', res: 1080, qrank: 30, audioSource: 'mediainfo', fileIds: [1], extraMissing: [], langs: ['ru', 'en'], ...cur }, ...extra });

test('stav souboru: jazyky stop jako kódy – jen když je známe ze souboru', () => {
  conf();
  const f = (audioLanguages) => fileState({ mediaInfo: { audioLanguages }, quality: { quality: { name: 'Bluray-1080p', resolution: 1080 } } }, 'en');
  assert.deepStrictEqual(f('rus/eng').langs, ['ru', 'en']);
  assert.deepStrictEqual(fileState({ mediaInfo: {}, languages: [{ name: 'Russian' }], quality: {} }, 'en').langs, [], 'jazyk jen z názvu');
  const ep = (audioLanguages) => ({ id: 1, mediaInfo: audioLanguages ? { audioLanguages } : {}, languages: [{ name: 'Russian' }], quality: {} });
  assert.deepStrictEqual(seasonState([ep('rus/eng'), ep('rus')], 'en').langs, ['ru', 'en'], 'série: jazyk aspoň v jedné epizodě');
  assert.deepStrictEqual(seasonState([ep('rus/eng'), ep(null)], 'en').langs, [], 'epizoda s jazykem jen z názvu → série se neřeší');
});

test('druh překladu z názvu releasu: jen to, co v něm opravdu je', () => {
  assert.deepStrictEqual(L.voiceTypes('Movie.2020.1080p.BluRay.Rus.Dub.x264'), ['dub']);
  assert.deepStrictEqual(L.voiceTypes('Movie 2020 BDRip 1080p MVO LostFilm'), ['mvo']);
  assert.deepStrictEqual(L.voiceTypes('Фильм (2020) BDRip | Дубляж, AVO Гаврилов'), ['dub', 'avo']);
  assert.deepStrictEqual(L.voiceTypes('Фильм (2020) Многоголосый закадровый'), ['mvo']);
  assert.deepStrictEqual(L.voiceTypes('Movie.2020.VO.1080p'), ['vo']);
  assert.deepStrictEqual(L.voiceTypes('Movie.2020.1080p.BluRay.x264-DUBBY'), [], 'část jiného slova se nepočítá');
  assert.deepStrictEqual(L.voiceTypes('Avocado.Movie.2020.Volcano.1080p'), []);
  assert.deepStrictEqual(L.voiceTypes(null), []);
});

test('co doplnit: alternativní stopa jen k jazyku, který soubor má a je ověřený ze stop', () => {
  conf();
  assert.deepStrictEqual(neededLangs(movie()), [], 'bez přání se k hotové položce nic nehledá');
  assert.deepStrictEqual(neededLangs(movie({}, { altAudio: ['ru'] })), ['ru']);
  assert.deepStrictEqual(altLangs(movie({}, { altAudio: ['de'] })), [], 'jazyk, který v souboru není');
  assert.deepStrictEqual(altLangs(movie({ audioSource: 'nazev' }, { altAudio: ['ru'] })), [], 'jazyk souboru jen z názvu');
  assert.deepStrictEqual(altLangs(movie({ langs: undefined }, { altAudio: ['ru'] })), [], 'stav ze starší verze bez seznamu jazyků');
  // Soubor jen s angličtinou: napřed chybějící dabing, pak alternativní anglická stopa
  const enOnly = movie({ tier: 1, langs: ['en'] }, { altAudio: ['en'] });
  assert.deepStrictEqual(neededLangs(enOnly), ['ru', 'en']);
  const it = movie({}, { altAudio: ['ru', 'en'] });
  clearAlt(it, 'ru');
  assert.deepStrictEqual(it.altAudio, ['en']);
  clearAlt(it, 'en');
  assert.strictEqual('altAudio' in it, false, 'prázdné přání se neukládá');
});

test('donoři alternativní stopy: nabídne se víc releasů s tím jazykem, soubor zůstává a nic se nestahuje samo', () => {
  conf();
  const store = mkStore({ autoGrab: 'any' });
  const item = movie({ sceneName: 'Movie.2020.1080p.BluRay.Rus.VO.x264-OWN' }, { altAudio: ['ru'] });
  const releases = [
    rel('own', 'Movie.2020.1080p.BluRay.Rus.VO.x264-OWN'),
    rel('dub', 'Movie.2020.1080p.BluRay.Rus.Dub.x264-A', { seeders: 80 }),
    rel('mvo', 'Movie.2020.1080p.WEB-DL.Rus.MVO.x264-B', { size: 2 * GB }),
    rel('en', 'Movie.2020.1080p.BluRay.x264-C'),
    rel('multi', 'Movie.2020.1080p.BluRay.MULTI.x264-D'),
    rel('arr', 'Movie.2020.1080p.BluRay.x264-E', { languages: [{ name: 'Russian' }] }),
    rel('dead', 'Movie.2020.1080p.BluRay.Rus.Dub.x264-F', { seeders: 0 }),
  ];
  const c = mergeCandidates(item, releases, ctxOf(store), H);
  assert.deepStrictEqual(c.map((x) => x.guid).sort(), ['arr', 'dub', 'mvo'], 'vlastní release, releasy bez ruštiny, MULTI a mrtvý torrent ne');
  for (const x of c) {
    assert.deepStrictEqual([x.kind, x.mergeLang, x.altAudio, x.extraLang, x.tier, x.quality], ['merge', 'ru', true, true, 3, 'Bluray-1080p']);
    assert.match(x.notes[0], /přidá další RU stopu vedle stávajících/);
    assert.strictEqual(W.autoAllowed(store, item, x), false, 'překlad vybírá vždy člověk');
  }
  assert.deepStrictEqual(c.find((x) => x.guid === 'dub').voice, ['dub']);
  assert.match(c.find((x) => x.guid === 'mvo').notes[1], /překlad podle názvu releasu: vícehlasý \(MVO\)/);
  assert.strictEqual(c.find((x) => x.guid === 'arr').confidence, 'likely', 'jazyk jen podle Radarru');
  assert.strictEqual(c.find((x) => x.guid === 'arr').notes.length, 1, 'bez druhu překladu v názvu se nic nedomýšlí');
  assert.strictEqual(new Set(c.map(candId)).size, 3);

  const many = Array.from({ length: 9 }, (_, i) => rel(`r${i}`, `Movie.2020.1080p.BluRay.Rus.Dub.x264-G${i}`, { seeders: 20 + i }));
  assert.strictEqual(mergeCandidates(item, many, ctxOf(store), H).length, 6, 'nejvýš šest donorů na jazyk');
  assert.deepStrictEqual(mergeCandidates(movie(), releases, ctxOf(store), H), [], 'bez přání žádní donoři');
  assert.deepStrictEqual(mergeCandidates(item, releases, ctxOf(mkStore({ mergeEnabled: false })), H), [], 'vypnuté přidávání zvuku');
});

test('čekající návrh: donoři alternativní stopy zůstanou, dokud přání trvá', () => {
  conf();
  const store = mkStore();
  const item = movie({}, { altAudio: ['ru'] });
  const cands = mergeCandidates(item, [rel('dub', 'Movie.2020.1080p.BluRay.Rus.Dub.x264-A')], ctxOf(store), H);
  const p = { status: 'pending', itemKey: item.key, candidates: [...cands] };
  assert.strictEqual(LC.prune({ store }, p, item), 0);
  assert.strictEqual(p.status, 'pending');
  clearAlt(item, 'ru');
  assert.strictEqual(LC.prune({ store }, p, item), 1, 'po zrušení přání (nebo po sloučení) se nabídka odebere');
  assert.strictEqual(p.status, 'expired');
});

test('cíl sloučení: alternativní stopa míří do souboru, který jazyk už má', async () => {
  conf();
  const store = mkStore();
  Object.assign(store.s, { merges: {} });
  store.s.items['radarr:1'] = movie();
  const radarr = { get: async () => ({ movieFile: { id: 7, path: '/m/Film.mkv', quality: {}, mediaInfo: { audioLanguages: 'rus/eng' } } }) };
  const m = new Merger({ store, qbit: { enabled: true }, radarr });
  const j = { itemKey: 'radarr:1', app: 'radarr', arrId: 1, need: 'ru' };
  assert.deepStrictEqual(await m.targets(j), [], 'běžné doplnění jazyka: soubor ho má, není co dělat');
  assert.deepStrictEqual((await m.targets({ ...j, alt: true })).map((t) => t.fileId), [7]);
});

test('sloučení alternativní stopy: přidá se druhá stopa v jazyce, stávající zůstanou a výchozí se nemění', async () => {
  conf();
  const A = require('../src/audio');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updaterr-alt-'));
  const real = { ...A };
  const mkv = [];
  const refs = [];
  try {
    const target = path.join(dir, 'Film.mkv');
    const donor = path.join(dir, 'Film.Rus.Dub.mkv');
    const tr = (i, lang, def = false, title = '') => ({ index: i + 1, audioIndex: i, lang, from: 'tag', codec: 'eac3', channels: 6, default: def, sampleRate: 48000, title });
    const probe = (file, audio) => ({ file, duration: 6000, startTime: 0, video: { fps: 23.976 }, audio });
    let outAudio = [tr(0, 'ru', true), tr(1, 'en'), tr(2, 'ru')];
    A.probe = async (f) => (f === target ? probe(f, [tr(0, 'ru', true), tr(1, 'en')])
      : f === donor ? probe(f, [tr(0, 'ru', true, '  Дубляж   | Мосфильм ')])
        : probe(f, outAudio));
    A.measureFps = async (p) => p.video?.fps || 0;
    A.checkSync = async (ref, d) => { refs.push(ref.stream); return { ok: true, offsetMs: d.file === donor ? 120 : 3, matched: '8/8', anchors: [{ at: 500, offsetMs: 120, z: 12 }] }; };
    A.pitchCheck = async () => ({ raised: false, same: 0.4, shifted: 0 });
    A.run = async (cmd, args) => {
      if (args[0] === '-J') {
        const langs = args[1] === donor ? ['rus'] : args[1] === target ? ['rus', 'eng'] : ['rus', 'eng', 'rus'];
        return JSON.stringify({ tracks: [{ id: 0, type: 'video' }, ...langs.map((l, i) => ({ id: i + 1, type: 'audio', codec: 'E-AC-3', properties: { language: l, audio_channels: 6 } }))] });
      }
      mkv.push(args);
      fs.writeFileSync(args[1], 'out');
      return '';
    };
    const store = mkStore({ mergePrimaryDefault: true, mergeCredit: false });
    Object.assign(store.s, { merges: {} });
    store.s.items['radarr:1'] = {};
    const m = new Merger({ store, qbit: { enabled: true }, radarr: { languageObjs: async (codes) => codes.map((c) => ({ id: 0, name: c })) } });
    const j = { id: 'x', itemKey: 'radarr:1', app: 'radarr', need: 'ru', alt: true, dir: path.join(dir, 'job'), candidate: { extraLang: true, altAudio: true } };
    const res = await m.mergeOne(j, { path: target, fileId: 1 }, donor).then((r) => r, (e) => e);
    assert.ok(!(res instanceof Error), res.message);
    assert.notStrictEqual(res.skipped, true, 'jazyk v souboru je, a přesto se slučuje');
    const args = mkv[0];
    const flat = args.join(' ');
    assert.match(flat, /--language \d+:rus/, 'nová stopa má značku ruštiny');
    assert.match(flat, /--sync \d+:120/);
    assert.ok(args.includes(target), 'stávající soubor jde do výsledku celý');
    assert.ok(!flat.split(target)[0].includes('--audio-tracks'), 'ze stávajícího souboru se žádná stopa nevynechává');
    assert.doesNotMatch(flat, /--default-track-flag \d+:1/, 'alternativní stopa se nestává výchozí, i když je to primární jazyk');
    assert.doesNotMatch(flat.split(target)[0], /--default-track-flag/, 'stávajícím stopám se výchozí příznak nebere');
    assert.strictEqual(args[args.indexOf('--track-name') + 1], '1:Дубляж | Мосфильм', 'název stopy z donoru – podle něj se stopy rozeznají');
    assert.deepStrictEqual(res.added?.lang, 'ru');
    assert.strictEqual(refs[0], 2, 'zarovnává se podle originálu (EN), ne podle stávajícího překladu');

    // Výsledek, ve kterém druhá stopa v jazyce nepřibyla, neprojde
    outAudio = [tr(0, 'ru', true), tr(1, 'en')];
    const bad = await m.mergeOne(j, { path: target, fileId: 1 }, donor).then((r) => r, (e) => e);
    assert.ok(bad instanceof Error, 'chybějící nová stopa je chyba');
  } finally {
    Object.assign(A, real);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
