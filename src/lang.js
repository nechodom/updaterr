// Detekce jazyků (audio stopy) – z MediaInfo souboru i z názvu releasu – a výpočet "úrovně".
//
// Pracuje se dvěma jazyky z nastavení: hledaný (primární) jazyk dabingu, třeba čeština, a druhý jazyk,
// obvykle originál (angličtina). Jazyky jsou kódy ISO 639-1 ('cs', 'en', 'de'…), viz languages.js.
// Úrovně (tier):
//   3 = primární + druhý (cíl)   2 = jen primární   1 = jen druhý   0 = nic z toho / neznámé
// U děl, jejichž originál je v primárním jazyce, je cílem samotný primární jazyk (počítá se jako 3).
// Hledané jazyky položky (want) jsou "sloty" 'pri' / 'sec', ať platí i po změně jazyků v nastavení.
const LANGS = require('./languages');
const { t } = require('./i18n');

let PRI = 'cs';
let SEC = 'en';
// Další dabingové jazyky: doplňují se jen přidáním zvukové stopy. O výměně celého souboru a o úrovni (tier)
// dál rozhodují jen primární a druhý jazyk.
let EXTRA = [];
// The original counts as the second language: a Korean film with Korean audio lacks only the dub, not English
let ORIGINAL_COUNTS = false;

// Jazyky z nastavení (volá server po načtení a po uložení nastavení). Prázdný primární = ještě nenastaveno.
function configure({ primary, secondary, extra, originalCounts = false } = {}) {
  ORIGINAL_COUNTS = Boolean(originalCounts);
  PRI = LANGS.get(primary) ? primary : null;
  SEC = LANGS.get(secondary) && secondary !== PRI ? secondary : PRI === 'en' ? null : 'en';
  EXTRA = parseLangList(extra).known.filter((c) => c !== PRI && c !== SEC);
}
const primary = () => PRI;
const secondary = () => SEC;
const extra = () => EXTRA;

// "es, de;it" → { known: ['es', 'de', 'it'], unknown: [] } – kódy ISO 639-1 ze seznamu v nastavení (bez opakování)
function parseLangList(v) {
  const codes = [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  return { known: codes.filter((c) => LANGS.get(c)), unknown: codes.filter((c) => !LANGS.get(c)) };
}

// Zkratka jazyka pro UI ("CZ", "EN", "DE")
const label = (code) => LANGS.get(code)?.label || String(code || '?').toUpperCase();
const slotCode = (slot) => (slot === 'pri' ? PRI : slot === 'sec' ? SEC : slot);

const SUB_WORDS = new Set(['sub', 'subs', 'subbed', 'subtitle', 'subtitles', 'titles', 'hardsub', 'hc', 'st', 'forced', 'srt',
  'softsub', 'softsubs', 'subforced', 'fullsub', 'fullsubs', 'subpack',
  ...LANGS.LANGUAGES.flatMap((l) => l.sub)]);
// I skloňované a hovorové tvary: "CZ titule", "bez CZ titulků", "CZ podtitulky", "CZ subt"
const isSub = (w) => SUB_WORDS.has(w) || /^(?:(?:pod)?titul|subtit|subt$)/.test(w || '');
// Tyhle znamenají titulky jen před jazykem ("MultiSub CZ SK"); "CZ EN MultiSubs" je zvuk CZ a EN s více titulky
const SUB_BEFORE = new Set(['multisub', 'multisubs', 'msubs', 'esubs']);
const DUB_WORDS = new Set(['dub', 'dubbed', 'dubbing', 'audio',
  'dd', 'dd2', 'dd5', 'ddp', 'ddp5', 'ddp7', 'dts', 'ac3', 'aac', 'aac2', 'eac3', 'truehd', 'atmos', 'flac', 'mp3', 'opus',
  ...LANGS.LANGUAGES.flatMap((l) => l.dub)]);
// Slova, která samy znamenají titulky v daném jazyce ("VOSTFR" = originál s francouzskými titulky)
const SUB_TOKENS = new Map(LANGS.LANGUAGES.flatMap((l) => l.subTokens.map((w) => [w, l.code])));

// Release groups that dub into one language: "Film 2020 1080p DUAL-TURG" is Turkish plus the original
const GROUP_LANGS = new Map(LANGS.LANGUAGES.flatMap((l) => (l.groups || []).map((g) => [g, l.code])));

// Krátké kódy pro rozdělení "CZtitulky", "ENsub", "PLdub"
const SHORT = [...new Set(LANGS.LANGUAGES.flatMap((l) => l.tokens).filter((w) => /^[a-z]{2,3}$/.test(w)))];
const GLUED_RE = new RegExp(`\\b(${SHORT.join('|')})(dab\\w*|dub\\w*|tit\\w*|sub\\w*)\\b`, 'gi');

const tierLabels = () => ({
  3: PRI && SEC ? `${label(PRI)} + ${label(SEC)}` : label(PRI || SEC),
  2: label(PRI),
  1: label(SEC),
  0: t('tier.none', { p: label(PRI), s: label(SEC) }),
});
const tierLabel = (tier) => tierLabels()[tier] ?? '?';
// U děl s originálem v primárním jazyce je cílem samotný primární jazyk – "CZ + EN" by mátlo
const tierText = (tier, origLang) => (tier === 3 && origLang && origLang === PRI ? t('tier.origOnly', { p: label(PRI) }) : tierLabel(tier));

const langOf = (tok) => LANGS.fromToken(tok);
const normLangCode = (code) => LANGS.fromTag(code);

// "cze/eng", "Slovak/Czech", "eng/spa/fra" → { pri, sec, langs, known, raw }
function audioFromMediaInfo(audioLanguages) {
  const langs = String(audioLanguages || '').split(/[\/,;|]+/).map(normLangCode).filter(Boolean);
  return { pri: Boolean(PRI) && langs.includes(PRI), sec: Boolean(SEC) && langs.includes(SEC), langs, known: langs.length > 0, raw: audioLanguages || '' };
}

// "(DE/EN)", "ES-EN", "DE+EN": krátké kódy, které samy nebereme (de, es, it… jsou běžná slova), platí
// v seznamu jazyků spojeném / - +, když je v něm aspoň jeden jednoznačný jazyk. Nahradí se jednoznačným slovem.
const PAIR_RE = /(?<![\p{L}\p{N}])[a-z]{2,3}(?:[\/+-][a-z]{2,3})+(?![\p{L}\p{N}])/giu;
const strongToken = (code) => LANGS.get(code.toLowerCase())?.tokens.find((w) => langOf(w) === code.toLowerCase()) || null;
// Psané velkými písmeny ("CZ", "CZSK", "GERMAN")? Malé "i" scénových názvů ("iTALiAN") se počítá taky.
const isCaps = (w) => /\p{Lu}/u.test(w) && !/\p{Ll}/u.test(w.replace(/i/g, ''));
// The name keeps its letter case (tokenize tells tags in capitals from words of a title), so does the replacement
const sameCase = (src, out) => (isCaps(src) ? out.toUpperCase() : out);
function expandPairs(s) {
  const known = (p) => langOf(p.toLowerCase());
  return s.replace(PAIR_RE, (m) => {
    const parts = m.split(/[\/+-]/);
    if (!parts.some(known) || !parts.every((p) => known(p) || strongToken(p))) return m;
    return parts.map((p) => (known(p) ? p : sameCase(p, strongToken(p)))).join(' ');
  })
    // Samotný kód v závorkách – "(DE)", "[ES]", "(IT dabing)": v závorce je to označení jazyka, ne slovo
    .replace(/([([])\s*([a-z]{2,3})(?=\s*[)\]]|\s+\p{L})/giu, (m, br, code) => (!known(code) && strongToken(code) ? `${br}${sameCase(code, strongToken(code))}` : m));
}

// Hranice skupin: závorky, "+" a " - " oddělují části názvu – "(CZ/EN)(CZ titulky)" jsou dvě různé informace
const GROUP = '|';

function tokenize(title) {
  // (a name comes from an indexer: cut an absurdly long one, walking the language lists is quadratic)
  const cased = expandPairs(String(title || '').slice(0, 1000))
    // "CZtitulky", "CZdab", "ENsub" → rozdělit
    .replace(GLUED_RE, '$1 $2')
    .replace(/[()[\]{}+]|\s[-–]\s/g, ` ${GROUP} `)
    .split(/[^\p{L}\p{N}|]+/u)
    .filter(Boolean)
    .filter((tok, i, all) => tok !== GROUP || (i > 0 && all[i - 1] !== GROUP));
  const raw = cased.map((x) => x.toLowerCase());
  // "czsk", "czen", "plen" – dva slepené kódy, z nichž aspoň jeden je hledaný
  const tk = [];
  const caps = []; // token i was written in capitals
  // A name with no capital at all says nothing by its letter case: there every code counts as a tag, as it always did
  const noCase = !/\p{Lu}/u.test(cased.join(''));
  // In the title of a film and of an episode (behind S01E04) these are words, not two codes: "Tren" (train in
  // Spanish, Turkish, Romanian) is no TR + EN, "Hunger" no HUN + GER, "Spaces" no SPA + CES. There only a tag
  // written in capitals is split ("Film CZSK 2020"); in the title of a film never "tren" and six letters.
  const end = raw.findIndex((x) => TITLE_END.test(x));
  const epEnd = episodeEnd(raw, end);
  for (const [i, tok] of raw.entries()) {
    const half = tok.length / 2;
    const tag = noCase || isCaps(cased[i]);
    const word = i < end ? !tag || tok === 'tren' || tok.length === 6 : i < epEnd && !tag;
    if (!langOf(tok) && !word && (tok.length === 4 || tok.length === 6)) {
      const a = langOf(tok.slice(0, half));
      const b = langOf(tok.slice(half));
      if (a && b && [a, b].some((x) => x === PRI || x === SEC)) { tk.push(tok.slice(0, half), tok.slice(half)); caps.push(tag, tag); continue; }
    }
    tk.push(tok);
    caps.push(tag);
  }
  return { tk, caps };
}

// Konec názvu díla: rok, S01/S01E02, rozlišení. Jazykové zkratky před ním můžou být slova z názvu
// ("En.man.som.heter.Ove.2015" je švédský film, ne anglická verze).
const TITLE_END = /^((19|20)\d\d|s\d{1,2}(e\d{1,3})?|\d{3,4}p|season|serie|staffel|saison|temporada|stagione|sezon)$/;

// Za epizodou (S01E04) bývá název dílu – sahá po rok, rozlišení nebo zdroj
const EP_END = '(?:19|20)\\d\\d|\\d{3,4}p|web|webdl|webrip|bluray|bdrip|brrip|hdtv|pdtv|sdtv|dvdrip|hdrip|remux|uhd';
const EP_END_TOKEN = new RegExp(`^(?:${EP_END})$`);
// Kde název dílu končí; -1 = release není epizoda, nebo název dílu nic neukončuje (pak platí vše jako dřív)
function episodeEnd(tk, titleEnd) {
  if (titleEnd < 0 || !/^s\d{1,2}e\d{1,3}$/.test(tk[titleEnd])) return -1;
  return tk.findIndex((x, i) => i > titleEnd && EP_END_TOKEN.test(x));
}

// Najde ve výrazu jazykové zmínky a rozliší, jestli jde o dabing, nebo titulky.
function parseReleaseTitle(title) {
  const { tk, caps } = tokenize(title);
  const audio = new Set();
  const subs = new Set();
  let multi = false;
  let dual = false;
  let flagAt = -1; // where the last DUAL / MULTI stands
  const titleEnd = tk.findIndex((x) => TITLE_END.test(x));
  const epEnd = episodeEnd(tk, titleEnd);
  // The title holds more than languages ("[CZ] Avatar"); in "Dutch (1991)" the word is the title itself
  const hasTitle = tk.slice(0, Math.max(0, titleEnd)).some((x) => x !== GROUP && !langOf(x));

  for (let i = 0; i < tk.length; i++) {
    const tok = tk[i];
    // "Multi Subs", "Dual.Subs" = více titulků, ne více zvukových stop
    const subsOnly = isSub(tk[i + 1]);
    if ((tok === 'multi' && !subsOnly) || tok === 'multidub' || tok === 'multiaudio') { multi = true; flagAt = i; }
    if ((tok === 'dual' && !subsOnly) || tok === 'dualaudio' || tok === '2audio') { dual = true; flagAt = i; }
    if (SUB_TOKENS.has(tok)) { subs.add(SUB_TOKENS.get(tok)); continue; }
    const lang = langOf(tok);
    if (!lang) continue;
    // "Pt.2" hned za názvem = Part 2, ne portugalština. "PT 5.1" (počet kanálů) portugalština je.
    if (tok === 'pt' && i <= titleEnd + 1 && /^(\d{1,2}|i{1,3}|iv|v)$/.test(tk[i + 1] || '') && !/^\d$/.test(tk[i + 2] || '')) continue;

    // Dopředu: přes řetěz jazyků ("cz en titulky", "cz sk dabing") až k prvnímu ne-jazykovému slovu
    // (řetěz končí i na hranici skupiny)
    let j = i + 1;
    while (j < tk.length && langOf(tk[j])) j++;
    const after = tk[j];
    // "German.DL" = německý dabing + originál (DL = dual language)
    if (after === 'dl') dual = true;
    // Dozadu: "titulky cz en", "sub ita eng"
    let k = i - 1;
    while (k >= 0 && langOf(tk[k])) k--;
    const before = tk[k];

    // V názvu díla platí zkratka jen samostatně ("[CZ] Film 2020", "Film CZ 2020") nebo u slova titulky/dabing
    const explicit = isSub(after) || DUB_WORDS.has(after) || isSub(before);
    if (i < titleEnd && !explicit) {
      if (!(after === undefined || after === GROUP || j === titleEnd)) continue;
      // Words of a title are written in Title Case or lower case ("Johnny English (2003)", "The.Chi.S01"), a tag in
      // capitals ("Avatar CZ 2009", "Film.CZECH.1080p"). Another word counts only alone in brackets ("Avatar (Czech)").
      const alone = hasTitle && (before === undefined || before === GROUP) && (after === undefined || after === GROUP);
      if (!caps[i] && !alone) continue;
    }
    // V názvu dílu: značka velkými písmeny platí vždy ("S01E04.CZ.AMZN.WEB-DL"), jiné slovo jen na jeho konci
    // ("S01E04.Czech.1080p"), ne uvnitř ("S01E04.The.Czech.Connection.1080p")
    if (i > titleEnd && i < epEnd && !explicit && !caps[i] && tk.slice(j, epEnd).some((x) => x !== GROUP)) continue;

    let kind = 'audio';
    if (after && isSub(after)) {
      kind = 'sub';
      // "CZ EN titulky CZ EN": the same language is not listed as subtitles twice, so the first list is the audio
      let m = j + 1;
      while (m < tk.length && langOf(tk[m])) m++;
      const behind = tk.slice(j + 1, m).map(langOf);
      if (!isSub(tk[m]) && tk.slice(k + 1, j).some((x) => behind.includes(langOf(x)))) kind = 'audio';
    // "titulky CZ dabing EN": there the dub word speaks of the language behind it
    } else if (after && DUB_WORDS.has(after)) kind = isSub(before) && langOf(tk[j + 1]) ? 'sub' : 'audio';
    else if (before && (isSub(before) || SUB_BEFORE.has(before))) kind = 'sub';
    (kind === 'sub' ? subs : audio).add(lang);
  }
  // Only behind the title, and only when nothing says which languages DUAL / MULTI are
  const group = tk.slice(Math.max(0, titleEnd)).map((x) => GROUP_LANGS.get(x)).find(Boolean);
  // (DUAL / MULTI behind the title too: "Dual" is also the name of a film)
  const byGroup = Boolean(group && titleEnd >= 0 && flagAt > titleEnd && !audio.size && !subs.has(group));
  if (byGroup) audio.add(group);
  return { audio, subs, multi, dual, byGroup, tokens: tk.filter((x) => x !== GROUP) };
}

// Vyhodnotí jazyk kandidáta (releasu).
//   origLang – originální jazyk díla (kód ISO 639-1 | 'other')
//   arrLangs – jazyky, které vyparsoval Radarr/Sonarr (pole {name})
//   localIndexer – release pochází z místního trackeru (nastavení localIndexers)
function evaluateRelease(title, { origLang = 'en', arrLangs = [], localIndexer = false } = {}) {
  const p = parseReleaseTitle(title);
  let pri = Boolean(PRI) && p.audio.has(PRI);
  let sec = Boolean(SEC) && p.audio.has(SEC);
  let confidence = p.byGroup ? 'likely' : 'sure';
  const notes = [];
  const P = label(PRI);

  // Radarr/Sonarr parser jako doplněk (zná i pár dalších zápisů) – ale ne, pokud jde o titulky
  if (PRI && !pri && !p.subs.has(PRI) && (arrLangs || []).some((l) => LANGS.fromArrName(l?.name) === PRI)) {
    pri = true;
    confidence = 'likely';
  }

  const mentionedAudio = p.audio.size > 0;
  if ((p.multi || p.dual) && !(pri && sec)) {
    // DUAL/MULTI: obvykle originál + dabing
    if (pri && SEC && origLang === SEC) { sec = true; confidence = 'likely'; notes.push(t('lang.note.multiOriginal')); }
    // S titulky v primárním jazyce je ten jazyk jen v titulcích – MULTI z místního trackeru pak dabing nenaznačuje
    // (a name that lists two or more languages already says what DUAL / MULTI is)
    else if (PRI && !pri && localIndexer && !p.subs.has(PRI) && p.audio.size < 2) { pri = true; sec = sec || (Boolean(SEC) && origLang === SEC); confidence = 'guess'; notes.push(t('lang.note.multiLocal', { p: P })); }
    else if (!sec && SEC && origLang === SEC) { sec = true; confidence = confidence === 'sure' ? 'likely' : confidence; }
    // Dílo s originálem v primárním jazyce a DUAL/MULTI: originál je mezi stopami
    else if (PRI && !pri && origLang === PRI) { pri = true; confidence = 'likely'; notes.push(t('lang.note.multiOriginalPrimary', { p: P })); }
  }
  if (!mentionedAudio && !p.multi && !p.dual && !pri) {
    // Bez zmínky o jazyce = originální znění
    if (SEC && origLang === SEC) sec = true;
    if (PRI && origLang === PRI) pri = true;
    if (confidence === 'sure') confidence = 'likely';
    notes.push(t('lang.note.noLanguage'));
  }
  const subsPri = Boolean(PRI) && p.subs.has(PRI);
  if (subsPri) notes.push(t('lang.note.subtitles', { p: P }));

  return { pri, sec, langs: [...p.audio], confidence, notes, subsPri };
}

// Má release zvuk v jazyce `code`? 'sure' = jazyk je v názvu jako zvuk, 'likely' = uvádí ho jen Radarr/Sonarr,
// null = ne (nebo jen titulky). Pro další dabingové jazyky – tam se z „MULTI“ ani z originálu nic neodhaduje.
function releaseHasLang(title, code, arrLangs = []) {
  const p = parseReleaseTitle(title);
  if (p.audio.has(code)) return p.byGroup ? 'likely' : 'sure';
  if (p.subs.has(code)) return null;
  return (arrLangs || []).some((l) => LANGS.fromArrName(l?.name) === code) ? 'likely' : null;
}

function tierOf({ pri, sec }, origLang = 'en') {
  if (pri && (sec || (PRI && origLang === PRI) || !SEC)) return 3;
  if (pri) return 2;
  if (sec) return 1;
  return 0;
}

// Tier of a file or a release with audio in `langs`. The original counts only where it is named: what a release
// name leaves out is not known.
function fileTier({ pri, sec, langs = [] }, origLang = 'en') {
  const original = ORIGINAL_COUNTS && origLang !== 'other' && origLang !== PRI && langs.includes(origLang);
  return tierOf({ pri, sec: sec || original }, origLang);
}

// Hledané jazyky položky (nastavují se u seriálu nebo filmu). Výchozí jsou oba – pořadí P + S › P › S.
// Když vybereš jen jeden, cílem je mít ten jeden a ostatní jazyky se neřeší.
const WANT_LANGS = ['pri', 'sec'];
function normWant(want) {
  const w = WANT_LANGS.filter((l) => (want || []).includes(l));
  return w.length && w.length < WANT_LANGS.length ? w : null; // null = výchozí (oba)
}
const wantLabel = (want) => (want ? want.map((s) => label(slotCode(s))).join(' + ') : tierLabel(3));

// Sloty, které soubor dané úrovně má
function tierSlots(tier, origLang = 'en') {
  if (tier === 3) return PRI && origLang === PRI ? ['pri'] : ['pri', 'sec'];
  return tier === 2 ? ['pri'] : tier === 1 ? ['sec'] : [];
}

// Úroveň z pohledu hledaných jazyků: bez omezení = tier, jinak 3 (má vše hledané) nebo 0
function wantScore(tier, want, origLang = 'en') {
  if (!want) return tier;
  const has = tierSlots(tier, origLang);
  return want.every((l) => has.includes(l)) ? 3 : 0;
}

// Originální jazyk z Radarru/Sonarru ({ name: 'Czech' }) → 'cs'; neznámý → 'other'
function origLangOf(languageObj) {
  return LANGS.fromArrName(languageObj?.name) || 'other';
}

// --- Kvalita -----------------------------------------------------------------

const SOURCE_SCORE = {
  // Radarr
  cam: -10, telesync: -10, telecine: -10, workprint: -10, dvdscr: -5,
  dvd: 1, tv: 2, webrip: 3, webdl: 4, bluray: 5,
  // Sonarr
  television: 2, televisionraw: 2, web: 4, blurayraw: 6,
};

function qualityRank(q) {
  // q = { quality: { name, source, resolution, modifier } }
  const qq = q?.quality || q || {};
  const res = Number(qq.resolution) || 0;
  let src = SOURCE_SCORE[String(qq.source || '').toLowerCase()] ?? 0;
  const mod = String(qq.modifier || '').toLowerCase();
  if (mod === 'remux' || /remux/i.test(qq.name || '')) src = 6;
  if (mod === 'screener' || mod === 'regional') src = Math.min(src, 0);
  const resScore = res >= 2160 ? 4 : res >= 1080 ? 3 : res >= 720 ? 2 : res >= 480 ? 1 : 0;
  return resScore * 10 + src;
}

function resolutionOf(q) {
  return Number((q?.quality || q || {}).resolution) || 0;
}

// Záloha, když Radarr/Sonarr kvalitu nepozná ("Unknown") – české trackery píšou "[720pHD]", "(1080p)", "4K"
function resolutionFromTitle(title) {
  const m = String(title || '').match(/(?:^|[^a-z0-9])(2160|1080|720|576|480)[pi](?![a-z0-9])|(?:^|[^a-z0-9])(?:(4k|uhd)|(fullhd|fhd))(?![a-z0-9])/i)
    || String(title || '').match(/(2160|1080|720)p/i);
  if (!m) return 0;
  if (m[1]) return Number(m[1]);
  if (m[2]) return 2160;
  if (m[3]) return 1080;
  return 0;
}

// Jazyk stávajícího souboru je ověřený: ze značek stop (MediaInfo) nebo poslechem; 'nazev' = jen odhad z názvu
const audioVerified = (cur) => cur?.audioSource === 'mediainfo' || cur?.audioSource === 'poslech';

// Druh překladu, jak ho uvádí název releasu (hlavně ruské a ukrajinské trackery): dabing, vícehlasý,
// dvouhlasý, autorský nebo jednohlasý překlad. Jen to, co v názvu opravdu je – nic se neodhaduje.
const VOICE_TYPES = [
  ['dub', /(?<![\p{L}\p{N}])(dub|dubbed|dublyazh|дубляж|дублированн?ый|дубльований)(?![\p{L}\p{N}])/iu],
  ['mvo', /(?<![\p{L}\p{N}])(mvo|многоголос\p{L}*|багатоголос\p{L}*)(?![\p{L}\p{N}])/iu],
  ['dvo', /(?<![\p{L}\p{N}])(dvo|двухголос\p{L}*|двоголос\p{L}*)(?![\p{L}\p{N}])/iu],
  ['avo', /(?<![\p{L}\p{N}])(avo|авторск\p{L}*|авторськ\p{L}*)(?![\p{L}\p{N}])/iu],
  ['vo', /(?<![\p{L}\p{N}])(vo|svo|одноголос\p{L}*)(?![\p{L}\p{N}])/iu],
];
const voiceTypes = (title) => VOICE_TYPES.filter(([, re]) => re.test(String(title || ''))).map(([k]) => k);

// Verze (střih) filmu podle názvu: Extended, Director's Cut… Bez značky = běžná (kino) verze.
// Délku filmu z názvu nepoznáme – je to jen odhad, potvrdí ho až porovnání délky při slučování.
// Vedle anglických značek i místní zápisy (prodloužená/rozšířená/režisérská/nesestříhaná verze).
const EDITIONS = [
  // EE / EXT = Extended Edition (Tigole „EE“, 3Li „EXT“)
  ['extended', /\b(extended|prodlouzena|rozsirena|ee|ext)\b/],
  ['directors', /\b(directors?'?s?[ ._-]?cut|rezisersk[aey])\b/],
  ['unrated', /\b(unrated|uncut|nesestrihana)\b/],
  ['ultimate', /\bultimate[ ._-]?(edition|cut)\b/],
  ['final', /\bfinal[ ._-]?cut\b/],
];
function editionOf(title) {
  const s = String(title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const key = EDITIONS.find(([, re]) => re.test(s))?.[0] || 'theatrical';
  return { key, label: t(`edition.${key}`) };
}
// Upozornění, když release podle názvu není stejná verze filmu jako stávající soubor (jinak null)
function editionWarning(curTitle, relTitle) {
  const cur = editionOf(curTitle);
  const rel = editionOf(relTitle);
  if (cur.key === rel.key) return null;
  return t(rel.key === 'theatrical' ? 'edition.warningLikely' : 'edition.warning', { cur: cur.label, rel: rel.label });
}

// "SBS.WEB-DL" is the broadcaster, not side-by-side 3D
const JUNK_WORDS = /\b(cam|camrip|hdcam|ts|hdts|telesync|tc|telecine|hdtc|scr|screener|dvdscr|workprint|3d|sbs(?![\s._-]*web)|hsbs|half[\s.-]?sbs|half[\s.-]?ou)\b/i;
const TITLE_END_AT = /(?<![\p{L}\p{N}])(?:(?:19|20)\d\d|s\d{1,2}(e\d{1,3})?|\d{3,4}p)(?![\p{L}\p{N}])/iu;
const EP_END_AT = new RegExp(`(?<![\\p{L}\\p{N}])(?:${EP_END})(?![\\p{L}\\p{N}])`, 'iu');
// The part of a name behind the title of the film, and behind the title of an episode; the whole name when nothing ends the title
function behindTitle(title) {
  const s = String(title || '');
  const m = TITLE_END_AT.exec(s);
  if (!m) return s;
  const rest = s.slice(m.index + m[0].length);
  const ep = m[1] ? EP_END_AT.exec(rest) : null;
  return ep ? rest.slice(ep.index) : s.slice(m.index);
}
// Junk words count only behind the title: "Cam" (2018) and "Jackass 3D" are films. Called as JUNK_RE.test(title).
// These are no words of a title, so they count anywhere ("Film.HDCAM.1080p" has no year to end the title)
const JUNK_SURE = /\b(camrip|hdcam|hdts|telesync|telecine|hdtc|dvdscr|workprint|hsbs|half[\s.-]?sbs|half[\s.-]?ou)\b/i;
const JUNK_RE = { test: (title) => JUNK_SURE.test(String(title || '')) || JUNK_WORDS.test(behindTitle(title)) };

module.exports = {
  extra, parseLangList, releaseHasLang,
  configure, primary, secondary, label, slotCode, tierLabel, tierLabels, tierText,
  WANT_LANGS, normWant, wantLabel, wantScore, audioFromMediaInfo, parseReleaseTitle, evaluateRelease, tierOf, fileTier, origLangOf,
  qualityRank, resolutionOf, resolutionFromTitle, JUNK_RE, normLangCode, audioVerified, voiceTypes, editionOf, editionWarning,
};
