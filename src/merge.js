// Slučování zvukových stop: místo výměny celého souboru stáhne "donor" release s chybějícím jazykem,
// ověří podle skutečných zvukových stop, že ten jazyk obsahuje, změří synchronizaci proti stávajícímu
// souboru a stopu přidá (mkvmerge). Výsledek znovu ověří a naimportuje přes Radarr/Sonarr.
// Video i ostatní stopy zůstávají ze stávajícího souboru (např. 4K EN + CZ zvuk z 1080p releasu).
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lang');
const A = require('./audio');
const { newId, stagingFor } = require('./store');
const { refreshItem } = require('./library');
const Sidecars = require('./sidecars');
const I18N = require('./i18n');
const { Seeding } = require('./seeding');
const D = require('./donors');
const { UsenetDonors } = require('./usenet');

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|ts|m2ts|mov|wmv)$/i;
const LANGS = require('./languages');
// Název přidané stopy v jejím vlastním jazyce ("Čeština", "Deutsch")
const trackName = (code) => {
  let n = code;
  try { n = new Intl.DisplayNames([code], { type: 'language' }).of(code) || code; } catch { /* neznámý kód */ }
  return n.charAt(0).toLocaleUpperCase(code) + n.slice(1);
};
const FRESH_MS = 20 * 60e3;
const MAX_TRANSIENT = 20;                 // přechodných chyb po sobě (à 30 s), než se vzdá hlídání importu
const REMOVAL_GIVE_UP_MS = 7 * 86400e3;   // jak dlouho zkoušet smazat donor, který qBittorrent nesmazal

// Výpadek / restart Radarru, Sonarru nebo qBittorrentu – zkusit znovu při dalším ticku
function isTransient(e) {
  return e?.name === 'TimeoutError' || e?.name === 'AbortError' ||
    /fetch failed|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|EAI_AGAIN|ENOTFOUND|socket hang up|HTTP 5\d\d|HTTP 429/i.test(String(e?.message) + ' ' + String(e?.cause?.code || ''));
}

// Který jazyk chybí (kód ISO 639-1): jen druhý → doplnit primární, jen primární (u děl s jiným originálem) → doplnit druhý
function neededLang(item, want = null) {
  const t = item.current?.tier;
  const slot = t === 1 ? 'pri' : t === 2 && item.origLang !== L.primary() ? 'sec' : null;
  return slot && (!want || want.includes(slot)) ? L.slotCode(slot) : null;
}

// Všechny jazyky, které jde doplnit přidáním stopy: napřed ten, který chybí k cíli (neededLang), pak další
// dabingové jazyky z nastavení, které soubor nemá. Další jazyky jen u souborů s jazykem ověřeným ze stop.
function neededLangs(item, want = null) {
  const main = neededLang(item, want);
  const extra = L.audioVerified(item.current) ? (item.current?.extraMissing || []).filter((c) => L.extra().includes(c)) : [];
  return [...new Set([main, ...extra, ...altLangs(item)].filter(Boolean))];
}

// Alternativní stopy (item.altAudio, nastavuje se ručně v detailu položky): jazyk, který soubor už má, a přesto
// se k němu hledá další stopa – jiný překlad, dabing místo jednohlasého překladu. Jen u ověřených jazyků.
function altLangs(item) {
  const cur = item.current;
  return L.audioVerified(cur) ? (item.altAudio || []).filter((c) => (cur?.langs || []).includes(c)) : [];
}

// Záloha původního souboru před importem: hardlink (dokud je originál v knihovně, nezabírá místo navíc), jinak kopie.
// Úklid záloh podle retence: backups.js.
// Vrací 'hardlink' | 'kopie'; když nejde ani jedno, vyhodí chybu (a pak se nesmí importovat).
// Kopie je asynchronní: desítky GB by jinak na minuty zastavily celý server (web, /api/health, ostatní úlohy).
async function backupOriginal(file, backupDir) {
  fs.mkdirSync(backupDir, { recursive: true });
  let dest = path.join(backupDir, path.basename(file));
  try {
    const st = fs.statSync(file);
    const there = (d) => fs.statSync(d, { throwIfNoEntry: false });
    // Pod jménem souboru už je něco jiného (po importu je v knihovně sloučený soubor a originál jen tady, nebo kopie
    // přerušená pádem starší verze): nikdy nepřepisovat, tenhle soubor zálohovat vedle
    if (there(dest) && there(dest).ino !== st.ino && there(dest).size !== st.size) dest += `.${st.ino}`;
    if (there(dest)) return there(dest).ino === st.ino ? 'hardlink' : 'kopie';
    fs.linkSync(file, dest);
    return 'hardlink';
  } catch (e) {
    try {
      const size = fs.statSync(file).size;
      const free = fs.statfsSync(backupDir);
      if (free.bavail * free.bsize < size * 1.05) throw new Error(I18N.t('merge.backupNoSpace'));
      // (přes dočasné jméno: po přerušení nezůstane pod jménem zálohy nedokončená kopie)
      await fs.promises.copyFile(file, `${dest}.part`);
      fs.renameSync(`${dest}.part`, dest);
      return 'kopie';
    } catch (e2) {
      throw new Error(I18N.t('merge.backupFailed', { error: e.code || e.message, error2: e2.message }));
    }
  }
}

// Radarr/Sonarr běží pod stejným uživatelem jako Updaterr: když tu do složky knihovny nejde zapisovat,
// import by původní soubor nenahradil (UnauthorizedAccessException) a výsledek by zůstal ležet ve stagingu
function assertReplaceable(file) {
  const dir = path.dirname(file);
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    let owner = '';
    try { owner = I18N.t('merge.err.dirOwner', { uid: fs.statSync(dir).uid }); } catch { /* složka chybí */ }
    throw new Error(I18N.t('merge.err.notWritable', { dir, owner, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 }));
  }
}

// „25.000 → 23.976 fps“; když rychlost z fps nevychází (odvozená z nárůstu posunu), změna tempa v %
function speedText(speed, fps = {}) {
  if (fps.donor && fps.target && Math.abs(fps.donor / fps.target / speed - 1) < 0.003) return `${fps.donor.toFixed(3)} → ${fps.target.toFixed(3)} fps`;
  return I18N.t('merge.tempo', { sign: speed > 1 ? '−' : '+', pct: (Math.abs(1 / speed - 1) * 100).toFixed(1) });
}

// Poznámka k výsledku sloučení (UI, log): jak se zvuk donoru přepočítal
function retimeNote(speed, fps, pitch) {
  const p = Math.abs(speed - 1) <= 0.02 ? ''
    : I18N.t(pitch?.raised ? 'merge.pitch.restored' : pitch?.raised === false ? 'merge.pitch.same' : 'merge.pitch.unknown');
  return I18N.t('merge.retimed', { speed: speedText(speed, fps), pitch: p });
}

/**
 * Jazyky zvukových stop stávajícího souboru podle poslechu (item.langCheck) – pole po audio stopách, null = nevíme.
 * Ověřený soubor podle indexu streamu. Neověřená epizoda jen tehdy, když má stejné stopy (počet a značky) jako
 * všechny ověřené epizody a poslech u nich dopadl na každé pozici stejně.
 */
function speechLangs(langCheck, fileId, audio) {
  const files = langCheck && !langCheck.error ? langCheck.files || [] : [];
  const own = files.find((f) => f.id === fileId);
  if (own) return audio.map((a) => own.tracks.find((t) => t.index === a.index)?.used || null);
  const same = (f) => f.tracks.length === audio.length && f.tracks.every((t, i) => (t.tag || null) === (audio[i].lang || null));
  if (!files.length || !files.every(same)) return audio.map(() => null);
  return audio.map((a, i) => {
    const used = new Set(files.map((f) => f.tracks[i].used || null));
    return used.size === 1 ? [...used][0] : null;
  });
}

// Epizody torrentu sady do logu: „E03, E04“
const epLabel = (eps) => (eps?.length ? eps.map((e) => `E${String(e).padStart(2, '0')}`).join(', ') : I18N.t('merge.set.episode'));

// Indexer, ze kterého nešel stáhnout .torrent (HTTP 429, přihlášení, výpadek): pár hodin ho brát až jako poslední
// možnost – při výběru donorů sady i při přidávání torrentů. Úspěšné stažení záznam smaže.
const GRAB_FAIL_MS = 6 * 3600e3;
// err = chyba z qbit.add (code 'fetch' = .torrent nešel stáhnout z indexeru), null = stažení prošlo
function noteGrab(store, src, err = null) {
  if (src?.indexerId == null) return;
  store.s.grabFailures ||= {};
  if (!err) delete store.s.grabFailures[src.indexerId];
  else if (err.code === 'fetch') store.s.grabFailures[src.indexerId] = { at: Date.now(), indexer: src.indexer || null, error: String(err.message).slice(0, 200) };
}
function indexerFailing(store, indexerId) {
  const f = store.s.grabFailures?.[indexerId];
  return Boolean(f && Date.now() - f.at < GRAB_FAIL_MS);
}
// Zdroj torrentu sady (vybraný i záložní) – jen údaje potřebné ke stažení a k paměti nevhodných donorů
const partSource = (x) => ({
  guid: x.guid, indexerId: x.indexerId, indexer: x.indexer || null, title: x.title, size: x.size || 0, seeders: x.seeders ?? null,
  protocol: D.protocolOf(x), ageDays: x.ageDays ?? null,
  infoHash: x.infoHash || null, downloadUrl: x.downloadUrl || null, magnetUrl: x.magnetUrl || null, dualDonor: x.dualDonor,
});
// Výsledky sloučení po dávkách: novější výsledek pro tentýž soubor (záložní zdroj) nahradí starší
const mergeResults = (prior, results) => [...prior.filter((r) => !results.some((n) => n.target === r.target)), ...results];
const srcLabel = (x) => I18N.t('merge.set.source', { title: x.title, indexer: x.indexer ? ` (${x.indexer})` : '' });

const isDonorVideo = (f) => VIDEO_EXT.test(f.name) && !/\bsample\b/i.test(f.name);

// --- Nevhodné donory (state.badDonors) ------------------------------------------------------------
// Torrent, se kterým sloučení neprošlo (nesedí synchronizace, jiná fps nebo délka, chybí stopa, mrtvý),
// se znovu nestahuje. Pozná se i pod jiným GUID (jiný indexer, magnet místo stránky): podle info hashe
// a u stejné položky podle názvu bez interpunkce. U seriálu stačí, že neprošla část epizod.
const normTitle = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

function releaseHash(r) {
  if (D.isUsenet(r)) return null; // nemá info hash; 40 hex znaků v odkazu je klíč indexeru nebo jeho vlastní id
  if (/^[0-9a-f]{40}$/i.test(r?.infoHash || '')) return r.infoHash.toLowerCase();
  for (const s of [r?.magnetUrl, r?.guid, r?.downloadUrl]) {
    const m = String(s || '').match(/(?:^|[^0-9a-f])([0-9a-f]{40})(?![0-9a-f])/i);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

// Shoda podle názvu neplatí u code 'torrent' (torrent se nestáhl – mrtvý, v qBittorrentu se neobjevil, chyba
// klienta): vadný je jen ten konkrétní torrent, ne obsah. Stejně pojmenovaný release z jiného trackeru (třeba jen
// bez diakritiky) může být v pořádku – blokuje se jen podle hashe a GUID.
function badDonorOf(store, itemKey, r) {
  const hash = releaseHash(r);
  const norm = normTitle(r.title);
  return Object.values(store.s.badDonors || {}).find((b) => (hash && b.hashes.includes(hash)) || b.guids.includes(r.guid) ||
    (itemKey && b.itemKey === itemKey && norm && b.norm === norm && badDonorCode(b) !== 'torrent')) || null;
}

// Donory, kvůli kterým se sada epizod pro přidání zvuku nesložila (každá epizoda musí mít donor)
function badDonorsAmong(store, itemKey, releases) {
  const out = new Map();
  for (const r of releases) {
    const b = badDonorOf(store, itemKey, r);
    if (b && b.itemKey === itemKey) out.set(b.id, b);
  }
  return [...out.values()];
}

// into = známý záznam: jen k němu přidat další GUID / hash (stejný torrent pod jiným názvem), bez počítání pokusu
// code = proč neprošel (failureCode): 'length' (jiná délka – jiný střih), 'sync', 'verify', 'track', 'episode'…
// Podle kódu se rozhoduje (jiná verze filmu, nabídnout znovu po přepočtu tempa) – text důvodu je jen pro lidi.
function rememberBadDonor(store, j, reason, { into = null, code = null, lengthMin = null } = {}) {
  store.s.badDonors ||= {};
  const norm = normTitle(j.title);
  const id = into?.id || require('node:crypto').createHash('sha1').update(`${j.itemKey}|${norm}`).digest('hex').slice(0, 12);
  const b = store.s.badDonors[id] ||= { id, itemKey: j.itemKey, label: j.label, title: j.title, norm, hashes: [], guids: [], jobs: [] };
  for (const h of [j.hash?.toLowerCase(), releaseHash(j.candidate || {})]) if (h && !b.hashes.includes(h)) b.hashes.push(h);
  if (j.guid && !b.guids.includes(j.guid)) b.guids.push(j.guid);
  if (!into && !b.jobs.includes(j.id)) {
    b.jobs.push(j.id);
    b.reason = reason;
    b.code = code || null;
    b.lengthMin = lengthMin ?? null;
    b.at = j.finishedAt || Date.now();
  }
  return b;
}

// Z čekajících návrhů vyhodit kandidáty na sloučení, kteří už jednou neprošli
function pruneBadDonorCandidates(store) {
  let n = 0;
  for (const p of Object.values(store.s.proposals || {})) {
    if (p.status !== 'pending') continue;
    const keep = (p.candidates || []).filter((c) => c.kind !== 'merge' || !(c.set ? c.parts : [c]).some((x) => badDonorOf(store, p.itemKey, x)));
    if (keep.length === (p.candidates || []).length) continue;
    n += p.candidates.length - keep.length;
    p.candidates = keep;
    if (!keep.length) p.status = 'expired';
    p.updatedAt = new Date().toISOString();
  }
  return n;
}

// Jednorázově z historie: neúspěšná sloučení (s blokovaným GUID = selhání torrentu, ne např. málo místa)
// a hotová sloučení, kde část epizod neprošla
function backfillBadDonors(store) {
  if (store.s.badDonorsBackfilled) return 0;
  let n = 0;
  const jobs = Object.values(store.s.merges || {}).sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));
  for (const j of jobs) {
    if (j.active) continue;
    const failedParts = (j.results || []).filter((r) => !r.ok);
    let reason = null;
    if (j.state === 'failed' && store.s.ignoredGuids[j.guid]) reason = String(j.message || 'selhalo').split(' · ')[0];
    else if (j.state === 'done' && failedParts.length) reason = partialReason(failedParts, j.results.length);
    if (!reason) continue;
    rememberBadDonor(store, j, reason);
    n++;
  }
  store.s.badDonorsBackfilled = true;
  return n;
}

// Chyba, za kterou může donor (nesedí synchronizace, fps, délka, chybí stopa) – jen kvůli takové se donor
// zablokuje a zapamatuje jako nevhodný. Místní potíže (timeout ffmpeg, plný disk, mkvmerge) donor nevylučují.
//   mismatch – release je v pořádku, jen nesedí k tomuhle souboru (jiný střih, fps, synchronizace): jako
//   výměna celého souboru se nabízet dál smí, blokuje se jen pro přidání zvuku (badDonors)
//   code – druh chyby (badDonorCode), lengthMin – o kolik minut se liší délka (jiný střih)
const donorError = (msg, { mismatch = false, code = null, lengthMin = null } = {}) => Object.assign(new Error(msg), { donor: true, mismatch, code, lengthMin });
const MISMATCH_CODES = new Set(['length', 'fps', 'sync', 'verify']);

// Druh chyby záznamu nevhodného donoru. Starší záznamy (z doby před kódy) mají jen text důvodu –
// u nedostupného torrentu i anglický (code 'torrent' přibyl později).
const TORRENT_FAULT_RE = /se v qBittorrentu neobjevil|Žádný pokrok|qBittorrent hlásí|show(?:ed)? up in qBittorrent|No progress for|qBittorrent reports an error/;
function badDonorCode(b) {
  if (!b) return null;
  if (b.code) return b.code;
  const r = String(b.reason || '');
  if (TORRENT_FAULT_RE.test(r)) return 'torrent';
  if (/délka se liší|jiná verze filmu/.test(r)) return 'length';
  if (/jiná snímková frekvence|posun postupně narůstá/.test(r)) return 'fps';
  if (/kontrola výsledku: stopy nesedí/.test(r)) return 'verify';
  if (/nesedí synchronizace/.test(r)) return 'sync';
  return null;
}
// O kolik minut se délka donoru liší od stávajícího souboru (jen u code 'length'), jinak null
function badDonorLengthMin(b) {
  if (badDonorCode(b) !== 'length') return null;
  return b.lengthMin ?? (Number(String(b.reason || '').match(/(\d+) min/)?.[1]) || null);
}
// Společný druh chyby výsledků (sloučení všech epizod) pro rememberBadDonor
function failureCode(results) {
  const failed = results.filter((r) => !r.ok);
  const codes = [...new Set(failed.map((r) => r.code || null))];
  return { code: codes.length === 1 ? codes[0] : null, lengthMin: failed.find((r) => r.lengthMin)?.lengthMin ?? null };
}

// Jednorázově: dřív se releasy, které jen nesedí ke stávajícímu souboru, blokovaly úplně (ignoredGuids) –
// pak se nenabízely ani jako výměna celého souboru, kde jiný střih nevadí. Vrací klíče dotčených položek.
function unblockMismatchedDonors(store) {
  if (store.s.mismatchUnblocked) return [];
  const keys = new Set();
  for (const b of Object.values(store.s.badDonors || {})) {
    if (!MISMATCH_CODES.has(badDonorCode(b))) continue;
    for (const g of b.guids) if (store.s.ignoredGuids[g]) { delete store.s.ignoredGuids[g]; keys.add(b.itemKey); }
  }
  store.s.mismatchUnblocked = true;
  return [...keys];
}

// Jednorázově: dřív se donor s jinou rychlostí (PAL 25 vs 23,976 fps, postupně narůstající posun) odmítal –
// dnes se jeho zvuk přepočítá. Takové donory zapomenout, ať se znovu nabídnou k přidání zvuku. Vrací klíče položek.
function unblockRetimableDonors(store) {
  if (store.s.retimeUnblocked) return [];
  const keys = new Set();
  for (const [id, b] of Object.entries(store.s.badDonors || {})) {
    if (badDonorCode(b) !== 'fps') continue;
    for (const g of b.guids) delete store.s.ignoredGuids[g];
    delete store.s.badDonors[id];
    keys.add(b.itemKey);
  }
  store.s.retimeUnblocked = true;
  return [...keys];
}

// Zvuková stopa z ffprobe → ID stopy v mkvmerge. Pořadí bývá stejné, ale jistota to není (mkvmerge
// u některých kontejnerů stopy řadí jinak) – jazyk, počet kanálů a kodek musí sedět, jinak by se přidala
// nebo přeznačila jiná stopa. null = stopu nejde jednoznačně určit.
function mkvAudioId(mkv, a) {
  const audio = (mkv?.tracks || []).filter((x) => x.type === 'audio');
  const norm = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const fits = (x) => {
    const p = x.properties || {};
    if (p.audio_channels != null && a.channels != null && Number(p.audio_channels) !== Number(a.channels)) return false;
    const ml = L.normLangCode(p.language);
    const al = a.from === 'tag' ? a.lang : null;
    if (ml && al && ml !== al) return false;
    const mc = norm(x.codec);
    const fc = norm(a.codec);
    return !mc || !fc || mc.startsWith(fc) || fc.startsWith(mc);
  };
  const byIndex = audio[a.audioIndex];
  if (byIndex && fits(byIndex)) return byIndex.id;
  const any = audio.filter(fits);
  return any.length === 1 ? any[0].id : null;
}

function partialReason(failed, total) {
  return I18N.t('merge.partialReason', { count: failed.length, total, reasons: [...new Set(failed.map((r) => r.reason))].join('; ') });
}

function parseEpisode(name) {
  const base = path.basename(name);
  let m = base.match(/S(\d{1,2})[ ._-]?E(\d{1,3})/i);
  if (m) return { s: Number(m[1]), e: Number(m[2]) };
  m = base.match(/\b(\d{1,2})x(\d{2,3})\b/);
  if (m) return { s: Number(m[1]), e: Number(m[2]) };
  m = base.match(/\b(?:E|Ep|Episode|Díl|Dil)[ ._-]?(\d{1,3})\b/i);
  if (m) return { s: null, e: Number(m[1]) };
  return null;
}

/**
 * Kandidáti na sloučení z výsledků hledání. Volá se z evaluateReleases (search.js);
 * pomocné funkce dostává parametrem, ať nevzniká kruhová závislost.
 */
// Zrušit přání alternativní stopy pro jazyk (po sloučení nebo ručně)
function clearAlt(item, code) {
  const left = (item.altAudio || []).filter((c) => c !== code);
  if (left.length) item.altAudio = left;
  else delete item.altAudio;
}

function mergeCandidates(item, releases, ctx, h) {
  const st = ctx.store.settings;
  if (!st.mergeEnabled || !D.anyClient(ctx) || !stagingFor(st, item.app)) return [];
  if (!L.audioVerified(item.current)) return []; // stávající jazyk musí být ověřený ze stop nebo poslechem
  if (item.current.truncated) return []; // useknutý/poškozený soubor – zvuk se k němu nepřidává, nabídne se jen náhrada
  const want = require('./watch').wantOf(ctx.store, item);
  const main = neededLang(item, want);
  // Jedno hledání, donoři pro každý chybějící jazyk zvlášť (jazyk k cíli napřed, pak další dabingy)
  const alt = altLangs(item);
  return neededLangs(item, want).flatMap((need) => donorsFor(item, releases, ctx, h, need, need !== main, need !== main && alt.includes(need)));
}

// Donoři jedné jazykové stopy. extra = další dabingový jazyk: úroveň souboru se sloučením nemění.
// alt = alternativní stopa v jazyce, který soubor už má: nabídne se víc donorů (vybírá člověk podle překladu).
function donorsFor(item, releases, ctx, h, need, extra, alt = false) {
  const st = ctx.store.settings;
  const cur = item.current;
  const maxGB = item.app === 'radarr' ? st.mergeMaxDonorGB : st.maxEpisodeSizeGB * Math.max(1, item.current.files || 1);
  const out = [];
  for (const r of releases) {
    if (!D.canDownload(ctx, r)) continue; // na torrenty je qBittorrent, na Usenet NZBGet
    if (item.app === 'sonarr' && (!r.fullSeason || (r.seasonNumber != null && r.seasonNumber !== item.season))) continue;
    if (ctx.store.s.ignoredGuids[r.guid] || badDonorOf(ctx.store, item.key, r)) continue;
    if (h.rejectionsOf(r).some((x) => h.HARD_REJECT.test(x))) continue;
    if (L.JUNK_RE.test(r.title) || /cam|telesync|telecine|workprint|dvdscr/i.test(r.quality?.quality?.source || '')) continue;
    if (D.isDead(r, st)) continue;
    if ((r.size || 0) / 1024 ** 3 > maxGB) continue;
    // Release, ze kterého soubor v knihovně pochází, by přidal tutéž stopu podruhé
    if (alt && cur.sceneName && normTitle(cur.sceneName) === normTitle(r.title)) continue;
    const lang = L.evaluateRelease(r.title, { origLang: item.origLang, arrLangs: r.languages, localIndexer: h.isLocalIndexer(r.indexer, st) });
    if (extra) {
      // Další jazyk musí release výslovně uvádět (v názvu, případně ho rozpoznal Radarr/Sonarr)
      const has = L.releaseHasLang(r.title, need, r.languages);
      if (!has) continue;
      lang.confidence = has;
    } else if (!lang[need === L.primary() ? 'pri' : 'sec'] || lang.confidence === 'guess') continue;
    const dual = !extra && lang.pri && lang.sec;
    const otherCut = item.app === 'radarr' ? L.editionWarning(item.current.sceneName, r.title) : null;
    out.push({
      guid: r.guid,
      indexerId: r.indexerId,
      indexer: String(r.indexer || '').replace(/\s*\(Prowlarr\)\s*$/i, ''),
      title: r.title,
      size: r.size || 0,
      seeders: D.seedersOf(r),
      leechers: D.isUsenet(r) ? null : Number(r.leechers) || 0,
      protocol: r.protocol,
      quality: item.current.quality,            // video zůstává stávající
      donorQuality: r.quality?.quality?.name || '?',
      res: item.current.res,
      qrank: item.current.qrank,
      // přidání dalšího dabingu úroveň nemění; chybějící jazyk k cíli ji zvedne na cíl
      tier: extra ? cur.tier : 3,
      pri: extra ? cur.tier >= 2 : true,
      sec: extra ? cur.tier === 3 || cur.tier === 1 : true,
      ...(extra ? { extraLang: true } : {}),
      ...(alt ? { altAudio: true, voice: L.voiceTypes(r.title) } : {}),
      confidence: lang.confidence,
      notes: alt
        ? [I18N.t('merge.note.addsAlt', { lang: L.label(need), quality: item.current.quality }),
          ...(L.voiceTypes(r.title).length ? [I18N.t('merge.note.voice', { types: L.voiceTypes(r.title).map((v) => I18N.t(`merge.voice.${v}`)).join(', ') })] : [])]
        : [I18N.t('merge.note.adds', { lang: L.label(need), quality: item.current.quality }),
          ...(dual ? [I18N.t('merge.note.dualDonor', { p: L.label(L.primary()), s: L.label(L.secondary()) })] : [])],
      kind: 'merge',
      mergeLang: need,
      dualDonor: dual,
      warnings: [...(otherCut ? [I18N.t('merge.warn.otherCut', { edition: otherCut })] : []), ...(D.lowSeeds(r, st) ? [I18N.t('search.warn.lowSeeds')] : [])],
      otherCut: Boolean(otherCut),
      ageDays: D.ageDays(r),
      infoUrl: r.infoUrl || r.commentUrl || null,
      infoHash: r.infoHash || null,
      downloadUrl: r.downloadUrl || null,
      magnetUrl: r.magnetUrl || null,
    });
  }
  const conf = { sure: 2, likely: 1, guess: 0 };
  const seeds = D.seedRank;
  // Šetřit data: obraz se z donoru nebere, takže rozhoduje velikost (po 250 MB, drobné rozdíly nechá na dual/seedech)
  const size = (c) => Math.round(c.size / 2.5e8);
  // Napřed donory stejné verze filmu (Extended k Extended) – jiný střih sloučit nejde
  const cut = (a, b) => Number(a.otherCut) - Number(b.otherCut);
  out.sort(st.mergeSaveData
    ? (a, b) => cut(a, b) || conf[b.confidence] - conf[a.confidence] || size(a) - size(b) ||
      Number(b.dualDonor) - Number(a.dualDonor) || seeds(b) - seeds(a) || a.size - b.size
    : (a, b) => cut(a, b) || Number(b.dualDonor) - Number(a.dualDonor) || conf[b.confidence] - conf[a.confidence] ||
      seeds(b) - seeds(a) || a.size - b.size);
  const top = out.slice(0, alt ? 6 : 2);
  // Nejmenší vhodný donor nabídnout vždy, i když v pořadí vypadl (když je znatelně menší než ostatní nabízené)
  const smallest = out.reduce((a, b) => (b.size < a.size ? b : a), out[0]);
  if (out.length > 1 && top.every((c) => c === smallest || smallest.size < c.size * 0.9)) {
    smallest.smallest = true;
    if (!top.includes(smallest)) top.push(smallest);
  }
  return top;
}

const TRIM_FROM_S = 2; // a dub may run on this long after the picture

class Merger {
  constructor(ctx) {
    this.ctx = ctx;
    this.running = false;
    // Restart uprostřed zpracování → začít zpracování znovu
    for (const j of this.jobs()) if (j.active && j.state === 'processing') j.state = 'ready';
    const store = ctx.store;
    store.s.badDonors ||= {};
    const n = backfillBadDonors(store);
    if (n) {
      const pruned = pruneBadDonorCandidates(store);
      store.log('info', I18N.t('merge.badDonors.backfilled', { count: Object.keys(store.s.badDonors).length, jobs: n, pruned: pruned ? I18N.t('merge.badDonors.pruned', { count: pruned }) : '' }));
    }
    const unblocked = unblockMismatchedDonors(store);
    if (unblocked.length) {
      for (const k of unblocked) if (store.s.items[k]) ctx.searcher?.enqueue(k, { reason: I18N.t('merge.reason.otherCut') });
      store.log('info', I18N.t('merge.badDonors.mismatchUnblocked', { count: unblocked.length }));
      store.save();
    }
    const retimable = unblockRetimableDonors(store);
    if (retimable.length) {
      for (const k of retimable) if (store.s.items[k]) ctx.searcher?.enqueue(k, { reason: I18N.t('merge.reason.retime') });
      store.log('info', I18N.t('merge.badDonors.retimeUnblocked', { count: retimable.length }));
      store.save();
    }
  }

  badDonorsOf(itemKey) {
    return Object.values(this.ctx.store.s.badDonors).filter((b) => b.itemKey === itemKey).sort((a, b) => b.at - a.at)
      .map((b) => ({ id: b.id, title: b.title, reason: b.reason, code: badDonorCode(b), at: b.at, times: b.jobs.length }));
  }

  // retry = rovnou přehledat položku, ať se „Přidat zvuk“ s tímhle donorem nabídne hned (tlačítko v návrhu)
  // id může být i víc záznamů oddělených čárkou (donory epizod u sady) – položka se pak přehledá jednou
  forgetBadDonor(id, { retry = false } = {}) {
    const { store } = this.ctx;
    const ids = [...new Set(String(id).split(',').map((x) => x.trim()).filter(Boolean))];
    const found = ids.map((x) => store.s.badDonors[x]).filter(Boolean);
    if (!found.length) throw Object.assign(new Error(I18N.t('merge.err.noRecord')), { status: 404 });
    for (const b of found) {
      delete store.s.badDonors[b.id];
      for (const g of b.guids) delete store.s.ignoredGuids[g];
      store.log('info', I18N.t(retry ? 'merge.badDonors.forgotRetry' : 'merge.badDonors.forgot', { label: b.label, title: b.title }));
    }
    if (retry) for (const key of new Set(found.map((b) => b.itemKey))) {
      if (store.s.items[key]) this.ctx.searcher?.enqueue(key, { reason: I18N.t('merge.reason.retryAudio') });
    }
    store.save();
  }

  get st() { return this.ctx.store.settings; }
  get qbit() { return this.ctx.qbit; }
  get seeding() { return (this.ctx.seeding ||= new Seeding(this.ctx)); }
  get usenet() { return (this.ctx.usenet ||= new UsenetDonors(this.ctx)); }
  // Klient, který stahuje daný donor (úlohu, díl sady nebo zdroj) – společné rozhraní viz donors.js
  donors(x) { return D.isUsenet(x) ? this.usenet : (this.torrents ||= new D.TorrentDonors(this.ctx)); }

  // Donor, který úloha už nepotřebuje: smazat, nechat nebo podržet do doseedování (seeding.js, usenet.js).
  // Vrací true, když v qBittorrentu zůstává – jeho soubory v pracovní složce se pak nesmí mazat.
  // (Usenetové soubory v ní nejsou, složku jim vybírá NZBGet.)
  async dispose(j, x, { remove = true } = {}) {
    if (D.isUsenet(x)) {
      await this.usenet.release({ ...x, title: x.title || j.title }, { tag: x.tag, label: j.label, remove });
      return false;
    }
    const r = await this.seeding.release({
      app: j.app, indexerId: x.indexerId ?? j.candidate?.indexerId, pack: j.app === 'sonarr' && !j.parts,
      hash: x.hash, tag: x.tag, dir: x.dir || j.dir, root: j.dir, label: j.label, title: x.title || j.title, remove,
    });
    return r === 'kept' || r === 'held';
  }
  client(app) { return app === 'radarr' ? this.ctx.radarr : this.ctx.sonarr; }
  jobs() { return Object.values(this.ctx.store.s.merges); }
  active() { return this.jobs().filter((j) => j.active); }

  log(j, level, msg) {
    j.message = msg;
    this.ctx.store.log(level, `${j.label}: ${msg}`);
  }

  async start(proposalId, idx, { auto = false, retryOf = null } = {}) {
    const { store, notify } = this.ctx;
    const st = this.st;
    if (!D.anyClient(this.ctx)) throw new Error(I18N.t('err.mergeNeedsClient'));
    const p = store.s.proposals[proposalId];
    if (!p) throw new Error(I18N.t('err.proposalNotFound'));
    if (p.status !== 'pending') throw new Error(I18N.t('err.proposalDone', { status: p.status }));
    const item = store.s.items[p.itemKey];
    if (!item) throw new Error(I18N.t('err.itemGone'));
    // Návrh mohl vzniknout před změnou nastavení – staging musí existovat pro aplikaci položky
    const staging = stagingFor(st, item.app);
    if (!staging) throw new Error(I18N.t('err.noStagingDir'));
    // I oprava synchronizace a jiný právě schvalovaný návrh – dvě úlohy by přepisovaly tentýž soubor
    const busy = this.ctx.busyKeys
      ? this.ctx.busyKeys({ except: proposalId })
      : new Set([...this.ctx.downloads.active().flatMap((d) => d.itemKeys || [d.itemKey]), ...this.active().map((j) => j.itemKey)]);
    if (busy.has(item.key)) throw new Error(I18N.t('err.itemBusy'));
    let cand = p.candidates?.[idx];
    if (!cand || cand.kind !== 'merge') throw new Error(I18N.t('err.candidateNotFound'));
    if (!cand.set) { // u sady se nevhodný torrent nahradí záložním zdrojem (grabPart)
      if (!D.canDownload(this.ctx, cand)) throw new Error(I18N.t(D.isUsenet(cand) ? 'err.mergeNeedsNzbget' : 'err.mergeNeedsQbit'));
      const bad = badDonorOf(store, item.key, cand);
      if (bad) throw new Error(I18N.t('merge.err.badDonor', { title: cand.title, reason: bad.reason }));
    }

    if (cand.set) {
      if (Date.now() - (p.searchedAt || 0) > FRESH_MS || cand.parts.some((x) => !x.downloadUrl && !x.magnetUrl)) {
        cand = await this.refreshSet(p, idx, item);
      }
      return this.startSet(p, idx, item, cand, { auto, retryOf });
    }

    if (Date.now() - (p.searchedAt || 0) > FRESH_MS || !cand.downloadUrl && !cand.magnetUrl) {
      store.log('info', I18N.t('download.verifyingAlive', { label: p.label, title: cand.title }));
      store.countSearch();
      const params = item.app === 'radarr' ? { movieId: item.arrId } : { seriesId: item.arrId, seasonNumber: item.season };
      const releases = await this.client(item.app).searchReleases(params);
      const r = releases.find((x) => x.guid === cand.guid) || releases.find((x) => x.indexerId === cand.indexerId && x.title === cand.title);
      if (!r) throw new Error(I18N.t('merge.releaseGone'));
      cand = { ...cand, ...(D.isUsenet(cand) ? { ageDays: D.ageDays(r) } : { seeders: r.seeders, leechers: r.leechers }), downloadUrl: r.downloadUrl, magnetUrl: r.magnetUrl };
      p.candidates[idx] = cand;
      p.searchedAt = Date.now();
      if (!D.isUsenet(cand) && (Number(r.seeders) || 0) < st.minSeeders) throw new Error(I18N.t('download.torrentDied', { seeders: r.seeders || 0 }));
    }

    // Epizody zjistit předem – kdyby to selhalo až po přidání torrentu, zůstal by v qBittorrentu sirotek
    const episodeNumbers = item.app === 'sonarr'
      ? (await this.targets({ itemKey: item.key, app: item.app, arrId: item.arrId, season: item.season, need: cand.mergeLang, alt: Boolean(cand.altAudio) })).flatMap((t) => t.episodeNumbers)
      : null;
    const id = newId();
    const dir = path.join(staging, id);
    fs.mkdirSync(path.join(dir, 'donor'), { recursive: true });
    const donor = { ...cand };
    try {
      const client = this.donors(cand);
      await client.prepare(staging);
      await client.add(donor, { dir: path.join(dir, 'donor'), tags: [`ujob-${id}`] });
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    const j = {
      id, type: 'merge',
      itemKey: item.key, proposalId, label: p.label, app: item.app, arrId: item.arrId, season: item.season,
      title: cand.title, guid: cand.guid, candidate: cand, need: cand.mergeLang, dir,
      ...(D.isUsenet(cand) ? { protocol: 'usenet', nzbId: donor.nzbId } : {}),
      ...(cand.altAudio ? { alt: true } : {}), // alternativní stopa: jazyk v souboru už je, přidává se další
      prev: { tier: item.current.tier, audio: item.current.audio, quality: item.current.quality },
      prevFileIds: item.current.fileIds,
      episodeNumbers,
      grabbedAt: Date.now(), lastProgressAt: Date.now(),
      state: 'downloading', active: true, auto,
      attempt: retryOf ? (retryOf.attempt || 1) + 1 : 1, retryOf: retryOf?.id || null,
      progress: 0,
    };
    store.s.merges[id] = j;
    p.status = 'grabbed';
    p.grabbedIdx = idx;
    p.downloadId = id;
    p.updatedAt = new Date().toISOString();
    this.log(j, 'info', I18N.t('merge.grabbing', { title: cand.title, indexer: cand.indexer, alive: D.aliveText(cand), auto: auto ? I18N.t('download.tag.auto') : '' }));
    store.save();
    if (auto || retryOf) notify.download(j, 'grabbed').catch(() => {});
    return j;
  }

  // Sada torrentů epizod: čerstvé odkazy a seedy pro každý torrent i jeho záložní zdroje. Když vybraný torrent
  // zmizel nebo umřel, nastoupí záložní zdroj; epizoda bez živého zdroje se vynechá (hledá se pro ni pak dál).
  async refreshSet(p, idx, item) {
    const { store } = this.ctx;
    let cand = p.candidates[idx];
    store.log('info', I18N.t(D.setKey('merge.set.checking', cand.parts), { label: p.label, count: cand.parts.length }));
    store.countSearch();
    const releases = await this.ctx.sonarr.searchReleases({ seriesId: item.arrId, seasonNumber: item.season });
    const fresh = (x) => {
      const r = releases.find((y) => y.guid === x.guid) || releases.find((y) => y.indexerId === x.indexerId && y.title === x.title);
      return r && { ...x, ...(D.isUsenet(x) ? { seeders: null, ageDays: D.ageDays(r) } : { seeders: Number(r.seeders) || 0 }), downloadUrl: r.downloadUrl || null, magnetUrl: r.magnetUrl || null, infoHash: r.infoHash || x.infoHash || null };
    };
    const parts = cand.parts.map((x) => {
      const { alts = [], ...main } = x;
      const live = [main, ...alts].map(fresh).filter((y) => y && D.canDownload(this.ctx, y) && !D.isDead(y, this.st));
      if (!live.length) return { ...main, alts: [], lost: I18N.t(D.isUsenet(main) ? 'merge.set.lostUsenet' : 'merge.set.lostSource') };
      return { ...live[0], episodes: x.episodes, episodeIds: x.episodeIds, alts: live.slice(1) };
    });
    if (parts.every((x) => x.lost)) throw new Error(I18N.t(D.setKey('merge.set.noneLive', parts)));
    const live = parts.filter((x) => !x.lost);
    const seeders = D.minSeeders(live);
    // Místo torrentů mohly nastoupit zdroje z Usenetu (a naopak)
    cand = { ...cand, parts, seeders, protocol: seeders == null ? 'usenet' : 'torrent', ...(seeders == null ? { leechers: null } : {}),
      ageDays: Math.max(...live.map((x) => x.ageDays ?? cand.ageDays ?? 0)) };
    p.candidates[idx] = cand;
    p.searchedAt = Date.now();
    return cand;
  }

  // Úloha s víc torrenty (jeden na epizodu): každý do vlastní složky a s vlastním štítkem
  async startSet(p, idx, item, cand, { auto, retryOf }) {
    const { store, notify } = this.ctx;
    const st = this.st;
    const episodeNumbers = (await this.targets({ itemKey: item.key, app: item.app, arrId: item.arrId, season: item.season, need: cand.mergeLang }))
      .flatMap((t) => t.episodeNumbers);
    const id = newId();
    const dir = path.join(stagingFor(st, item.app), id);
    const parts = cand.parts.map((x, i) => ({
      ...partSource(x), episodes: x.episodes, alts: (x.alts || []).map(partSource),
      tag: `ujob-${id}-${i + 1}`, dir: path.join(dir, 'donor', String(i + 1)), progress: 0, addedAt: Date.now(),
      ...(x.lost ? { state: 'failed', reason: `${srcLabel(x)} ${x.lost}` } : {}),
    }));
    const notes = [];
    try {
      const down = await this.prepareClients(parts, stagingFor(st, item.app));
      const failed = new Set(); // indexery, ze kterých se v téhle sadě nepodařilo stáhnout .torrent
      for (const x of parts) if (!x.state) await this.grabPart(id, x, { itemKey: item.key, failed, down, notes });
    } catch (e) {
      // Klient nedostupný: už přidané donory sady v něm nenechat jako sirotky
      await this.releaseParts({ label: p.label }, parts.filter((x) => x.added));
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    if (!parts.some((x) => !x.state)) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(I18N.t(D.setKey('merge.set.noneGrabbed', parts), { reason: parts.find((x) => x.reason)?.reason || I18N.t('merge.set.unknownError') }));
    }
    const j = {
      id, type: 'merge',
      itemKey: item.key, proposalId: p.id, label: p.label, app: item.app, arrId: item.arrId, season: item.season,
      title: cand.title, guid: cand.guid, candidate: cand, need: cand.mergeLang, dir, parts,
      prev: { tier: item.current.tier, audio: item.current.audio, quality: item.current.quality },
      prevFileIds: item.current.fileIds,
      episodeNumbers,
      grabbedAt: Date.now(), lastProgressAt: Date.now(),
      state: 'downloading', active: true, auto,
      attempt: retryOf ? (retryOf.attempt || 1) + 1 : 1, retryOf: retryOf?.id || null,
      progress: 0,
    };
    store.s.merges[id] = j;
    p.status = 'grabbed';
    p.grabbedIdx = idx;
    p.downloadId = id;
    p.updatedAt = new Date().toISOString();
    const live = parts.filter((x) => !x.state);
    const indexers = [...new Set(live.map((x) => x.indexer).filter(Boolean))].join(', ') || cand.indexer;
    this.log(j, 'info', I18N.t(D.setKey('merge.set.grabbed', live), {
      count: live.length, indexer: indexers, seeders: D.minSeeders(live), alive: this.setAlive(D.minSeeders(live)), auto: auto ? I18N.t('merge.autoTag') : '',
    }));
    for (const n of notes) this.log(j, 'warn', n);
    for (const x of parts.filter((y) => y.state === 'failed')) this.log(j, 'warn', I18N.t('merge.set.skipped', { reason: x.reason, eps: epLabel(x.episodes) }));
    store.save();
    if (auto || retryOf) notify.download(j, 'grabbed').catch(() => {});
    return j;
  }

  // Připravit klienty všech zdrojů sady. Vrací { [protokol]: chyba } těch, kteří neodpovídají – jejich zdroje se
  // přeskočí. Když nejde ani jeden, vyhodí chybu.
  async prepareClients(parts, staging) {
    const down = {};
    const sources = new Map(parts.flatMap((x) => [x, ...(x.alts || [])]).filter((x) => D.canDownload(this.ctx, x)).map((x) => [D.protocolOf(x), x]));
    let error = null;
    for (const [protocol, x] of sources) {
      try {
        await this.donors(x).prepare(staging);
      } catch (e) {
        error ||= e;
        down[protocol] = e.message;
      }
    }
    if (error && Object.keys(down).length === sources.size) throw error;
    return down;
  }

  // „min. 5 seedů“ do textů o sadě; sada jen z Usenetu seedy nemá
  setAlive(seeders) { return seeders == null ? I18N.t('donor.usenet') : I18N.t('merge.set.minSeeders', { seeders }); }

  async cancel(id) {
    const j = this.ctx.store.s.merges[id];
    if (!j || !j.active) throw new Error(I18N.t('err.notRunning'));
    // Během slučování a importu se pracuje se soubory knihovny – rušit až po dokončení
    if (j.state === 'processing' || j.state === 'importing' || this.running && j.state === 'ready') {
      throw new Error(I18N.t('err.mergeBusy'));
    }
    // Kolo zrovna kontroluje stahování (ffprobe na částečném souboru…) – zrušit až po něm, jinak by ho přepsalo
    if (this.running) {
      j.cancelRequested = true;
      j.message = I18N.t('merge.cancelling');
      this.ctx.store.save();
      return;
    }
    await this.cancelNow(j);
  }

  async cancelNow(j) {
    delete j.cancelRequested;
    await this.cleanup(j, { deleteTorrent: true });
    j.active = false;
    j.state = 'cancelled';
    j.finishedAt = Date.now();
    this.reopen(j, { note: I18N.t('merge.note.cancelled') });
    this.log(j, 'info', I18N.t('merge.cancelled'));
    this.ctx.store.save();
  }

  reopen(j, opts) {
    require('./search').reopenProposal(this.ctx, j, opts);
    pruneBadDonorCandidates(this.ctx.store); // stejný torrent z jiného indexeru v návrhu nenechávat
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.retryRemovals().catch((e) => this.ctx.store.log('warn', e.message));
      for (const j of this.active()) {
        try {
          if (j.cancelRequested) { await this.cancelNow(j); continue; }
          if (j.state === 'downloading') await this.checkDownload(j);
          if (j.cancelRequested && j.active && j.state !== 'processing' && j.state !== 'importing') { await this.cancelNow(j); continue; }
          if (j.state === 'ready' && j.waitUntil > Date.now()) continue; // pauza po chybě služby, viz níž
          if (j.state === 'ready') await this.process(j);
          if (j.state === 'importing') await this.checkImport(j);
          j.transientErrors = 0;
          delete j.waits;
          delete j.waitUntil;
        } catch (e) {
          // Stahování a zpracování na službu počká, jak dlouho bude třeba (úloha to říká a jde zrušit): vzdát to by
          // smazalo stažený donor, a bez qBittorrentu ani to ne. Jen import se vzdává – neví se, jestli proběhl.
          j.transientErrors = j.state === 'importing' ? (j.transientErrors || 0) + 1 : 0;
          if (isTransient(e) && j.transientErrors < MAX_TRANSIENT) {
            if (j.state === 'processing') {
              j.state = 'ready';
              // Další pokus může znamenat celé sloučení znovu: mezi pokusy čekat čím dál déle (30 s … 10 min),
              // ať služba, která pořád vrací chybu, nenechá disk slučovat dokola
              j.waits = (j.waits || 0) + 1;
              j.waitUntil = Date.now() + Math.min(10 * 60e3, 30e3 * 2 ** (j.waits - 1));
            }
            j.message = I18N.t('common.waitingForService', { error: e.message });
          } else {
            await this.fail(j, e.message).catch((e2) => {
              j.active = false;
              j.state = 'failed';
              j.finishedAt = Date.now();
              this.ctx.store.log('error', I18N.t('common.cleanupFailed', { label: j.label, error: e.message, error2: e2.message }));
            });
          }
        }
        this.ctx.store.save();
      }
    } finally {
      this.running = false;
      this.ctx.store.save();
    }
  }

  // Soubory stávající položky, kterým chybí potřebný jazyk
  async targets(j) {
    const need = j.need;
    // Ověřeno poslechem → značkám v MediaInfo nevěřit (můžou lhát); jestli stopa chybí, rozhodne mergeOne podle poslechu
    const heard = this.ctx.store.s.items[j.itemKey]?.current?.audioSource === 'poslech';
    // Alternativní stopa (j.alt) se přidává právě do souborů, které jazyk už mají
    const has = (f) => !j.alt && !heard && L.audioFromMediaInfo(f.mediaInfo?.audioLanguages).langs.includes(need);
    if (j.app === 'radarr') {
      const m = await this.ctx.radarr.get(`/movie/${j.arrId}`);
      const f = m.movieFile;
      if (!f || has(f)) return [];
      return [{ fileId: f.id, path: f.path, quality: f.quality, releaseGroup: f.releaseGroup, sceneName: f.sceneName, episodeIds: null, episodeNumbers: [] }];
    }
    const [eps, files] = await Promise.all([
      this.ctx.sonarr.get('/episode', { seriesId: j.arrId }),
      this.ctx.sonarr.get('/episodefile', { seriesId: j.arrId }),
    ]);
    const byFile = new Map();
    for (const e of eps) {
      if (e.seasonNumber !== j.season || !e.hasFile || !e.episodeFileId) continue;
      if (!byFile.has(e.episodeFileId)) byFile.set(e.episodeFileId, []);
      byFile.get(e.episodeFileId).push(e);
    }
    return files
      .filter((f) => byFile.has(f.id) && !has(f))
      .map((f) => ({
        fileId: f.id, path: f.path, quality: f.quality, releaseGroup: f.releaseGroup, sceneName: f.sceneName,
        episodeIds: byFile.get(f.id).map((e) => e.id), episodeNumbers: byFile.get(f.id).map((e) => e.episodeNumber),
      }));
  }

  // Z torrentu stahujeme jen to, co potřebujeme (film = největší video, seriál = chybějící epizody)
  //   part – torrent jedné epizody ze sady: jeho jediné video patří k jeho epizodě, i když se jmenuje jinak
  wantedFiles(j, files, part = null) {
    const videos = files.filter(isDonorVideo);
    if (!videos.length) return new Set();
    if (j.app === 'radarr') return new Set([videos.reduce((a, b) => (b.size > a.size ? b : a)).index]);
    const want = new Set(j.episodeNumbers || []);
    const matched = videos.filter((f) => {
      const ep = parseEpisode(f.name);
      return ep && (ep.s == null || ep.s === j.season) && want.has(ep.e);
    });
    if (part && !matched.length && videos.length > 1) {
      const own = videos.filter((f) => part.episodes.includes(parseEpisode(f.name)?.e));
      if (own.length) return new Set(own.map((f) => f.index));
    }
    return new Set((matched.length ? matched : videos).map((f) => f.index));
  }

  // Video z torrentu sady → epizoda: podle názvu souboru, jinak podle epizody, pro kterou se torrent stahoval
  static partEpisode(part, name, season) {
    const ep = parseEpisode(name);
    if (ep && (ep.s == null || ep.s === season)) return ep;
    return part.episodes?.length === 1 ? { s: season, e: part.episodes[0] } : null;
  }

  // Přidat torrent sady do qBittorrentu: napřed vybraný zdroj, když nejde stáhnout (HTTP 429, mrtvý odkaz), další
  // záložní. Indexery, které teď stahování odmítají, až nakonec. Nevyjde žádný → díl sady se vynechá.
  async grabPart(jobId, x, { itemKey, failed = new Set(), down: noClient = {}, notes = [], altsOnly = false } = {}) {
    const { store } = this.ctx;
    const down = (y) => failed.has(y.indexerId) || indexerFailing(store, y.indexerId);
    const errors = [];
    // Zdroje, které už jednou neprošly (nevhodný donor), přeskočit
    const queue = [...(altsOnly ? [] : [partSource(x)]), ...(x.alts || [])].filter((y) => {
      if (!D.canDownload(this.ctx, y)) {
        errors.push(I18N.t(D.isUsenet(y) ? 'err.mergeNeedsNzbget' : 'err.mergeNeedsQbit'));
        return false;
      }
      if (noClient[D.protocolOf(y)]) {
        errors.push(`${srcLabel(y)}: ${noClient[D.protocolOf(y)]}`);
        return false;
      }
      const bad = badDonorOf(store, itemKey, y);
      if (bad) errors.push(I18N.t('merge.set.badSource', { src: srcLabel(y), reason: bad.reason }));
      return !bad;
    });
    queue.sort((a, b) => Number(down(a)) - Number(down(b))); // stabilní – jinak pořadí podle výběru
    for (const [n, src] of queue.entries()) {
      try {
        fs.mkdirSync(x.dir, { recursive: true });
        await this.donors(src).add(src, { dir: x.dir, tags: [`ujob-${jobId}`, x.tag] });
      } catch (e) {
        noteGrab(store, src, e);
        if (e.code === 'fetch') failed.add(src.indexerId);
        errors.push(`${srcLabel(src)}: ${e.message}`);
        continue;
      }
      noteGrab(store, src);
      Object.assign(x, partSource(src), src.nzbId ? { nzbId: src.nzbId } : {});
      x.alts = queue.slice(n + 1);
      x.added = true;
      x.addedAt = Date.now();
      if (errors.length) notes.push(I18N.t('merge.set.usingAlt', { eps: epLabel(x.episodes), errors: errors.join('; '), src: srcLabel(src) }));
      return true;
    }
    x.alts = [];
    x.state = 'failed';
    x.reason = errors.join('; ') || I18N.t('merge.set.noSource');
    return false;
  }

  // Díl sady neprošel (nestáhl se, zmizel, nesedí): smazat ho a vzít jeho další záložní zdroj, pokud nějaký má
  async swapPart(j, x, reason) {
    // Složku NZBGetu tu není vidět – další stažení z Usenetu by dopadlo stejně
    if (x.keepDownload) x.alts = (x.alts || []).filter((y) => !D.isUsenet(y));
    if (!x.alts?.length) return false;
    const { store } = this.ctx;
    let stays = false;
    try {
      stays = await this.dispose(j, { ...x, hash: null });
    } catch {
      stays = !D.isUsenet(x); // nevíme, jestli torrent zůstal → soubory mu nechat, smaže se při úklidu úlohy
    }
    // Torrent, který zůstává, už k dílu nepatří – úklid úlohy (cleanup) mu ale nesmí smazat soubory
    if (stays) x.oldTorrents = [...(x.oldTorrents || []), { tag: x.tag, dir: x.dir, title: x.title, indexerId: x.indexerId }];
    const was = srcLabel(x);
    x.oldTags = [...(x.oldTags || []), x.tag];
    x.swaps = (x.swaps || 0) + 1;
    // Starý torrent zůstává v qBittorrentu i se soubory → náhradní zdroj stahovat do vlastní složky
    if (stays) x.dir = `${x.dir.replace(/-s\d+$/, '')}-s${x.swaps}`;
    else if (x.dir) fs.rmSync(x.dir, { recursive: true, force: true });
    x.tag = `ujob-${j.id}-${j.parts.indexOf(x) + 1}-${x.swaps}`;
    x.history = [...(x.history || []), { title: x.title, indexer: x.indexer || null, reason }];
    for (const k of ['state', 'reason', 'hash', 'savePath', 'hashChecked', 'filesSelected', 'shareUnlimited', 'complete', 'attempted', 'released', 'lastProgressAt', 'lastLeft', 'lastStep', 'nzbId', 'destDir', 'pathMissingAt', 'keepDownload']) delete x[k];
    x.progress = 0;
    const notes = [];
    // Usenet: stejný release znovu nezkoušet, ani když za neúspěch nemůže (plný disk) – stahoval by se pořád dokola
    const ok = await this.grabPart(j.id, x, { itemKey: j.itemKey, notes, altsOnly: D.isUsenet(x) });
    if (!ok) {
      x.reason = I18N.t('merge.set.moreSources', { reason, errors: x.reason });
      return false;
    }
    j.lastProgressAt = Date.now();
    j.lastLeft = null;
    for (const n of notes) this.log(j, 'warn', n);
    this.log(j, 'info', I18N.t('merge.set.swapped', { eps: epLabel(x.episodes), was, src: srcLabel(x) }));
    store.save();
    return true;
  }

  // Sada torrentů epizod: stav všech torrentů najednou. Co se stáhne, hned se sloučí a naimportuje (dávka – process),
  // ostatní se mezitím stahují dál. Torrent, který se nestáhne (mrtvý, neobjevil se, chyba, bez videa), se vynechá
  // a pro jeho epizody se pak hledá dál (followUpMissing). Celá úloha selže, jen když se nestáhne vůbec nic.
  async checkSetDownload(j) {
    const st = this.st;
    const now = Date.now();
    let size = 0, left = 0, done = 0, seeds = Infinity, speed = 0, nzbSpeed = 0, paused = 0;
    const running = j.parts.filter((x) => !x.state);
    const mixed = new Set(running.map(D.protocolOf)).size > 1;
    const down = new Map(); // protokol → chyba klienta, který teď neodpovídá
    for (const x of running) {
      const client = this.donors(x);
      let r;
      try {
        if (down.has(client)) throw down.get(client);
        r = await client.track(x, {
          tag: x.tag, since: x.addedAt || j.grabbedAt, inSet: true,
          select: (files) => this.wantedFiles(j, files, x), knownBad: (y) => badDonorOf(this.ctx.store, null, y),
        });
      } catch (e) {
        // Sada z torrentů i Usenetu: výpadek jednoho klienta nesmí zastavit druhého. Donor za výpadek nemůže.
        if (!mixed || !isTransient(e)) throw e;
        down.set(client, e);
        if (x.lastProgressAt) x.lastProgressAt = now;
        continue;
      }
      if (x.hash || x.nzbId) x.lastProgressAt ||= now; // hodiny pro „bez pokroku“ běží každému zvlášť (i čekání na metadata)
      if (!r) continue;
      if (r.fail) {
        if (r.fail.keep) x.keepDownload = true;
        await this.dropPart(j, x, r.fail.reason, { blame: Boolean(r.fail.blame), into: r.fail.into, code: r.fail.code });
        continue;
      }
      x.progress = r.progress;
      size += r.size;
      left += r.left;
      if (D.isUsenet(x)) nzbSpeed = Math.max(nzbSpeed, r.speed); // NZBGet hlásí jen celkovou rychlost
      else speed += r.speed;
      if (r.seeds != null) seeds = Math.min(seeds, r.seeds);
      x.complete = r.complete;
      if (x.complete) done++;
      else if (r.paused) paused++; // člověk ho v klientu zastavil: úloha čeká a říká to
      // Čekání ve frontě klienta (limit souběžných stahování) není „bez pokroku“ – hodiny běží, až se rozjede
      this.noteProgress(x, r, now);
    }
    if (down.size && !j.parts.some((x) => !x.state && !down.has(this.donors(x)))) throw [...down.values()][0];
    speed += nzbSpeed;
    const live = j.parts.filter((x) => !x.state);
    const dropped = j.parts.filter((x) => x.state === 'failed' && !x.attempted).length;
    if (!live.length) {
      // Nic se už nestahuje: dokončit, co prošlo v dřívějších dávkách, jinak celá úloha selže
      if (j.parts.some((x) => x.attempted)) return this.endBatch(j, [], []);
      const last = j.parts.filter((x) => x.reason).at(-1);
      return this.fail(j, I18N.t(D.setKey('merge.set.noneDownloaded', j.parts), { last: last ? I18N.t('merge.set.noneDownloadedLast', { reason: last.reason }) : '' }),
        { retry: true, remember: false });
    }
    j.size = size;
    j.progress = size ? (size - left) / size : 0;
    j.timeleft = speed > 0 ? new Date(left / speed * 1000).toISOString().slice(11, 19) : null;
    const noSeeds = live.every(D.isUsenet);
    j.message = I18N.t(D.setKey('merge.set.progress', live), {
      done, total: live.length, alive: this.setAlive(noSeeds ? null : seeds === Infinity ? 0 : seeds), speed: (speed / 1024 ** 2).toFixed(1),
      dropped: (dropped ? I18N.t('merge.set.progressDropped', { count: dropped }) : '') + (paused ? I18N.t('merge.set.progressPaused', { count: paused }) : ''),
    });
    if (j.lastLeft == null || left < j.lastLeft - 5e6) {
      j.lastProgressAt = now;
      j.lastLeft = left;
    }
    if (done) {
      // Co se stáhlo, hned sloučit a naimportovat (dávka) – nečekat na ostatní torrenty
      j.state = 'ready';
      this.log(j, 'info', done === live.length
        ? I18N.t('merge.set.downloaded', { dropped: dropped ? I18N.t(D.setKey('merge.set.downloadedDropped', j.parts), { dropped, total: j.parts.length }) : '' })
        : I18N.t(D.setKey('merge.set.batchReady', live), { done, total: live.length }));
      return;
    }
    // Bez pokroku: torrent, který se stallHours nepohnul (mimo frontu qBittorrentu), je mrtvý – vynechat ho
    // (nastoupí záložní zdroj); ostatní se stahují dál
    const stuck = live.filter((x) => !x.complete && x.lastProgressAt && now - x.lastProgressAt > st.stallHours * 3600e3);
    if (stuck.length) {
      for (const x of stuck) {
        await this.dropPart(j, x, this.donors(x).stalled(x, st.stallHours, true), { code: 'torrent' });
      }
      if (j.parts.some((x) => !x.state)) return; // stahují se ostatní nebo nastoupily záložní zdroje
      if (j.parts.some((x) => x.attempted)) return this.endBatch(j, [], []);
      return this.fail(j, I18N.t(D.setKey('merge.set.stalledNone', j.parts), { hours: st.stallHours }), { retry: true, remember: false });
    }
  }

  // Vynechat jeden torrent sady: smazat ho, a když za to může (mrtvý, chyba, bez videa), zablokovat ho jako donor.
  // blame: false = torrent zmizel bez jeho viny (odebral ho někdo jiný). into = už známý vadný donor (stejný hash).
  async dropPart(j, x, reason, { blame = true, into = null, code = null } = {}) {
    const { store } = this.ctx;
    x.state = 'failed';
    x.reason = reason;
    // Usenet, a donor za to nemůže (není vidět složka, plný disk, smazáno ručně): celou sadu znovu sám nestahovat
    if (!blame && !into && D.isUsenet(x)) x.noRetry = true;
    let stays = false;
    try {
      stays = await this.dispose(j, { ...x, hash: null });
    } catch (e) {
      stays = !D.isUsenet(x); // torrent možná zůstal → soubory mu nechat (uklidí se s úlohou)
      store.log('warn', I18N.t('merge.deletePartFailed', { label: j.label, title: x.title, error: e.message }));
    }
    if (x.dir && !stays) fs.rmSync(x.dir, { recursive: true, force: true });
    if (blame || into) store.s.ignoredGuids[x.guid] = Date.now();
    if (into) rememberBadDonor(store, this.partJob(j, x), into.reason, { into });
    else if (blame) rememberBadDonor(store, { ...this.partJob(j, x), finishedAt: Date.now() }, reason, { code });
    this.log(j, 'warn', reason);
    if (await this.swapPart(j, x, reason)) return;
    const rest = j.parts.filter((p) => !p.state).length;
    this.log(j, 'warn', I18N.t('merge.set.dropped', { eps: epLabel(x.episodes), rest: rest ? I18N.t(D.setKey('merge.set.droppedRest', j.parts), { count: rest }) : '' }));
    store.save();
  }

  // Torrent ze sady jako samostatný "donor" pro paměť nevhodných donorů (badDonors)
  partJob(j, x) {
    return { id: j.id, itemKey: j.itemKey, label: j.label, title: x.title, guid: x.guid, hash: x.hash, candidate: x, finishedAt: j.finishedAt };
  }

  async checkDownload(j) {
    if (j.parts) return this.checkSetDownload(j);
    const st = this.st;
    const now = Date.now();
    const client = this.donors(j);
    const r = await client.track(j, {
      tag: `ujob-${j.id}`, since: j.grabbedAt, inSet: false,
      select: (files) => this.wantedFiles(j, files), knownBad: (y) => badDonorOf(this.ctx.store, null, y),
    });
    if (!r) return;
    if (r.fail) {
      const { reason, blame = false, code = null, into = null, keep = false } = r.fail;
      if (keep) j.keepDownload = true;
      if (into) rememberBadDonor(this.ctx.store, j, into.reason, { into });
      return this.fail(j, reason, { retry: Boolean(blame || into), remember: blame && !into, memo: code ? { code } : null });
    }
    j.size = r.size;
    j.progress = r.progress;
    j.timeleft = r.eta ? new Date(r.eta * 1000).toISOString().slice(11, 19) : null;
    j.message = r.text;
    this.noteProgress(j, r, now);
    if (r.complete) {
      j.state = 'ready';
      this.log(j, 'info', I18N.t('merge.donorDone'));
      return;
    }
    if (now - j.lastProgressAt > st.stallHours * 3600e3) {
      return this.fail(j, client.stalled(j, st.stallHours, false), { retry: true, memo: { code: 'torrent' } });
    }
  }

  // Pokrok donoru (x = úloha nebo díl sady): ubylo stahovat, NZBGet se posunul v opravě či rozbalování, nebo se čeká ve frontě
  // (přibylo = magnet dostal metadata: bez nich „zbývá“ 0 a od té nuly by se pokrok už nikdy nepoznal)
  noteProgress(x, r, now) {
    if (r.waiting || x.lastLeft == null || r.left < x.lastLeft - 5e6 || r.left > x.lastLeft || (r.step && r.step !== x.lastStep)) {
      x.lastProgressAt = now;
      x.lastLeft = r.left;
    }
    if (r.step) x.lastStep = r.step;
  }

  // Sada epizod se zpracovává po dávkách: hned jak se stáhne některý torrent, jeho epizody se sloučí
  // a naimportují; ostatní torrenty se mezitím stahují dál (checkImport pak úlohu vrátí do stahování).
  async process(j) {
    const st = this.st;
    j.state = 'processing';
    this.ctx.store.save();
    const batch = j.parts ? j.parts.filter((x) => !x.state && x.complete) : null;
    const prior = j.doneResults || [];
    let targets = await this.targets(j);
    if (batch) {
      // (se stavem: dávka, kterou přerušil restart nebo výpadek, se zpracuje znovu – není „dřívější“)
      const earlier = new Set(j.parts.filter((x) => x.attempted && x.state).flatMap((x) => x.episodes || []));
      for (const x of batch) x.attempted = true;
      const last = !j.parts.some((x) => !x.state && !x.attempted); // po téhle dávce už se nic nestahuje
      const eps = new Set(batch.flatMap((x) => x.episodes || []));
      // Epizody z dřívějších dávek přeskočit; epizody bez torrentu (vynechané) ohlásit až v poslední dávce
      targets = targets.filter((t) => !t.episodeNumbers.some((e) => earlier.has(e)) && (last || t.episodeNumbers.some((e) => eps.has(e))));
      if (!targets.length) return this.endBatch(j, batch, []);
    }
    if (!targets.length) {
      await this.cleanup(j, { deleteTorrent: st.mergeDeleteDonor });
      j.active = false;
      j.state = 'done';
      j.finishedAt = Date.now();
      this.log(j, 'info', I18N.t('merge.alreadyHas', { lang: L.label(j.need) }));
      return;
    }
    const donors = [];
    for (const x of batch || [j]) {
      try {
        donors.push(...await this.donorFiles(j, x, batch ? x : null));
      } catch (e) {
        if (e.keepDownload) x.keepDownload = true; // složka NZBGetu zmizela z dohledu – stažené soubory nechat být
        throw e;
      }
    }
    if (!donors.length && batch) {
      for (const x of batch) await this.dropPart(j, x, I18N.t(D.isUsenet(x) ? 'merge.nzb.noVideo' : 'merge.set.noVideo', { title: x.title }));
      return this.endBatch(j, batch, []);
    }
    if (!donors.length) return this.fail(j, I18N.t('merge.donorNoVideo'), { retry: true });

    // Místo na disku: výsledek je zhruba velikost stávajícího souboru + zvuková stopa (+ případně přepočtená stopa)
    const need = targets.reduce((s, t) => s + (fs.existsSync(t.path) ? fs.statSync(t.path).size : 0), 0) * 1.1 + 2 * 1024 ** 3;
    // Staging úlohy (j.dir = <staging>/<id>); starší úlohy bez dir → staging aplikace položky
    const jobStaging = j.dir ? path.dirname(j.dir) : stagingFor(st, j.app);
    const sfs = fs.statfsSync(jobStaging);
    if (sfs.bavail * sfs.bsize < need) return this.fail(j, I18N.t('common.lowDisk', { gb: (need / 1024 ** 3).toFixed(1) }));

    const results = [];
    for (const t of targets) {
      const donor = j.app === 'radarr'
        ? donors.reduce((a, b) => (b.size > a.size ? b : a))
        : donors.find((d) => d.ep && (d.ep.s == null || d.ep.s === j.season) && t.episodeNumbers.includes(d.ep.e));
      const name = path.basename(t.path);
      if (!donor) {
        const dropped = j.parts?.find((x) => x.state === 'failed' && x.episodes?.some((e) => t.episodeNumbers.includes(e)));
        // Díl dávky, který tu epizodu měl přinést a nemá ji: může za to on (zablokovat ho, zkusit jeho záložní zdroj)
        const own = batch?.find((x) => x.episodes?.some((e) => t.episodeNumbers.includes(e)));
        results.push(dropped
          ? { ok: false, target: name, reason: I18N.t('merge.droppedResult', { reason: dropped.reason }), donor: true, dropped: true, code: 'torrent' }
          : { ok: false, ...(own ? { part: j.parts.indexOf(own) } : {}), target: name, reason: I18N.t('merge.episodeMissing'), donor: true, code: 'episode' });
        continue;
      }
      const part = donor.part ? j.parts.indexOf(donor.part) : undefined;
      try {
        results.push({ ok: true, part, ...(await this.mergeOne(j, t, donor.path, donor.part)) });
      } catch (e) {
        if (isTransient(e)) throw e; // výpadek Radarru/Sonarru není chyba donoru – tick() to zkusí znovu
        results.push({ ok: false, part, target: name, reason: e.message, donor: Boolean(e.donor), mismatch: Boolean(e.mismatch), code: e.code || null, lengthMin: e.lengthMin ?? null });
      }
      j.results = mergeResults(prior, results);
      j.message = I18N.t('common.processed', { done: results.length, total: targets.length });
      this.ctx.store.save();
    }
    j.results = mergeResults(prior, results);
    const ok = results.filter((r) => r.ok && !r.skipped);
    if (batch && !ok.length) return this.endBatch(j, batch, results);
    if (!ok.length && results.every((r) => r.skipped)) {
      // Stopa v souboru už je (jen ji Radarr/Sonarr neuvádí) – není co dělat, donor nezahazovat jako špatný
      await this.cleanup(j, { deleteTorrent: st.mergeDeleteDonor });
      j.active = false;
      j.state = 'done';
      j.finishedAt = Date.now();
      j.result = { tier: j.candidate?.extraLang ? j.prev.tier : 3, audio: I18N.t('merge.result.trackPresent'), quality: j.prev.quality };
      this.log(j, 'info', I18N.t('merge.alreadyContains', { lang: L.label(j.need) }));
      return;
    }
    if (!ok.length) {
      const why = [...new Set(results.map((r) => r.reason))].join('; ');
      // Zablokovat donor a zkusit jiný jen tehdy, když za všechno může donor – ne při místní chybě
      const retry = results.every((r) => r.ok || r.donor);
      const mismatch = results.every((r) => r.ok || r.mismatch);
      return this.fail(j, I18N.t('merge.nothingMerged', { why }), { retry, mismatch, remember: retry, memo: { reason: why, ...failureCode(results) } });
    }

    // Záloha původních souborů (hardlink = nezabírá místo navíc; jinak kopie). Bez zálohy se neimportuje.
    j.backupDir = path.join(jobStaging, 'backup', j.id);
    j.beside = [];
    for (const r of ok) {
      try {
        if (await backupOriginal(r.path, j.backupDir) === 'kopie') r.backup = 'kopie';
        j.beside.push(Sidecars.keep(r.path, j.backupDir, r));
      } catch (e) {
        j.backupUntil ||= Date.now() + 86400e3; // u sady tam už můžou být originály z dřívější dávky s delší lhůtou
        return this.fail(j, I18N.t('common.backupAbort', { error: e.message }));
      }
    }
    const client = this.client(j.app);
    const files2 = ok.map((r) => {
      const base = { path: r.out, quality: r.quality, languages: r.languages, releaseGroup: r.releaseGroup || '', indexerFlags: 0 };
      return j.app === 'radarr'
        ? { ...base, movieId: j.arrId }
        : { ...base, seriesId: j.arrId, episodeIds: r.episodeIds, releaseType: 'singleEpisode' };
    });
    // Stav "importing" ještě před odesláním (jako u opravy synchronizace): když odpověď nedorazí (timeout),
    // import možná proběhl – sloučené soubory se nesmí smazat ani znovu vyrobit a záloha musí vydržet
    j.state = 'importing';
    j.importAt = Date.now();
    j.importedFileIds = ok.map((r) => r.fileId);
    j.backupUntil = Date.now() + Math.max(this.st.keepBackupDays, 30) * 86400e3; // zkrátí se po úspěšném importu
    if (batch) {
      j.doneResults = mergeResults(prior, results);
      this.markBatch(j, batch, results);
    }
    this.ctx.store.save();
    try {
      await client.command({ name: 'ManualImport', importMode: 'move', files: files2 });
    } catch (e) {
      if (e.status && e.status < 500) { // jasné odmítnutí → nic se nestalo
        j.state = 'processing';
        if (batch) { j.doneResults = prior; for (const x of batch) { delete x.state; delete x.reason; delete x.attempted; } }
        throw e;
      }
      j.message = I18N.t('merge.importNoReply', { error: e.message });
    }
    const failed = results.filter((r) => !r.ok);
    // Zbylé epizody z tohohle donoru stejně neprojdou – nestahovat ho pro ně znovu (jen když za to může donor)
    const donorFailed = failed.filter((r) => r.donor);
    if (donorFailed.length && j.parts) this.rememberFailedParts(j, donorFailed, { mismatch: true });
    else if (donorFailed.length) rememberBadDonor(this.ctx.store, j, partialReason(donorFailed, results.length), failureCode(donorFailed));
    if (batch) await this.swapFailed(j, batch, results);
    const waiting = j.parts ? j.parts.filter((x) => !x.state).length : 0;
    this.log(j, 'info', I18N.t('merge.merged', {
      done: ok.length, total: targets.length,
      failed: failed.length ? I18N.t('merge.mergedFailed', { list: failed.map((r) => `${r.target} – ${r.reason}`).join('; ') }) : '',
      waiting: waiting ? I18N.t(D.setKey('merge.mergedWaiting', j.parts), { count: waiting }) : '',
    }));
  }

  // Videa staženého donoru: [{ path, size, ep, part }]. Soubory z Usenetu mívají zašifrované názvy: u filmu platí
  // největší video, u dílu sady to, co má v názvu jeho epizodu, jinak největší.
  async donorFiles(j, x, part) {
    const files = (await this.donors(x).files(x)).filter(isDonorVideo);
    if (!D.isUsenet(x)) return files.map((f) => ({ path: f.path, size: f.size, ep: part ? Merger.partEpisode(part, f.name, j.season) : parseEpisode(f.name), ...(part ? { part } : {}) }));
    const named = files.map((f) => ({ path: f.path, size: f.size, ep: parseEpisode(f.name) || parseEpisode(path.dirname(f.name)), ...(part ? { part } : {}) }));
    if (!part || !named.length) return named;
    const own = named.filter((f) => f.ep && (f.ep.s == null || f.ep.s === j.season) && part.episodes.includes(f.ep.e));
    if (own.length) return own;
    return [{ ...named.reduce((a, b) => (b.size > a.size ? b : a)), ep: { s: j.season, e: part.episodes[0] } }];
  }

  // Výsledek dávky sady na jednotlivých torrentech: neprošla žádná jeho epizoda → failed, jinak processed
  markBatch(j, batch, results) {
    for (const x of batch) {
      if (x.state || !x.attempted) continue; // vynechaný (dropPart), nebo už jeho záložní zdroj, který se teprve stahuje
      const mine = results.filter((r) => r.part === j.parts.indexOf(x));
      if (mine.length && mine.every((r) => !r.ok)) {
        x.state = 'failed';
        x.reason = [...new Set(mine.map((r) => r.reason))].join('; ');
      } else x.state = 'processed';
    }
  }

  // Dávka sady skončila bez importu (nic se nesloučilo nebo nebylo co). Stahují se ještě další torrenty → stahovat
  // dál; jinak dokončit (něco se naimportovalo v dřívější dávce), případně celá úloha selže.
  async endBatch(j, batch, results) {
    const st = this.st;
    j.doneResults = mergeResults(j.doneResults || [], results);
    j.results = j.doneResults;
    this.markBatch(j, batch, results);
    const donorFailed = results.filter((r) => !r.ok && r.donor && r.part != null);
    if (donorFailed.length) this.rememberFailedParts(j, donorFailed);
    if (st.mergeDeleteDonor) await this.releaseParts(j, batch.filter((x) => x.state === 'processed'));
    await this.swapFailed(j, batch, results);
    if (j.parts.some((x) => !x.state)) return this.resumeDownload(j);
    const all = j.doneResults;
    if (all.some((r) => r.ok)) return this.finishBatches(j);
    if (!all.length) {
      // Žádný díl neprošel (bez videa, bez záložního zdroje): to není „stopu už má“
      const lost = j.parts.filter((x) => x.state === 'failed').at(-1);
      if (lost && !j.parts.some((x) => x.state === 'processed')) return this.fail(j, lost.reason, { remember: false });
      await this.cleanup(j, { deleteTorrent: st.mergeDeleteDonor });
      j.active = false;
      j.state = 'done';
      j.finishedAt = Date.now();
      this.log(j, 'info', I18N.t('merge.alreadyHas', { lang: L.label(j.need) }));
      return;
    }
    const failed = all.filter((r) => !r.ok);
    const why = [...new Set(failed.map((r) => r.reason))].join('; ');
    return this.fail(j, I18N.t('merge.nothingMerged', { why }),
      { retry: failed.every((r) => r.donor), mismatch: failed.every((r) => r.mismatch), remember: false });
  }

  // Díly dávky, se kterými sloučení neprošlo kvůli donoru (nesedí, chybí stopa): zkusit jejich záložní zdroj
  async swapFailed(j, batch, results) {
    for (const x of batch) {
      if (x.state !== 'failed') continue;
      const mine = results.filter((r) => r.part === j.parts.indexOf(x));
      if (mine.length && mine.every((r) => !r.ok && r.donor)) await this.swapPart(j, x, x.reason);
    }
  }

  // Zpátky ke stahování zbylých torrentů sady (po dávce)
  resumeDownload(j) {
    j.state = 'downloading';
    j.lastProgressAt = Date.now();
    j.lastLeft = null;
    j.message = I18N.t(D.setKey('merge.set.stillDownloading', j.parts), { count: j.parts.filter((x) => !x.state).length });
  }

  // Všechny dávky za sebou: dokončit přes checkImport (obnoví položku, uklidí, ohlásí, hledá zbylé epizody)
  finishBatches(j) {
    j.state = 'importing';
    j.importAt = Date.now();
    j.importedFileIds = [];
  }

  // Smazat z qBittorrentu torrenty sady, které už jsou zpracované (jejich zvuk je v knihovně)
  async releaseParts(j, parts) {
    for (const x of parts) {
      let stays = false;
      try {
        stays = await this.dispose(j, { ...x, hash: null });
      } catch (e) {
        stays = !D.isUsenet(x); // torrent možná zůstal → soubory mu nechat
        this.ctx.store.log('warn', I18N.t('merge.deletePartFailed', { label: j.label, title: x.title, error: e.message }));
      }
      if (x.dir && !stays) fs.rmSync(x.dir, { recursive: true, force: true });
    }
  }

  async mergeOne(j, t, donorPath, part = null) {
    const st = this.st;
    const need = j.need;
    // Referenční stopa pro zarovnání: u primárního jazyka druhý a naopak; u dalšího dabingu nejlíp originál
    const other = need === L.primary() ? L.secondary() : need === L.secondary() ? L.primary() : (L.secondary() || L.primary());
    assertReplaceable(t.path);
    const [tp, dp] = await Promise.all([A.probe(t.path), A.probe(donorPath)]);
    const name = path.basename(t.path);
    // Stávající stopy bez značky nebo se špatnou značkou: jazyk podle poslechu (a ve výsledku je podle něj i označíme)
    const heard = speechLangs(this.ctx.store.s.items[j.itemKey]?.langCheck, t.fileId, tp.audio);
    const tagged = tp.audio; // stopy, jak je vidí ffprobe (se značkami ze souboru) – pro spárování s mkvmerge
    const relabel = [];
    tp.audio = tp.audio.map((a, i) => {
      const l = heard[i];
      if (!l || !LANGS.get(l) || (l === a.lang && a.from === 'tag')) return a;
      relabel.push({ audioIndex: a.audioIndex, lang: l, was: a.from === 'tag' ? a.lang : null });
      return { ...a, lang: l, from: 'poslech' };
    });
    if (!j.alt && tp.audio.some((a) => a.lang === need)) return { skipped: true, target: name, reason: I18N.t('merge.hasTrack') };

    // Jazyk podle skutečných zvukových stop donoru
    let track = dp.audio.find((a) => a.lang === need && a.from === 'tag') || dp.audio.find((a) => a.lang === need);
    const notes = relabel.map((r) => (r.was
      ? I18N.t('merge.relabel.tagged', { n: r.audioIndex + 1, was: L.label(r.was), lang: L.label(r.lang) })
      : I18N.t('merge.relabel.untagged', { n: r.audioIndex + 1, lang: L.label(r.lang) })));
    if (!track) {
      const c = part || j.candidate;
      if (dp.audio.length === 1 && !dp.audio[0].lang && c && !(c.dualDonor)) {
        track = dp.audio[0];
        notes.push(I18N.t('merge.donorUntagged'));
      } else {
        throw donorError(I18N.t('merge.donorLacks', { lang: L.label(need), tracks: dp.audio.map((a) => a.lang || '?').join(', ') || I18N.t('common.none') }), { code: 'track' });
      }
    }
    const ref = tp.audio.find((a) => a.lang === other && a.default) || tp.audio.find((a) => a.lang === other) || tp.audio.find((a) => a.default) || tp.audio[0];
    if (!ref) throw new Error(I18N.t('merge.noAudio'));

    // Rychlost donoru: jiná fps samy o sobě nevadí (zvuk je časový), vadí jen jiná rychlost obsahu (PAL 25 fps
    // z 23,976 fps filmu je o 4,3 % rychlejší). Takový zvuk se přepočítá na tempo stávajícího souboru.
    // Hlavička MKV bývá zaokrouhlená na ms (23,810 místo 23,976) → fps podle časových značek snímků.
    const [tf, df] = await Promise.all([A.measureFps(tp).catch(() => 0), A.measureFps(dp).catch(() => 0)]);
    const fps = { target: tf || tp.video?.fps || 0, donor: df || dp.video?.fps || 0 };
    const speeds = A.speedCandidates({ targetFps: fps.target, donorFps: fps.donor, targetDur: tp.duration, donorDur: dp.duration });
    const work = path.join(j.dir, 'work', String(t.fileId ?? 'f'));
    try {
      const found = await this.findSync(j, { tp, dp, ref, track, need, speeds, fps, work });
      const { sync, via, direct, speed } = found;
      if (speed !== 1) notes.unshift(retimeNote(speed, fps, found.pitch));

      // Sloučení
      const outDir = path.join(j.dir, 'out');
      fs.mkdirSync(outDir, { recursive: true });
      const out = path.join(outDir, name.replace(/\.[^.]+$/, '') + '.mkv');
      try {
        const res = await this.mkvMerge(j, { t, tp, tagged, donorPath: found.src.p.file, track: found.src.track, ref, relabel, sync, out, name, need, via, direct, notes, donorTitle: track.title });
        return speed === 1 ? res : { ...res, retimed: { speed, fromFps: fps.donor, toFps: fps.target, pitch: found.pitch?.raised ? 'restore' : 'keep', codec: found.src.codec } };
      } catch (e) {
        fs.rmSync(out, { force: true }); // nepovedený výstup nenechávat v out/ (import by ho počítal, zabírá místo)
        throw e;
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /**
   * Synchronizace donoru proti stávajícímu souboru, postupně pro každou rychlost ze `speeds` (1 = beze změny,
   * jinak se stopa napřed přepočítá na tempo stávajícího souboru). Když posun v průběhu filmu rovnoměrně
   * narůstá (24 vs 23,976 fps), zkusí se i rychlost odvozená z toho nárůstu.
   * Vrací { sync, via, speed, src: { p, track, codec }, pitch }; když nesedí nic, vyhodí chybu donoru.
   */
  async findSync(j, { tp, dp, ref, track, need, speeds, fps, work }) {
    const st = this.st;
    const T = (p, a) => ({ file: p.file, duration: p.duration, startTime: p.startTime, stream: a.index });
    const opts = { maxOffsetSec: st.mergeMaxOffsetSec };
    const dRef = dp.audio.find((a) => a !== track && a.lang && a.lang === ref.lang);
    const cache = new Map();
    // Stopa donoru v požadované rychlosti (a výšce): u 1 přímo z donoru, jinak přepočtená do work/
    const source = async (a, speed, pitch = 'keep') => {
      if (speed === 1) return { p: dp, track: a };
      const key = `${a.index}:${speed}:${pitch}`;
      if (!cache.has(key)) {
        fs.mkdirSync(work, { recursive: true });
        const out = path.join(work, `${a.index}-${pitch}.mka`);
        this.log(j, 'info', I18N.t(pitch === 'restore' ? 'merge.retiming.pitch' : 'merge.retiming', { lang: L.label(a.lang), speed: speedText(speed, fps) }));
        const enc = await A.retime({ file: dp.file, audio: a }, speed, out, { pitch, lang: a.lang && LANGS.get(a.lang) ? LANGS.tagOf(a.lang) : null });
        const p = await A.probe(out);
        if (!p.audio[0]) throw new Error(I18N.t('merge.retimedNoAudio'));
        cache.set(key, { p, track: { ...p.audio[0], lang: a.lang, from: a.from }, codec: enc.codec });
      }
      return cache.get(key);
    };

    const tried = [];
    let lengthDiff = null;
    for (let k = 0; k < speeds.length; k++) {
      const speed = speeds[k];
      // Délka po přepočtu: víc než 10 min rozdíl = jiná verze filmu (jiný střih), ne jiná rychlost
      const diff = Math.abs(tp.duration - dp.duration * speed);
      if (diff > 10 * 60) { lengthDiff ??= diff; continue; }
      const src = await source(track, speed);
      let sync = await A.checkSync(T(tp, ref), T(src.p, src.track), opts);
      let via = I18N.t('merge.via.direct', { lang: L.label(need), ref: L.label(ref.lang) });
      let direct = true;
      const measured = [sync];
      if (!sync.ok && dRef) {
        // Dabing se od originálu může lišit víc, než korelace snese – zkusit to přes stejný jazyk v donoru
        const rsrc = await source(dRef, speed);
        const s2 = await A.checkSync(T(tp, ref), T(rsrc.p, rsrc.track), opts);
        const s3 = s2.ok ? await A.checkSync(T(rsrc.p, rsrc.track), T(src.p, src.track), { maxOffsetSec: 5 }) : null;
        if (s2.ok && s3?.ok) {
          sync = { ...s2, offsetMs: s2.offsetMs + s3.offsetMs };
          via = I18N.t('merge.via.donorRef', { ref: L.label(ref.lang) });
          direct = false;
        }
        measured.push(s2);
      }
      if (sync.ok) {
        // PAL zrychlení bez korekce zvedne i výšku hlasů – pak přepočítat i ji (u 24 vs 23,976 je rozdíl neslyšitelný)
        let pitch = null;
        let out = src;
        if (Math.abs(speed - 1) > 0.02) {
          pitch = await A.pitchCheck(T(tp, ref), T(src.p, src.track), { offsetMs: sync.offsetMs, speed, times: A.reliableTimes(sync) })
            .catch((e) => ({ raised: null, error: e.message }));
          if (pitch.raised) out = await source(track, speed, 'restore');
        }
        return { sync, via, direct, speed, src: out, pitch };
      }
      tried.push(speeds.length > 1 ? `${speed === 1 ? I18N.t('merge.tempoKept') : I18N.t('merge.tempoAfter', { speed: speedText(speed, fps) })}: ${sync.reason}` : sync.reason);
      const drift = speed === 1 && measured.map((m) => A.driftSpeed(m.anchors)).find(Boolean);
      if (drift && !speeds.includes(drift)) speeds.push(drift);
    }
    if (!tried.length && lengthDiff != null) {
      const min = Math.round(lengthDiff / 60);
      throw donorError(I18N.t('merge.lengthDiffers', { min }), { mismatch: true, code: 'length', lengthMin: min });
    }
    throw donorError(I18N.t('merge.syncFailed', { reason: tried.join('; ') }), { mismatch: true, code: 'sync' });
  }

  // A dub that goes on after the picture (other credits, the next programme) would make the whole file longer: players
  // show the wrong length and a black end. Cut the track there first; the rest of the arguments stay the same.
  async trimDonor(args, { tp, sync, donorPath, dTid, track, work }) {
    const donor = await A.probe(donorPath);
    const length = donor.audio.find((a) => a.index === track.index)?.duration || donor.duration;
    const end = tp.duration - sync.offsetMs / 1000;
    if (!(tp.duration > 0) || !(length > end + TRIM_FROM_S)) return args;
    const t = new Date(Math.round(end * 1000)).toISOString().slice(11, 23);
    await A.run('mkvmerge', ['-o', work, '--no-video', '--no-subtitles', '--no-chapters', '--no-attachments', '--no-buttons', '--no-global-tags',
      '--audio-tracks', String(dTid), '--split', `parts:00:00:00-${t}`, donorPath], { timeoutMs: 60 * 60e3, okCodes: [0, 1] });
    const own = args.slice(args.indexOf('--no-video'), -1);
    return [...args.slice(0, args.indexOf('--no-video')), ...own.map((x, i) => {
      if (own[i - 1] === '--audio-tracks') return '0';
      return ['--sync', '--language', '--track-name', '--default-track-flag'].includes(own[i - 1]) ? x.replace(/^\d+:/, '0:') : x;
    }), work];
  }

  // mkvmerge a kontrola výsledku (mergeOne)
  async mkvMerge(j, { t, tp, tagged, donorPath, track, ref, relabel, sync, out, name, need, via, direct, notes, donorTitle = '' }) {
    const st = this.st;
    const T = (p, a) => ({ file: p.file, duration: p.duration, startTime: p.startTime, stream: a.index });
    const [tj, dj] = await Promise.all([A.run('mkvmerge', ['-J', t.path]), A.run('mkvmerge', ['-J', donorPath])]).then((x) => x.map(JSON.parse));
    const tAudio = (tj.tracks || []).filter((x) => x.type === 'audio');
    const dTid = mkvAudioId(dj, track);
    // Ve výsledku jsou napřed stopy stávajícího souboru v pořadí mkvmerge (to se od ffprobe může lišit)
    const refTid = mkvAudioId(tj, ref);
    const refPos = refTid == null ? ref.audioIndex : tAudio.findIndex((x) => x.id === refTid);
    if (dTid == null) throw new Error(I18N.t('merge.mkvNoDonorTrack'));
    // Alternativní stopa nikdy nebere stávající stopě výchozí příznak a nechává si název z donoru
    // (bývá v něm, o jaký překlad jde) – jinak by šly dvě stopy téhož jazyka těžko rozeznat
    const makeDefault = !j.alt && need === L.primary() && st.mergePrimaryDefault;
    const keptName = j.alt ? String(donorTitle || '').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const args = ['-o', out, '--enable-legacy-font-mime-types']; // jinak font/ttf, který ffmpeg nepozná
    if (makeDefault) for (const a of tAudio) args.push('--default-track-flag', `${a.id}:0`);
    for (const r of relabel) {
      const tid = mkvAudioId(tj, tagged[r.audioIndex]);
      if (tid == null) throw new Error(I18N.t('merge.mkvNoTargetTrack'));
      args.push('--language', `${tid}:${LANGS.tagOf(r.lang)}`);
    }
    args.push(t.path,
      '--no-video', '--no-subtitles', '--no-chapters', '--no-attachments', '--no-buttons', '--no-global-tags', '--no-track-tags',
      '--audio-tracks', String(dTid),
      '--sync', `${dTid}:${sync.offsetMs}`,
      '--language', `${dTid}:${LANGS.tagOf(need)}`,
      '--track-name', `${dTid}:${keptName || trackName(need)}${st.mergeCredit ? ' (By: Updaterr)' : ''}`,
      '--default-track-flag', `${dTid}:${makeDefault ? 1 : 0}`,
      donorPath);
    // A track that could not be cut is merged whole: a longer file does less harm than no dub
    const trimmed = await this.trimDonor(args, { tp, sync, donorPath, dTid, track, work: `${out}.dub.mka` }).catch((e) => {
      this.log(j, 'warn', I18N.t('merge.trimFailed', { error: e.message }));
      return args;
    });
    try {
      await A.run('mkvmerge', trimmed, { timeoutMs: 60 * 60e3, okCodes: [0, 1] });
    } finally {
      fs.rmSync(`${out}.dub.mka`, { force: true });
    }

    // Kontrola výsledku: video, délka, oba jazyky a znovu synchronizace přímo ve výsledném souboru
    const op = await A.probe(out);
    if (!op.video) throw new Error(I18N.t('merge.resultNoVideo'));
    // Kratší výsledek = něco se ztratilo. Delší je v pořádku (donor má třeba delší titulky na konci).
    if (op.duration < tp.duration - 2) throw new Error(I18N.t('merge.resultShorter', { out: op.duration.toFixed(0), orig: tp.duration.toFixed(0) }));
    // Nová stopa je ve výsledku poslední; u alternativní stopy jich v tom jazyce musí být víc než předtím
    const inLang = op.audio.filter((a) => a.lang === need);
    const oNew = inLang[inLang.length - 1];
    const oRef = op.audio[refPos];
    if (!oNew || !oRef || (j.alt && inLang.length <= tp.audio.filter((a) => a.lang === need).length)) throw new Error(I18N.t('merge.resultNoTrack'));
    // Ověřit v místech, kde měření před sloučením vyšlo spolehlivě (jinak tiché scény shodí i dobrý výsledek)
    const verify = await A.checkSync(T(op, oRef), T(op, oNew), A.verifyOpts(sync, { maxOffsetSec: 5, anchors: 6, minValid: 4 }));
    if (!verify.ok || Math.abs(verify.offsetMs) > 80) {
      throw donorError(I18N.t('merge.verifyFailed', { reason: verify.reason || verify.offsetMs + ' ms' }), { mismatch: true, code: 'verify' });
    }
    const langs = await this.client(j.app).languageObjs(op.audio.map((a) => a.lang).filter((l) => LANGS.get(l)));
    return {
      target: name, out, outSize: op.size, offsetMs: sync.offsetMs, via, direct, matched: sync.matched, verifyMs: verify.offsetMs, langNote: notes.join(' · ') || null,
      fileId: t.fileId, episodeIds: t.episodeIds, quality: t.quality, releaseGroup: t.releaseGroup, sceneName: t.sceneName, path: t.path, languages: langs,
      added: { lang: need, codec: oNew.codec, channels: oNew.channels },
    };
  }

  async checkImport(j) {
    const { store, notify } = this.ctx;
    const now = Date.now();
    const item0 = store.s.items[j.itemKey];
    const cur = item0 ? await refreshItem(this.ctx, item0) : null;
    const replaced = cur && j.importedFileIds.every((id) => !cur.fileIds.includes(id)) && !await this.stillMoving(j, now);
    if (replaced && (cur.mediaInfoKnown || now - j.importAt > 15 * 60e3)) {
      if (!await Sidecars.putBack(this.ctx, j, this.client(j.app), now)) return;
      const { mediaInfoKnown, ...current } = cur;
      const item = store.s.items[j.itemKey] || item0;
      item.current = current;
      item.lastSearchedAt = new Date().toISOString();
      if (j.parts?.some((x) => !x.state)) {
        // Dávka sady je v knihovně, ostatní torrenty se ještě stahují
        const batchEps = j.parts.filter((x) => x.state === 'processed' && !x.released);
        if (this.st.mergeDeleteDonor) await this.releaseParts(j, batchEps);
        for (const x of batchEps) x.released = true;
        fs.rmSync(path.join(j.dir, 'out'), { recursive: true, force: true });
        this.log(j, 'info', I18N.t(D.setKey('merge.set.batchImported', j.parts), { count: j.importedFileIds.length, eps: epLabel(batchEps.flatMap((x) => x.episodes || [])) }));
        return this.resumeDownload(j);
      }
      j.result = { tier: cur.tier, audio: cur.audio, quality: cur.quality };
      // Další dabing úroveň nemění – u něj se hlídá jen to, jestli stopa ve výsledku opravdu je
      // Alternativní stopa: výsledek ověřilo už sloučení (počet stop v jazyce), z přehledu Radarru/Sonarru to poznat nejde
      const lacking = j.alt ? false : j.candidate?.extraLang ? (cur.extraMissing || []).includes(j.need) : cur.tier < 3 && j.app === 'radarr';
      if (j.alt) clearAlt(item, j.need); // přání je splněné – dál se pro ten jazyk nehledá
      if (lacking) j.warning = I18N.t('merge.warn.afterImport', { app: j.app, audio: cur.audio });
      await this.cleanup(j, { deleteTorrent: this.st.mergeDeleteDonor });
      j.active = false;
      j.state = 'done';
      j.finishedAt = now;
      j.progress = 1;
      j.backupUntil = now + this.st.keepBackupDays * 86400e3;
      const offs = (j.results || []).filter((r) => r.ok && !r.skipped).map((r) => `${r.offsetMs > 0 ? '+' : ''}${r.offsetMs} ms`);
      this.log(j, 'info', I18N.t('merge.done', {
        from: L.tierLabel(j.prev.tier), to: L.tierLabel(cur.tier), audio: cur.audio, offsets: [...new Set(offs)].join(', '),
        count: this.st.keepBackupDays, dir: j.backupDir,
      }));
      notify.download(j, 'done').catch(() => {});
      if (j.parts?.some((x) => x.state === 'failed')) await this.followUpMissing(j);
      return;
    }
    if (now - j.importAt > 20 * 60e3) {
      const outDir = path.join(j.dir, 'out');
      const left = fs.existsSync(outDir) ? fs.readdirSync(outDir).length : 0;
      const moved = (j.importedFileIds?.length || 0) - left;
      j.active = false;
      j.state = 'blocked';
      j.finishedAt = now;
      j.backupUntil = now + Math.max(this.st.keepBackupDays, 30) * 86400e3;
      this.log(j, 'warn', I18N.t('merge.importFailed', {
        moved: moved > 0 ? I18N.t('merge.importFailedPartial', { moved, total: j.importedFileIds.length }) : '', outDir, dir: j.backupDir,
      }));
      notify.download(j, 'blocked').catch(() => {});
    }
  }

  // Sonarr napřed zahodí záznam starého souboru, pak nový soubor přesune (z jiného disku kopíruje i minuty) a teprve
  // potom ho zapíše. Mezitím staré id v seznamu není, ale import neskončil: epizoda je bez souboru. Radarr takhle
  // vypadat nemůže (film bez souboru = čeká se dál). Vrací true, dokud se má čekat.
  async stillMoving(j, now) {
    if (j.app !== 'sonarr' || !j.importedFileIds.length) return false;
    const eps = await this.ctx.sonarr.get('/episode', { seriesId: j.arrId });
    const fresh = (e) => e.episodeFileId && !j.importedFileIds.includes(e.episodeFileId);
    const open = (j.results || []).filter((r) => r.ok && !r.skipped && j.importedFileIds.includes(r.fileId)
      && eps.some((e) => r.episodeIds?.includes(e.id) && !fresh(e)));
    // Sloučený soubor pořád leží v out/ → Sonarr ho ještě čte. Je-li pryč a epizoda soubor nemá ani za dvě minuty,
    // smazal ho mezitím člověk – kvůli tomu úloha nemá čekat, až se zablokuje.
    if (open.some((r) => r.out && fs.existsSync(r.out))) delete j.movedAt;
    else if (open.length) j.movedAt ??= now;
    if (!open.length || now - j.movedAt >= 2 * 60e3) {
      delete j.movedAt;
      return false;
    }
    return true;
  }

  // Sada se sloučila jen zčásti (část torrentů se nestáhla): hned hledat donory pro epizody, které jazyk pořád
  // nemají. S retryOnStall se nový donor rovnou stáhne (počítá se jako další pokus), jinak zůstane v Návrzích.
  async followUpMissing(j) {
    const item = this.ctx.store.s.items[j.itemKey];
    if (!item) return;
    const eps = epLabel(j.parts.filter((x) => x.state === 'failed').flatMap((x) => x.episodes || []));
    const tryDonor = this.st.retryOnStall && (j.attempt || 1) < this.st.maxRetries && !j.parts.some((x) => x.noRetry);
    try {
      const { searchItem } = require('./search');
      const res = await searchItem(this.ctx, item, { reason: I18N.t('merge.reason.missingEpisodes'), silent: tryDonor });
      const cands = res.proposal?.candidates || [];
      const idx = tryDonor ? cands.findIndex((c) => c.kind === 'merge' && c.mergeLang === j.need && !c.otherCut) : -1;
      if (idx >= 0) {
        j.followUpId = (await this.start(res.proposal.id, idx, { retryOf: j })).id;
        this.log(j, 'info', I18N.t('merge.followUp.grabbing', { eps }));
        return;
      }
      this.log(j, 'info', I18N.t(cands.length ? 'merge.followUp.proposal' : 'merge.followUp.none', { eps }));
    } catch (e) {
      this.ctx.store.log('warn', I18N.t('merge.followUp.failed', { label: j.label, eps, error: e.message }));
    }
  }

  // deleteTorrent: false = donor má v qBittorrentu zůstat (dostane zpět limity seedování). I při true může zůstat:
  // „nikdy nemazat torrenty“ nebo nesplněné požadavky indexeru na seedování (seeding.js) – soubory se pak nemažou.
  async cleanup(j, { deleteTorrent }) {
    const parts = j.parts || [{ hash: j.hash, tag: `ujob-${j.id}`,
      ...(D.isUsenet(j) ? { protocol: 'usenet', nzbId: j.nzbId, destDir: j.destDir, savePath: j.savePath, keepDownload: j.keepDownload } : {}) }];
    const torrents = parts.some((x) => !D.isUsenet(x));
    let stays = false;
    for (const x of parts) {
      // Díl sady, který už je pryč (zpracovaný a smazaný, vynechaný), znovu neřešit
      if (!deleteTorrent && j.parts && !x.added) continue;
      try {
        if (await this.dispose(j, x, { remove: deleteTorrent })) stays = true;
      } catch (e) {
        if (!D.isUsenet(x)) stays = true; // torrent možná zůstal → pracovní složku s jeho soubory nechat
        if (deleteTorrent && !D.isUsenet(x)) this.deleteLater(j, x);
        if (deleteTorrent) this.ctx.store.log('warn', I18N.t('merge.deleteDonorFailed', { label: j.label, error: e.message }));
      }
    }
    // Torrenty, které nahradil záložní zdroj (swapPart): zůstávají-li pořád, zůstává i pracovní složka
    for (const x of parts.flatMap((y) => y.oldTorrents || [])) {
      try {
        if (await this.dispose(j, { ...x, hash: null })) stays = true;
      } catch (e) {
        stays = true;
        this.deleteLater(j, { ...x, hash: null });
        this.ctx.store.log('warn', I18N.t('merge.deletePartFailed', { label: j.label, title: x.title, error: e.message }));
      }
    }
    // (záložní zdroj z Usenetu mohl nahradit torrent – jeho starý štítek taky pryč)
    if (deleteTorrent && (torrents || (this.qbit?.enabled && parts.some((x) => x.oldTags?.length)))) {
      // qBittorrent tag po smazání torrentu sám nemaže – bez tohohle by se ujob-* tagy hromadily v jeho seznamu
      try {
        await this.qbit.deleteTags([...new Set([`ujob-${j.id}`, ...parts.flatMap((x) => [x.tag, ...(x.oldTags || [])])])].join(','));
      } catch (e) {
        this.ctx.store.log('warn', I18N.t('merge.deleteTagsFailed', { label: j.label, error: e.message }));
      }
    }
    fs.rmSync(path.join(j.dir, 'out'), { recursive: true, force: true });
    // Donory z Usenetu v pracovní složce úlohy nejsou – tu jde smazat, i když se donor nechává
    if (!stays && (deleteTorrent || !torrents)) fs.rmSync(j.dir, { recursive: true, force: true });
    // Prázdné složky dílů z Usenetu by držely složku úlohy i po doseedování torrentů
    else for (const x of parts) if (D.isUsenet(x) && x.dir) try { fs.rmdirSync(x.dir); } catch { /* není prázdná nebo už není */ }
  }

  // Donor, který se na konci úlohy nepodařilo z qBittorrentu smazat (neodpovídal): zapamatovat a zkoušet dál, jako
  // usenet.js u NZBGetu. Jinak by po návratu qBittorrentu seedoval bez limitu a se soubory zůstal ve stagingu navždy.
  deleteLater(j, x) {
    const tag = x.tag || `ujob-${j.id}`;
    (this.ctx.store.s.torrentRemovals ??= {})[tag] = {
      tag, tags: [...new Set([`ujob-${j.id}`, tag])].join(','), hash: x.hash || null, app: j.app, indexerId: x.indexerId ?? j.candidate?.indexerId ?? null,
      pack: j.app === 'sonarr' && !j.parts, dir: x.dir || j.dir, root: j.dir, label: j.label, title: x.title || j.title, since: Date.now(),
    };
  }

  // Jednou za kolo. O tom, jestli torrent opravdu zmizí, rozhoduje seeding.js (nikdy nemazat, doseedování) – soubory
  // se mažou, jen když zmizel.
  async retryRemovals() {
    const { store } = this.ctx;
    const list = store.s.torrentRemovals || {};
    if (!Object.keys(list).length || !this.qbit?.enabled) return;
    for (const [tag, r] of Object.entries(list)) {
      let res;
      try {
        res = await this.seeding.release({ ...r, remove: true });
      } catch {
        if (Date.now() - r.since < REMOVAL_GIVE_UP_MS) break; // qBittorrent pořád neodpovídá – ostatní by dopadly stejně
        store.log('warn', I18N.t('merge.deleteGaveUp', { label: r.label, title: r.title }));
        delete list[tag];
        continue;
      }
      delete list[tag];
      if (res !== 'deleted' && res !== 'gone') continue;
      await this.qbit.deleteTags(r.tags).catch(() => {});
      store.log('info', I18N.t('merge.deletedLater', { label: r.label, title: r.title }));
      const inside = (d) => d === r.root || d.startsWith(r.root + path.sep);
      if (!r.dir || !r.root || !inside(r.dir)) continue;
      fs.rmSync(r.dir, { recursive: true, force: true });
      // (prázdné složky nad ní až po složku úlohy, ne výš)
      for (let d = path.dirname(r.dir); inside(d); d = path.dirname(d)) try { fs.rmdirSync(d); } catch { break; }
    }
    store.save();
  }

  // Torrenty sady, se kterými sloučení neprošlo, zapamatovat jako nevhodné donory (každý zvlášť).
  // Jako výměna celého souboru se dál nenabízí jen torrent, který je vadný sám o sobě (ne jen nesedí).
  rememberFailedParts(j, results, { mismatch = false } = {}) {
    const { store } = this.ctx;
    const byPart = new Map();
    for (const r of results) {
      if (r.ok || r.part == null || !r.donor) continue;
      if (!byPart.has(r.part)) byPart.set(r.part, []);
      byPart.get(r.part).push(r);
    }
    for (const [i, rs] of byPart) {
      const x = j.parts[i];
      rememberBadDonor(store, this.partJob(j, x), [...new Set(rs.map((r) => r.reason))].join('; '), failureCode(rs));
      if (!mismatch && !rs.some((r) => r.mismatch)) store.s.ignoredGuids[x.guid] = Date.now();
    }
  }

  // retry = vadný torrent (zablokovat a zkusit další donor); remember = zapamatovat si ho i podle hashe a názvu
  // mismatch = release jen nesedí k tomuhle souboru (jiný střih, fps, synchronizace) – blokuje se jen pro přidání
  //   zvuku, jako výměna celého souboru se nabízí dál; když jiný donor není, nabídne se právě ta
  // part = u sady torrent, za který to může – zablokuje se on, ne celá sada
  // memo = co si k nevhodnému donoru zapamatovat ({ reason, code, lengthMin }), jinak `reason`
  async fail(j, reason, { retry = false, remember = retry, mismatch = false, part = null, memo = null } = {}) {
    const { store, notify } = this.ctx;
    if (j.state === 'importing') {
      // Radarr/Sonarr možná zrovna přesouvá sloučený soubor – nic nemazat, jen přestat hlídat
      j.active = false;
      j.state = 'blocked';
      j.finishedAt = Date.now();
      j.backupUntil = Date.now() + Math.max(this.st.keepBackupDays, 30) * 86400e3;
      this.log(j, 'warn', I18N.t('common.importUnknown', { reason, app: j.app === 'radarr' ? 'Radarr' : 'Sonarr', dir: j.backupDir }));
      notify.download(j, 'blocked').catch(() => {});
      return;
    }
    if (j.cancelRequested) { retry = false; mismatch = false; remember = false; delete j.cancelRequested; }
    mismatch &&= retry;
    if (j.parts?.some((x) => x.noRetry)) retry = false; // další pokus by dopadl stejně (viz dropPart)
    await this.cleanup(j, { deleteTorrent: true });
    if (j.backupDir && !j.backupUntil) j.backupUntil = Date.now() + 86400e3;
    const culprit = part ? this.partJob(j, part) : j;
    if (retry && !mismatch && (part || !j.parts)) store.s.ignoredGuids[culprit.guid] = Date.now();
    j.active = false;
    j.state = 'failed';
    j.finishedAt = Date.now();
    if (part) part.state = 'failed';
    if (remember && (part || !j.parts)) rememberBadDonor(store, { ...culprit, finishedAt: j.finishedAt }, memo?.reason || reason, memo || {});
    this.log(j, 'warn', reason);

    const item = store.s.items[j.itemKey];
    const tryDonor = retry && this.st.retryOnStall && j.attempt < this.st.maxRetries;
    let offer = null;
    if (item && (tryDonor || mismatch)) {
      try {
        const { searchItem } = require('./search');
        const res = await searchItem(this.ctx, item, { reason: I18N.t(tryDonor ? 'merge.reason.replacementDonor' : 'merge.reason.otherCut'), silent: true });
        const cands = res.proposal?.candidates || [];
        // Po nesouladu sám nezkoušet donor, který je podle názvu zase jiná verze filmu
        const idx = tryDonor ? cands.findIndex((c) => c.kind === 'merge' && c.mergeLang === j.need && !(mismatch && c.otherCut)) : -1;
        if (idx >= 0) {
          j.replacedBy = (await this.start(res.proposal.id, idx, { retryOf: j })).id;
          return;
        }
        if (tryDonor) j.message += I18N.t('merge.noDonor');
        const whole = mismatch && (cands.find((c) => c.kind === 'cutmatch') || cands.find((c) => c.kind !== 'merge'));
        if (whole) {
          offer = res.proposal;
          j.offerProposalId = offer.id;
          j.message += whole.kind === 'cutmatch'
            ? I18N.t('merge.offer.cutmatch', { title: whole.title, quality: whole.quality, lang: L.label(j.need) })
            : I18N.t('merge.offer.whole', { title: whole.title, tier: L.tierLabel(whole.tier), quality: whole.quality });
        }
      } catch (e) {
        j.message += I18N.t(tryDonor ? 'download.replacementFailed' : 'merge.replacementNotFound', { error: e.message });
      }
    }
    this.reopen(j, { dropGuid: retry && !mismatch ? j.guid : null, note: I18N.t('common.prevAttemptFailed', { reason }) });
    notify.download(j, 'failed').catch(() => {});
    if (offer && this.st.notifyProposals) notify.proposal(offer, item).catch(() => {});
  }
}

module.exports = {
  Merger, mergeCandidates, neededLang, neededLangs, altLangs, clearAlt, parseEpisode, backupOriginal, assertReplaceable, isTransient, speechLangs, speedText, retimeNote,
  releaseHash, badDonorOf, badDonorsAmong, indexerFailing, badDonorCode, badDonorLengthMin, failureCode, rememberBadDonor, backfillBadDonors, pruneBadDonorCandidates,
  unblockMismatchedDonors, unblockRetimableDonors, mkvAudioId,
};
