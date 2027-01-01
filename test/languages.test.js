const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/lang');
const LANGS = require('../src/languages');
const { reconcile } = require('../src/speech');
const { migrate } = require('../src/store');

const tier = (title, origLang = 'en') => L.tierOf(L.evaluateRelease(title, { origLang }), origLang);

test('tabulka jazyků – značky stop a názvy z Radarru', () => {
  assert.strictEqual(LANGS.fromTag('cze'), 'cs');
  assert.strictEqual(LANGS.fromTag('ger'), 'de');
  assert.strictEqual(LANGS.fromTag('pt-BR'), 'pt');
  assert.strictEqual(LANGS.fromTag('und'), null);
  assert.strictEqual(LANGS.fromTag('xyz'), 'other');
  assert.strictEqual(LANGS.fromArrName('Portuguese (Brazil)'), 'pt');
  assert.strictEqual(LANGS.tagOf('de'), 'ger');
  assert.strictEqual(LANGS.flagOf('cs'), '🇨🇿');
});

test('němčina + angličtina', () => {
  L.configure({ primary: 'de', secondary: 'en' });
  try {
    assert.strictEqual(tier('Dune.2021.German.DL.1080p.BluRay.x264-GROUP'), 3, 'DL = dabing + originál');
    assert.strictEqual(tier('Dune.2021.German.1080p.WEB-DL'), 2);
    assert.strictEqual(tier('Dune.2021.1080p.WEB-DL.DDP5.1'), 1, 'WEB-DL není "DL"');
    assert.strictEqual(tier('Das.Boot.1981.1080p.BluRay', 'de'), 3, 'německý originál');
    assert.strictEqual(L.tierLabel(3), 'DE + EN');
    assert.deepStrictEqual(L.audioFromMediaInfo('ger/eng'), { pri: true, sec: true, langs: ['de', 'en'], known: true, raw: 'ger/eng' });
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('dvojice krátkých kódů (DE/EN, ES-EN) – jen v seznamu jazyků, ne jako běžné slovo', () => {
  const cases = [
    ['de', 'Dune (2021)(DE/EN)[1080p]', 3],
    ['de', 'Dune.2021.DUAL.DE-EN.1080p.WEB', 3],
    ['de', 'De-Lovely.2004.1080p.BluRay', 1],
    ['de', 'Dune.2021.1080p.WEB-DL.DTS-HD', 1],
    ['es', 'Dune (2021)(ES/EN)[1080p]', 3],
    ['es', 'La.Casa.de.Papel.S01.1080p.WEB', 1],
    ['it', 'Dune (2021)(IT+EN)[1080p]', 3],
    ['it', 'It.2017.1080p.BluRay', 1],
    ['fr', 'Dune.2021.FR-EN.1080p', 3],
    ['pl', 'Dune (2021)(PL/EN)[1080p]', 3],
  ];
  try {
    for (const [lang, title, exp] of cases) {
      L.configure({ primary: lang, secondary: 'en' });
      assert.strictEqual(tier(title), exp, `${lang}: ${title}`);
    }
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('francouzština – VOSTFR jsou titulky', () => {
  L.configure({ primary: 'fr', secondary: 'en' });
  try {
    assert.strictEqual(tier('Dune.2021.MULTi.TRUEFRENCH.1080p.BluRay'), 3);
    assert.strictEqual(tier('Dune.2021.VOSTFR.1080p.WEB'), 1, 'VOSTFR = originál s francouzskými titulky');
    assert.strictEqual(tier('Dune.2021.VFF.1080p.WEB'), 2);
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('polština – lektor je zvuk, napisy titulky', () => {
  L.configure({ primary: 'pl', secondary: 'en' });
  try {
    assert.strictEqual(tier('Diuna.2021.PL.Lektor.1080p.WEB-DL'), 2);
    assert.strictEqual(tier('Diuna.2021.PL.Napisy.1080p.WEB-DL'), 1, 'titulky → originální zvuk');
    assert.strictEqual(tier('Diuna 2021 PLDUB ENG 1080p'), 3);
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('reconcile – blízké jazyky se Whisperu pletou', () => {
  const sure = (lang) => ({ lang, confidence: 0.9, agree: 3, samples: 3 });
  assert.deepStrictEqual(reconcile('hr', sure('sr')), { lang: 'hr', corrected: false });
  assert.deepStrictEqual(reconcile('sr', sure('hr'), 'hr'), { lang: 'hr', corrected: true });
  assert.deepStrictEqual(reconcile('en', sure('de')), { lang: 'de', corrected: true });
});

test('migrace stavu z verze jen pro CZ + EN', () => {
  const st = {
    settings: { czIndexers: 'sktorrent', mergeCzDefault: false },
    items: { 'radarr:1': { origLang: 'cz', langCheck: { files: [{ tracks: [{ tag: 'en', used: 'cz' }] }] } } },
    proposals: { p: { candidates: [{ cz: true, en: false, kind: 'merge', mergeLang: 'cz' }] } },
    merges: { m: { need: 'cz', candidate: { cz: true, en: true } } },
    wantLangs: { 'radarr:1': ['cz'], 'sonarr:2': ['en'] },
  };
  migrate(st);
  assert.deepStrictEqual(st.settings, { language: 'cs', secondLanguage: 'en', localIndexers: 'sktorrent', mergePrimaryDefault: false });
  assert.strictEqual(st.items['radarr:1'].origLang, 'cs');
  assert.deepStrictEqual(st.items['radarr:1'].langCheck.files[0].tracks[0], { tag: 'en', used: 'cs' });
  assert.deepStrictEqual(st.proposals.p.candidates[0], { pri: true, sec: false, kind: 'merge', mergeLang: 'cs' });
  assert.deepStrictEqual(st.merges.m, { need: 'cs', candidate: { pri: true, sec: true } });
  assert.deepStrictEqual(st.wantLangs, { 'radarr:1': ['pri'], 'sonarr:2': ['sec'] });
  // nový stav (bez starých klíčů) se nemění
  const fresh = { settings: { language: 'de' } };
  migrate(fresh);
  assert.deepStrictEqual(fresh, { settings: { language: 'de' } });
});

test('a bare language code in brackets counts as audio: (DE), [ES], (IT)', () => {
  try {
    L.configure({ primary: 'de', secondary: 'en' });
    assert.strictEqual(L.tierOf(L.evaluateRelease('Dune (2024)(DE)(EN titulky)')), 2);
    assert.strictEqual(L.tierOf(L.evaluateRelease('Dune [DE] 1080p')), 2);
    L.configure({ primary: 'it', secondary: 'en' });
    assert.strictEqual(L.tierOf(L.evaluateRelease('Dune (IT) 1080p')), 2);
    assert.strictEqual(L.tierOf(L.evaluateRelease('It (2017) (EN) 1080p')), 1);
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('Turkish release names: TR beside another language, DUAL TR and the groups that dub', () => {
  const dub = (title, origLang = 'en') => {
    L.configure({ primary: 'tr', secondary: 'en' });
    try { const r = L.evaluateRelease(title, { origLang }); return [r.pri, r.sec, r.confidence]; } finally { L.configure({ primary: 'cs', secondary: 'en' }); }
  };
  assert.deepStrictEqual(dub('Film 2013 1080p DUAL TR WEB-DL x264 AAC - HdT'), [true, true, 'likely']);
  assert.deepStrictEqual(dub('Film.2020.1080p.BluRay.[TR-EN].x264'), [true, true, 'sure']);
  assert.deepStrictEqual(dub('Show.S01.1080p.AMZN.WEB-DL.DUAL.DDP5.1.H.264-TURG'), [true, true, 'likely']);
  assert.deepStrictEqual(dub('Show (2026) S01E07 1080p WEBDL H264 DUAL AAC2.0 TSRG'), [true, true, 'likely']);
  assert.deepStrictEqual(dub('Show.S01.1080p.WEB-DL.DUAL.x264-TURG', 'ko'), [true, false, 'likely'], 'the original is not English');
  // Not a dub
  assert.strictEqual(dub('Film.2020.1080p.WEB-DL.x264-TURG')[0], false, 'the group alone says nothing');
  assert.strictEqual(dub('Film.2020.1080p.DUAL.x264.TR.Altyazili-TURG')[0], false, 'Turkish subtitles only');
  assert.strictEqual(dub('Film.2020.1080p.GER.DUAL.x264-TURG')[0], false, 'another language is named');
  assert.strictEqual(dub('Turg.Dual.2020.1080p.x264-GRP')[0], false, 'words of the title');
  assert.strictEqual(dub('Dual.2022.1080p.WEB-DL.x264-TURG')[0], false, 'a film called Dual');
  assert.strictEqual(dub('Film.2020.1080p.DUAL.x264-GRP')[0], false);
  assert.deepStrictEqual(dub('El.Tren.2020.1080p.WEB-DL.x264-GRP', 'es').slice(0, 2), [false, false], '"tren" is a word of the title');
  assert.deepStrictEqual(dub('Film.2020.1080p.TREN.x264-GRP').slice(0, 2), [true, true], 'behind the title it is TR + EN');
  L.configure({ primary: 'cs', secondary: 'en', extra: 'tr' });
  assert.strictEqual(L.releaseHasLang('Show.S01.1080p.WEB-DL.DUAL.x264-TURG', 'tr'), 'likely');
  L.configure({ primary: 'cs', secondary: 'en' });
});

test('the original counts as the second language: such a file lacks only the dub', () => {
  const { neededLang } = require('../src/merge');
  const tier = (langs, orig, on = true) => {
    L.configure({ primary: 'tr', secondary: 'en', originalCounts: on });
    return L.fileTier({ pri: langs.includes('tr'), sec: langs.includes('en'), langs }, orig);
  };
  try {
    assert.strictEqual(tier(['ko'], 'ko', false), 0, 'off: as before');
    assert.strictEqual(tier(['ko'], 'ko'), 1);
    assert.strictEqual(neededLang({ origLang: 'ko', current: { tier: 1 } }), 'tr');
    assert.strictEqual(tier(['ko', 'tr'], 'ko'), 3, 'complete, English is not missed');
    assert.strictEqual(tier(['ja'], 'ko'), 0, 'some other language is not the original');
    assert.strictEqual(tier(['other'], 'other'), 0, 'unknown is not known to be the original');
    assert.strictEqual(tier(['en'], 'en'), 1);
    assert.strictEqual(tier(['tr'], 'tr'), 3);
    // Release names say less than files, there nothing changes
    assert.strictEqual(L.tierOf({ pri: true, sec: false }, 'ko'), 2);
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

test('titulky, „Part 2“ a slova z názvu nejsou dabing', () => {
  const ev = (title, cfg = { primary: 'cs', secondary: 'en' }, origLang = 'en') => {
    L.configure(cfg);
    try { const r = L.evaluateRelease(title, { origLang }); return [r.pri, r.langs.join()]; } finally { L.configure({ primary: 'cs', secondary: 'en' }); }
  };
  for (const t of ['Film.2020.1080p.CZ.SoftSubs', 'Film.2020.1080p.CZ.SubForced', 'Film.2020.1080p.CZ.fullsub', 'Film.2020.1080p.ESubs.CZ',
    'Film.2020.1080p.SubPack.CZ', 'Film.2020.1080p.MULTiSUB.CZ', 'Film.2020.1080p.BluRay.x264.MultiSub.CZ.SK']) assert.strictEqual(ev(t)[0], false, t);
  assert.deepStrictEqual(ev('Film.2020.1080p.CZ.EN.Multisubs'), [true, 'cs,en'], 'zvuk CZ a EN, titulků víc');
  assert.deepStrictEqual(ev('Film.2020.1080p.CZ.dabing.ESubs'), [true, 'cs']);
  assert.deepStrictEqual(ev('Show.S04.Pt.2.1080p.WEB', { primary: 'pt', secondary: 'en' }), [false, '']);
  assert.deepStrictEqual(ev('Show.S04.1080p.PT.EN.WEB', { primary: 'pt', secondary: 'en' }), [true, 'pt,en']);
  assert.deepStrictEqual(ev('Filme.2020.PT.5.1.1080p.x264', { primary: 'pt', secondary: 'en' }), [true, 'pt'], 'počet kanálů není Part 5');
  assert.deepStrictEqual(ev('Filme.2020.1080p.DUAL.PT.2.0.x264', { primary: 'pt', secondary: 'en' })[0], true);
  assert.deepStrictEqual(ev('Hunger.2008.1080p.BluRay.x264', { primary: 'de', secondary: 'en' }), [false, '']);
  assert.deepStrictEqual(ev('Film.2008.1080p.CZESLO.x264'), [true, 'cs,sk'], 'za názvem se slepené kódy dělí dál');
});

test('originál jako druhý jazyk: release, který originál výslovně uvádí, je stejně úplný jako soubor', () => {
  L.configure({ primary: 'tr', secondary: 'en', originalCounts: true });
  try {
    const tier = (title) => L.fileTier(L.evaluateRelease(title, { origLang: 'ko' }), 'ko');
    assert.strictEqual(tier('Film.2020.2160p.TR.KOR.x265'), 3);
    assert.strictEqual(tier('Film.2020.2160p.TR.x265'), 2, 'co název neuvádí, to se nepočítá');
  } finally {
    L.configure({ primary: 'cs', secondary: 'en' });
  }
});

const heard = (title, opts = {}) => { const r = L.evaluateRelease(title, { origLang: 'en', ...opts }); return [r.pri, r.sec, r.confidence]; };

test('Czech subtitle word forms are subtitles, "český dabing" is a dub', () => {
  for (const t of ['Film (2020) 1080p EN + CZ titule', 'Film (2020)(EN)[1080p] bez CZ titulků', 'Film (2020) 1080p EN, CZ titulkama',
    'Film 2020 1080p EN zvuk CZ podtitulky', 'Film 2020 1080p CZ vlozene titulky', 'Film 2020 1080p CZ titulek', 'Film 2020 1080p CZ titulku',
    'Film 2020 1080p CZ subt']) assert.deepStrictEqual(heard(t).slice(0, 2), [false, true], t);
  assert.deepStrictEqual(heard('Film 2020 1080p český dabing'), [true, false, 'sure']);
  // audio words stay audio
  assert.deepStrictEqual(heard('Film 2020 1080p CZ dabing, EN titulky'), [true, false, 'sure']);
  assert.deepStrictEqual(heard('Film 2020 1080p CZ DTS, EN subtitles'), [true, false, 'sure']);
  assert.deepStrictEqual(heard('Film 2020 1080p CZ Subtle Edition'), [true, false, 'sure'], '"subtle" is no subtitle word');
});

test('a title that ends in a language word is not a release in that language', () => {
  for (const t of ['Johnny English (2003)(CZ)[1080p]', 'Johnny.English.2003.1080p.BluRay.x264.CZ-GRP', 'The.English.S01.1080p.AMZN.WEB-DL.CZ.H.264-GRP',
    'Broken English (2007)(CZ)[1080p]']) assert.deepStrictEqual(heard(t), [true, false, 'sure'], t);
  for (const t of ['The.Chi.S01.1080p.AMZN.WEB-DL.DDP5.1.H.264-GRP', 'Greek.S01.1080p.WEB-DL.AAC2.0.H.264-GRP', 'Get.Him.to.the.Greek.2010.1080p.BluRay.x264-GRP',
    'The.Good.German.2006.1080p.BluRay.x264-GRP', 'Dutch.1991.1080p.BluRay.x264-GRP', 'Dutch (1991)[1080p]']) assert.deepStrictEqual(heard(t), [false, true, 'likely'], t);
  // still a language: a code in capitals, a word alone in brackets
  for (const t of ['Avatar CZ 2009 1080p', '[CZ] Avatar (2009) 1080p', 'CZ - Avatar (2009) 1080p', 'Avatar (Czech)(2009)[1080p]', 'Avatar (cz)(2009)[1080p]',
    'Avatar CZ/EN 2009 1080p']) assert.strictEqual(heard(t)[0], true, t);
});

test('"Multi Subs" is no audio flag; a local tracker is guessed only when the name leaves the languages open', () => {
  for (const t of ['Film.2020.1080p.BluRay.CZ.Multi.Subs.x264-GRP', 'Film.2020.1080p.BluRay.x264.CZ.Multi-Subs-GRP',
    'Film (2020) 1080p CZ dabing, multi titulky']) assert.deepStrictEqual(heard(t), [true, false, 'sure'], t);
  const local = { localIndexer: true };
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.x264.Multi.Subs-GRP', local), [false, true, 'likely']);
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.x264.Dual.Subs-GRP', local), [false, true, 'likely']);
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.DUAL.HIN.ENG.x264-GRP', local), [false, true, 'sure'], 'both languages of DUAL are named');
  assert.deepStrictEqual(heard('Film 2020 1080p MULTI (EN/DE/FR)', local), [false, true, 'sure']);
  // nothing or one language named: the guess stays
  assert.deepStrictEqual(heard('Film.2020.MULTi.1080p.BluRay.x264-GRP', local), [true, true, 'guess']);
  assert.deepStrictEqual(heard('Film.2020.1080p.MULTI.EN.x264-GRP', local), [true, true, 'guess']);
  assert.deepStrictEqual(heard('Film.2020.1080p.WEB-DL.DUAL.Audio.x264-GRP', local), [true, true, 'guess']);
});

test('the title of an episode behind S01E04 is not a list of languages', () => {
  const langs = (title, origLang = 'en') => L.evaluateRelease(title, { origLang }).langs.join();
  assert.strictEqual(langs('Show.S01E04.The.Czech.Connection.1080p.WEB.H264-GRP'), '');
  assert.strictEqual(langs('Show.S02E05.Empty.Spaces.1080p.WEB.H264-GRP'), '');
  assert.strictEqual(langs('Show.S01E04.Perdidos.En.El.Tiempo.1080p.WEB.H264-GRP', 'es'), '');
  assert.strictEqual(langs('Show.S01E04.CZ.EN.1080p.WEB.H264-GRP'), 'cs,en');
  assert.strictEqual(langs('Show.S01E04.CZECH.1080p.WEB.H264-GRP'), 'cs');
  assert.strictEqual(langs('Show.S01E04.1080p.WEB.CZ-GRP'), 'cs');
  assert.strictEqual(langs('Show.S01E04.Nazev.Dilu.CZ.dabing.1080p.WEB'), 'cs', 'a dub word says it');
  assert.strictEqual(langs('Mr.Robot S01E01 (2015)(CZ/EN)[1080p]'), 'cs,en');
  assert.strictEqual(langs('Show.S01E04.CZ.EN.x264-GRP'), 'cs,en', 'nothing ends the title of the episode: as before');
});

test('letter case in the title and in the title of an episode: capitals are a tag, other words belong to the title', () => {
  const langs = (title, origLang = 'en') => L.evaluateRelease(title, { origLang }).langs.join();
  // tags in capitals count, whatever follows them; glued codes in capitals are split
  assert.strictEqual(langs('Show.S01E04.CZ.AMZN.WEB-DL.1080p.H.264-GRP'), 'cs');
  assert.strictEqual(langs('Show.S01E04.CZSK.1080p.WEB.H264-GRP'), 'cs,sk');
  assert.strictEqual(langs('Film CZSK 2020 1080p'), 'cs,sk');
  assert.strictEqual(langs('Film.CZECH.1080p.WEB.x264-GRP'), 'cs');
  assert.strictEqual(langs('Show.S01E04.CZECH.1080p.WEB.H264-GRP'), 'cs');
  assert.strictEqual(langs('Show.S01E04.iTALiAN.AMZN.WEB-DL.1080p'), 'it', 'the lower-case "i" of scene names is still capitals');
  // words of a title are not
  assert.strictEqual(langs('Johnny English (2003)(CZ)[1080p]'), 'cs');
  assert.strictEqual(langs('The.English.S01.1080p.AMZN.WEB-DL.CZ.H.264-GRP'), 'cs');
  for (const t of ['The.Good.German.2006.1080p.BluRay.x264-GRP', 'The.Chi.S01.1080p.AMZN.WEB-DL.DDP5.1.H.264-GRP', 'Show.S02E05.Empty.Spaces.1080p.WEB.H264-GRP',
    'Show.S01E04.The.Czech.Connection.1080p.WEB.H264-GRP', 'Film.Czsk.2020.1080p', 'Show.S01E04.Czech.Amzn.Web-Dl.1080p']) assert.strictEqual(langs(t), '', t);
  assert.strictEqual(langs('Show.S01E04.Perdidos.En.El.Tiempo.1080p.WEB.H264-GRP', 'es'), '');
  // a capital word in the middle of a title is still the title
  assert.strictEqual(langs('En.man.som.heter.Ove.2015.1080p.BluRay.x264', 'other'), '');
  assert.strictEqual(langs('The.ENGLISH.Patient.1996.1080p.BluRay'), '');
  // unchanged
  assert.strictEqual(langs('Avatar CZ 2009 1080p'), 'cs');
  assert.strictEqual(langs('[CZ] Avatar (2009)'), 'cs');
  assert.strictEqual(langs('Film.2020.1080p.BluRay.CZ.EN-GRP'), 'cs,en');
  assert.strictEqual(langs('Show.S01E04.1080p.WEB.CZ-GRP'), 'cs');
  assert.strictEqual(langs('film 2020 czsk 1080p'), 'cs,sk', 'behind the title nothing changes');
});

test('a name with no capital letter says nothing by its letter case: codes in it count as they always did', () => {
  const langs = (title) => L.evaluateRelease(title, { origLang: 'en' }).langs.join();
  assert.strictEqual(langs('film.cz.2020.1080p'), 'cs');
  assert.strictEqual(langs('film czsk 2020 1080p'), 'cs,sk');
  assert.strictEqual(langs('show s01e04 cz amzn web-dl 1080p'), 'cs');
  assert.strictEqual(langs('show.s01e04.czsk.1080p.web'), 'cs,sk');
  assert.strictEqual(langs('en.man.som.heter.ove.2015.1080p.bluray.x264'), '', 'a code in the middle of the title never counted');
  // one capital anywhere and the case rule holds
  assert.strictEqual(langs('Film.cz.2020.1080p'), '');
  assert.strictEqual(langs('Show.S01E04.Cz.Amzn.Web-Dl.1080p'), '');
  assert.strictEqual(langs('Johnny English (2003)(CZ)[1080p]'), 'cs');
});

test('a name of absurd length (an indexer can send anything) is cut, not parsed for seconds', () => {
  const long = `Film 2020 1080p CZ ${'cz '.repeat(50000)}`;
  const p = L.parseReleaseTitle(long);
  assert.ok(p.tokens.length < 1100, String(p.tokens.length));
  assert.ok(p.audio.has('cs'));
  assert.deepStrictEqual(require('../src/seasons').parseSeasons(`Show S01-S02 ${'.'.repeat(100000)} S09`), [1, 2]);
});

test('"CZ EN titulky CZ EN": the list before the subtitles is the audio', () => {
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.x264.AC3.CZ.EN.titulky.CZ.EN'), [true, true, 'sure']);
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.CZ.EN.Subs.CZ.EN'), [true, true, 'sure']);
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.CZ.EN.Subs.CZ'), [true, true, 'sure']);
  // one list only, or other languages behind the word: subtitles as before
  assert.strictEqual(heard('Duna.2021.1080p.BluRay.titulky.CZ.EN')[0], false);
  assert.strictEqual(heard('Film 2020 1080p CZ titulky EN 5.1')[0], false);
  assert.strictEqual(heard('Film 2020 1080p CZ titulky CZ forced')[0], false);
  // "titulky CZ dabing EN": the dub word belongs to the language behind it
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.titulky.CZ.dabing.EN-GRP'), [false, true, 'sure']);
  assert.deepStrictEqual(heard('Film.2020.1080p.BluRay.x264.Sub.CZ.EN.Audio.EN-GRP'), [false, true, 'sure']);
  assert.deepStrictEqual(heard('Film 2020 1080p titulky CZ, dabing CZ'), [true, false, 'sure']);
  assert.deepStrictEqual(heard('Film.2020.1080p.CZ.dabing.EN.titulky'), [true, false, 'sure']);
});
