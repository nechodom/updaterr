'use strict';
/* ==========================================================================
   Updaterr – webové rozhraní (bez frameworku)
   ========================================================================== */

// --- Pomocné funkce -------------------------------------------------------------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ucFirst = (s) => (s ? s[0].toLocaleUpperCase(I18N.locale) + s.slice(1) : s);
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
// Jazyky z nastavení (server je posílá v přehledu): primární = hledaný dabing, druhý = obvykle originál.
// Po změně jazyků v nastavení se stránka načte znovu, takže tyhle hodnoty platí po celou dobu běhu.
const LANG = (() => {
  const l = I18N.boot?.languages || {};
  const pri = l.primary || { code: '', label: '?', name: '' };
  const sec = l.secondary || { code: '', label: '?', name: '' };
  return { pri: pri.code, sec: sec.code, P: pri.label, S: sec.label, priName: pri.name, secName: sec.name };
})();
// Zkratka jazyka jako na serveru (katalog z /api/languages: cs → CZ, uk → UA); bez katalogu aspoň kód velkými písmeny
const langLabel = (code) => (code === LANG.pri ? LANG.P : code === LANG.sec ? LANG.S
  : S.langs?.languages?.find((l) => l.code === code)?.label || String(code || '?').toUpperCase());
const LP = { p: LANG.P, s: LANG.S }; // parametry překladů s jazyky
const TIER = { 3: `${LANG.P} + ${LANG.S}`, 2: LANG.P, 1: LANG.S, 0: t('tier.none', LP) };
const TIER_LONG = { 3: t('tier.long.both', LP), 2: t('tier.onlyP', LP), 1: t('tier.onlyS', LP), 0: t('tier.long.none', LP) };
const PRI_ORIG = t('tier.priOriginal', LP);
const PRI_ORIG_PAREN = t('tier.priOriginalParen', LP);
// U originálu v primárním jazyce je cílem samotný primární jazyk – nepsat "CZ + EN"
// (orig = originalLanguage z Radarru/Sonarru, anglický název jazyka)
const czOrig = (t, orig) => t === 3 && Boolean(orig) && orig === LANG.priName;
const tierChip = (t, orig, tip) => (t == null ? '' : `<span class="tier t${t}"${tip ? ` title="${esc(tip)}"` : ''}>${czOrig(t, orig) ? PRI_ORIG : TIER[t]}</span>`);
const CONF = { likely: t('conf.likely'), guess: t('common.guess') };
// Hledané jazyky položky (null = výchozí CZ i EN)
// Hodnoty jsou sloty pri/sec (primární / druhý jazyk), ne kódy jazyků
const WANT_OPTS = [['pri,sec', `${LANG.P} + ${LANG.S}`, t('want.both.help', LP)], ['pri', t('tier.onlyP', LP), t('want.pri.help', LP)], ['sec', t('tier.onlyS', LP), t('want.sec.help', LP)]];
const wantLabel = (want) => want.map((l) => (l === 'pri' ? LANG.P : l === 'sec' ? LANG.S : l.toUpperCase())).join(' + ');
const wantText = (want) => (want?.length ? t('want.only', { langs: wantLabel(want) }) : '');
// Má soubor dané úrovně všechny hledané jazyky? (u českého originálu je "3" samotná čeština)
const tierLangs = (t, orig) => (t === 3 ? (czOrig(t, orig) ? ['pri'] : ['pri', 'sec']) : t === 2 ? ['pri'] : t === 1 ? ['sec'] : []);
const meetsWant = (t, want, orig) => want.every((l) => tierLangs(t, orig).includes(l));
const wantChip = (want, tip) => `<span class="tier t3"${tip ? ` title="${esc(tip)}"` : ''}>${wantLabel(want)}</span>`;
// Hledaný formát (kodek) videa ('' = neřešit). Úrovně: 0 starší, 1 H.264, 2 H.265 / VP9, 3 AV1
const CODEC_OPTS = [
  ['', t('codec.none.label'), t('codec.none.help')],
  ['hevc', 'H.265 / AV1', t('codec.hevc.help')],
  ['av1', t('codec.av1.label'), t('codec.av1.help')],
];
const CODEC_RANK = { hevc: 2, av1: 3 };
const codecText = (codec) => (codec ? t('codec.searching', { codec: codec === 'av1' ? 'AV1' : 'H.265 / AV1' }) : '');
const codecChip = (name, ok) => (name && name !== '?' ? `<span class="chip ${ok ? 'ok' : ''}" title="${t('codec.title')}">${icon('film')}${esc(name)}</span>` : '');

function gb(b) {
  if (!b) return '–';
  if (b >= 1024 ** 4) return `${(b / 1024 ** 4).toFixed(1)} TB`;
  return b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(b >= 100 * 1024 ** 3 ? 0 : 1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
}
const ts = (t) => (typeof t === 'number' ? t : Date.parse(t));
function ago(tm) {
  if (!tm) return '–';
  const s = (Date.now() - ts(tm)) / 1000;
  if (s < 45) return t('time.justNow');
  if (s < 3600) return t('time.minAgo', { n: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return t('time.hoursAgo', { n: Math.round(s / 3600) });
  if (s < 2 * 86400) return t('time.yesterday');
  if (s < 60 * 86400) return t('time.daysAgo', { n: Math.round(s / 86400) });
  return new Date(ts(tm)).toLocaleDateString(I18N.locale);
}
const fullDate = (t) => (t ? new Date(ts(t)).toLocaleString(I18N.locale) : '');
// Posun CZ dabingu proti EN (offsetMs = korekce pro mkvmerge --sync: záporná → dabing se zpožďuje)
const syncLag = (ms) => (ms < 0 ? t('sync.lags') : t('sync.leads'));
const syncLagSentence = (ms) => (ms < 0 ? t('sync.lagsSentence') : t('sync.leadsSentence'));
function syncWarnText(sy) {
  const series = sy.total > 1;
  return t(series && sy.bad > 1 ? 'sync.warnUpTo' : 'sync.warn', { ...LP, ms: Math.abs(sy.offsetMs) }) + (series ? ` (${t('sync.badOf', { bad: sy.bad, count: sy.total })})` : '');
}
const seedClass = (n) => (n == null ? '' : n >= 20 ? 'good' : n >= 8 ? 'ok' : 'low');
const lsGet = (k, d) => { try { const v = localStorage.getItem('updaterr.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem('updaterr.' + k, JSON.stringify(v)); } catch { /* soukromé okno */ } };
// Přepsat obsah prvku jen při změně: stejné HTML by při každém obnovení zahodilo fokus, označený text i posun
// uvnitř prvku. Vrací, jestli se přepisovalo. Jen pro prvky, do kterých jinudy nic nezapisuje.
const setHtml = (el, html) => { if (el._html === html) return false; el._html = html; el.innerHTML = html; return true; };

async function api(method, path, body) {
  const res = await fetch('api/' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || t('err.server', { status: res.status })), { status: res.status });
  return data;
}

function toast(msg, { error = false } = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.setAttribute('role', error ? 'alert' : 'status');
  el.innerHTML = `${icon(error ? 'alert' : 'check')}<div>${esc(msg)}</div>`;
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, error ? 7000 : 3800);
}

function confirmDialog({ title, text, ok = t('common.confirm'), danger = false }) {
  const dlg = $('#confirm');
  if (!dlg.showModal) return Promise.resolve(window.confirm(`${title}\n\n${text}`));
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  const btn = $('#confirm-ok');
  btn.textContent = ok;
  btn.className = `btn ${danger ? 'danger' : 'primary'}`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}

// Tlačítko během akce: zablokovat a ukázat točící ikonu
async function busy(btn, fn, label) {
  if (!btn || btn.disabled) return;
  const html = btn.innerHTML;
  btn.disabled = true;
  if (label != null) btn.innerHTML = `${icon('refresh', 'spin')}${label ? `<span>${esc(label)}</span>` : ''}`;
  try { await fn(); } catch (e) { toast(e.message, { error: true }); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = html; } }
}

// Statické texty z index.html (data-i18n = text, data-i18n-<atribut> = atribut)
function applyStaticI18n() {
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  for (const a of ['title', 'aria-label', 'placeholder']) $$(`[data-i18n-${a}]`).forEach((el) => el.setAttribute(a, t(el.getAttribute(`data-i18n-${a}`))));
}
applyStaticI18n();

// --- Stav ----------------------------------------------------------------------
const S = {
  tab: 'proposals',
  ov: null,
  proposals: [],
  items: [],
  jobs: [],
  log: [],
  settings: null,
  draft: {},
  last: {},              // poslední vykreslená data (bez zbytečného překreslování)
  propFilter: lsGet('propFilter', 'all'),
  lib: { q: '', app: lsGet('lib.app', ''), tier: '', status: '', watched: false, desync: false, unverified: false, wrong: false, sort: lsGet('lib.sort', { key: 'tier', dir: 1 }), limit: 200 },
  backups: null,
  grabbing: {},          // návrh → guid kandidáta, jehož schválení z tohohle okna ještě běží
  logLevel: 'all',
  logQ: '',
  act: { f: lsGet('act.f', 'all'), q: '', open: new Set(), limit: 60 },
  drawer: null,          // klíč otevřené položky
  highlight: null,       // návrh k zvýraznění (#p=…)
};
const TABS = ['proposals', 'library', 'activity', 'backups', 'log', 'settings'];

// --- Navigace ------------------------------------------------------------------
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const m = h.match(/^p=(\w+)/);
  if (m) { openProposal(m[1], false); return; }
  showTab(TABS.includes(h) ? h : 'proposals', false);
}
// Otevřít konkrétní návrh: filtr typu ho nesmí schovat
function openProposal(id, push = true) {
  S.highlight = id;
  S.propFilter = 'all';
  lsSet('propFilter', 'all');
  showTab('proposals', push);
}
function showTab(tab, push = true) {
  if (S.tab === 'settings' && tab !== 'settings' && Object.keys(S.draft).length) toast(t('toast.unsavedSettings'));
  S.tab = tab;
  $$('#tabs button').forEach((b) => (b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  TABS.forEach((x) => ($(`#view-${x}`).hidden = x !== tab));
  if (push && location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
  S.last[tab] = null;
  refreshTab();
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); });
window.addEventListener('hashchange', route);

// --- Vzhled ---------------------------------------------------------------------
const currentTheme = () => document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
function applyThemeIcon() { $('#theme').innerHTML = icon(currentTheme() === 'dark' ? 'sun' : 'moon'); }
$('#theme').addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('updaterr.theme', next); } catch { /* nic */ }
  applyThemeIcon();
});
applyThemeIcon();

// Přepínač vzhledu: server podle cookie `ui` posílá nový web (public/) nebo původní z v1.3.0 (public-classic/).
// Je to volba prohlížeče, ne nastavení aplikace – data ani API se neliší.
$('#ui-switch')?.addEventListener('click', () => {
  document.cookie = `ui=classic; path=/; max-age=31536000; samesite=lax`;
  location.reload();
});

// --- Stavový řádek ----------------------------------------------------------------
function renderPulse() {
  const ov = S.ov;
  if (!ov) return;
  // Pod 1100 px mají záložky jen ikonu – počet patří i do jména tlačítka (aria-label)
  const cnt = (id, n) => {
    const el = $(id);
    el.hidden = !n;
    el.textContent = n;
    const b = el.closest('button');
    const name = b.querySelector('span')?.textContent || '';
    b.setAttribute('aria-label', n ? `${name} (${n})` : name);
  };
  cnt('#count-proposals', ov.pending);
  cnt('#count-activity', ov.downloading);
  let dot = 'ok';
  let text;
  if (!ov.radarr && !ov.sonarr) { dot = 'err'; text = esc(t('pulse.noArr')); }
  else if (ov.setupNeeded) { dot = 'off'; text = esc(t('pulse.setup')); }
  else if (ov.searchingNow) { dot = 'busy'; text = t('pulse.searching', { name: `<b>${esc(ov.searchingNow)}</b>` }); }
  else if (!ov.scannerEnabled) { dot = 'off'; text = esc(t('pulse.scanOff')); }
  else if (ov.queue + ov.manualQueue === 0) text = esc(t('pulse.allChecked'));
  else text = `${t('pulse.queue', { n: ov.queue + ov.manualQueue })}<span class="sep"> · </span>${t('pulse.today', { n: ov.searchesToday, max: ov.maxSearchesPerDay })}`;
  $('#pulse').innerHTML = `<i class="dot ${dot}"></i><span>${text}</span>`;
  const banner = $('#banner');
  const msg = ov.setupNeeded
    ? `${icon('alert')}<span>${t('banner.setup')}</span> <a href="#settings" data-act="tab" data-tab="settings">${t('nav.settings')} → ${t('settings.lang.title')}</a>`
    : ov.readOnly ? `${icon('eye')}<span>${t('banner.readOnly')}</span>` : '';
  banner.hidden = !msg;
  setHtml(banner, msg);
  $('#pulse').title = t('pulse.lastSync', { ago: ago(ov.lastSync) });
  renderUpdBtn();
}

// --- Nová verze a seznam změn (GET /api/updates, src/updates.js) -----------------------
S.upd = null;
function renderUpdBtn() {
  const u = S.ov?.update;
  const b = $('#upd-btn');
  if (!b) return;
  b.hidden = !u?.available;
  if (!u?.available) return;
  $('#upd-ver').textContent = u.latest;
  const label = t('updates.pillTitle', { version: u.latest });
  b.title = label;
  b.setAttribute('aria-label', label);
}

function relHtml(r) {
  const chip = r.newer ? `<span class="chip accent">${t('updates.chip.new')}</span>` : r.installed ? `<span class="chip ok">${t('updates.chip.installed')}</span>` : '';
  const when = r.publishedAt ? `<time datetime="${esc(r.publishedAt)}" title="${esc(fullDate(r.publishedAt))}">${esc(new Date(ts(r.publishedAt)).toLocaleDateString(I18N.locale))}</time>` : '';
  return `<details class="rel"${r.newer || r.installed ? ' open' : ''}>
    <summary>${icon('chevron')}<b>${esc(r.version)}</b>${chip}<span class="spacer"></span>${when}</summary>
    <div class="md">${mdLite(r.body) || `<p>${t('updates.noNotes')}</p>`}</div>
    <a class="rel-link" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${t('updates.onGithub')}${icon('external')}</a>
  </details>`;
}

function renderWhatsNew() {
  const u = S.upd;
  const el = $('#whatsnew-body');
  if (!el || !u) return;
  const cmd = 'git pull && docker compose up -d --build';
  const head = !u.enabled
    ? `<p class="upd-state">${icon('pause')}<span>${t('updates.off', { current: esc(u.current) })}</span></p>`
    : u.available
    ? `<div class="upd-box">
        <p><b>${t('updates.availableHead', { version: esc(u.latest) })}</b> ${t('updates.youHave', { current: esc(u.current) })}</p>
        <p>${t('updates.how')}</p>
        <div class="copy-row"><code>${esc(cmd)}</code><button type="button" class="icon-btn sm" data-act="copy" data-text="${esc(cmd)}" title="${t('common.copy')}" aria-label="${t('common.copy')}">${icon('copy')}</button></div>
      </div>`
    : `<p class="upd-state ok">${icon('check')}<span>${t('updates.upToDate', { current: esc(u.current) })}</span></p>`;
  const meta = u.enabled ? `<p class="upd-meta">${u.checkedAt ? t('updates.checked', { ago: ago(u.checkedAt) }) : t('updates.neverChecked')}${u.error ? ` · ${esc(t('updates.error', { error: u.error }))}` : ''}</p>` : '';
  // Starší než nainstalovaná verze jsou sbalené – otevřené je jen to, co je nové, a to, co právě běží
  const list = u.releases.length
    ? u.releases.map(relHtml).join('')
    : `<p class="upd-meta">${t('updates.empty')} <a href="${esc(u.repoUrl)}" target="_blank" rel="noopener noreferrer">${t('updates.allReleases')}</a></p>`;
  el.innerHTML = head + meta + list;
}

async function openWhatsNew() {
  const dlg = $('#whatsnew');
  if (!dlg.open) dlg.showModal?.();
  if (S.upd) renderWhatsNew(); else $('#whatsnew-body').innerHTML = `<p class="upd-meta">${t('updates.checking')}</p>`;
  try { S.upd = await api('GET', 'updates'); renderWhatsNew(); } catch (e) { toast(e.message, { error: true }); }
}

// ===================================================================================
// Návrhy
// ===================================================================================
// Donor z Usenetu nemá seedy – místo nich se ukazuje stáří. Výměna celého souboru zůstává, jak byla.
const hasUsenet = (c) => (c.parts || []).some((x) => x.protocol === 'usenet');
const usenetDonor = (c) => c.seeders == null && ((c.kind === 'merge' && c.protocol === 'usenet') || c.donor?.protocol === 'usenet');
const seedCell = (c, label) => (usenetDonor(c)
  ? `<span class="num">${c.ageDays ?? '–'}</span><small>${t('option.usenetAge')}</small>`
  : `<span class="seeds ${seedClass(c.seeders)}">${c.seeders ?? '–'}</span><small>${label}</small>`);

function kindBadge(c) {
  const setChip = c.set ? `<span class="chip">${icon('layers')}${t(c.kind === 'merge' && hasUsenet(c) ? 'kind.set.usenet' : 'kind.set', { count: c.parts?.length || 1 })}</span>` : '';
  if (c.kind === 'merge') return `<span class="chip accent">${icon('merge')}${t(c.altAudio ? 'kind.mergeAlt' : 'kind.merge', { lang: esc(langLabel(c.mergeLang)) })}</span>${setChip}`;
  if (c.set) return setChip;
  if (c.seasons?.length > 1) return `<span class="chip">${icon('layers')}${t('kind.pack', { from: c.seasons[0], to: c.seasons[c.seasons.length - 1] })}</span>`;
  if (c.kind === 'codec') return `<span class="chip">${icon('zap')}${t('kind.codec')}</span>`;
  if (c.kind === 'cutmatch') return `<span class="chip accent" title="${esc(t('kind.cutmatchTitle', { lang: langLabel(c.donor?.mergeLang) }))}">${icon('merge')}${t('kind.cutmatch', { lang: esc(langLabel(c.donor?.mergeLang)) })}</span>`;
  if (c.kind === 'repair') return `<span class="chip warn">${icon('alert')}${t('kind.repair')}</span>`;
  return c.kind === 'quality' ? `<span class="chip">${icon('up')}${t('kind.quality')}</span>` : `<span class="chip">${icon('sparkles')}${t('kind.language')}</span>`;
}

// Useknutý/poškozený soubor filmu (library.js truncationOf): soubor výrazně kratší než film
const truncText = (x) => t('trunc.text', { file: x.fileMin, runtime: x.runtimeMin });
const truncTitle = () => t('trunc.title');

function poster(url, cls = 'poster') {
  const ph = `<div class="${cls} ph">${icon('film', 'lg')}</div>`;
  return url ? `<img class="${cls}" loading="lazy" src="${esc(url)}" alt="" onerror="this.outerHTML=this.dataset.ph" data-ph="${esc(ph)}">` : ph;
}

// Guid kandidáta, který se právě schvaluje – ze serveru (i když schválení přišlo z Telegramu/ntfy), nebo z tohohle okna
const approvingGuid = (p) => p.approving || S.grabbing[p.id] || null;

function optionRow(p, c, i, pending) {
  const chosen = p.status === 'grabbed' && (p.grabbedGuid ? p.grabbedGuid === c.guid && (!p.grabbedKind || p.grabbedKind === c.kind) : p.grabbedIdx === i);
  const title = /^https?:\/\//i.test(c.infoUrl || '') ? `<a href="${esc(c.infoUrl)}" target="_blank" rel="noreferrer noopener">${esc(c.title)}</a>` : esc(c.title);
  const notes = (c.notes || []).map((n) => `<span class="note">${esc(n)}</span>`).join('') +
    (c.badDonorId && pending ? `<button class="btn ghost sm o-retry" data-act="retrymerge" data-id="${esc(c.badDonorId)}" title="${esc(t('option.retryMergeTitle'))}">${icon('merge')}<span>${t('option.retryMerge')}</span></button>` : '');
  const warns = (c.warnings || []).map((w) => `<span class="warn-text">${icon('alert')}${esc(w)}</span>`).join('');
  const merge = c.kind === 'merge';
  // U sady se seedy berou z nejslabšího torrentu, velikost se sčítá
  const multiPart = c.set && c.parts?.length > 1;
  // Návrh se právě schvaluje (ověření může trvat i minuty) – po překreslení nenabízet znovu „Stáhnout“
  const approving = approvingGuid(p);
  const off = approving ? ' disabled' : '';
  const action = pending
    ? `<button class="btn ${merge ? 'success' : 'primary'}" data-act="grab" data-p="${p.id}" data-c="${esc(c.cid)}"${off}>${approving === c.guid ? `${icon('refresh', 'spin')}<span>${t('common.verifying')}</span>` : `${icon(merge ? 'merge' : 'download')}<span>${merge ? t('option.addAudio') : t('common.download')}</span>`}</button>
       <button class="icon-btn sm" data-act="skip" data-p="${p.id}" data-guid="${esc(c.guid)}" title="${t('option.skipTitle')}" aria-label="${t('option.skip')}"${off}>${icon('x')}</button>`
    : chosen ? `<span class="chip ok">${icon('check')}${t('option.chosen')}</span>` : '';
  return `<div class="option ${i === 0 && pending ? 'best' : ''} ${chosen ? 'chosen' : ''}">
    <div>
      <div class="o-top">${kindBadge(c)}${tierChip(c.tier)}${c.kind !== 'merge' && (c.kind === 'codec' || p.item?.codec) ? codecChip(c.vcodecName, c.vcodec >= CODEC_RANK[p.item?.codec]) : ''}${CONF[c.confidence] ? `<span class="chip warn" title="${t('option.guessTitle')}">${CONF[c.confidence]}</span>` : ''}${c.smallest ? `<span class="chip ok" title="${t('option.smallestTitle')}">${t('option.smallest')}</span>` : ''}${i === 0 && pending ? `<span class="best-tag">${t('option.best')}</span>` : ''}</div>
      <div class="o-title">${title}</div>
      ${notes || warns ? `<div class="o-sub">${notes}${warns}</div>` : ''}
    </div>
    <div class="o-right">
      <div class="o-metrics">
        <div class="m">${seedCell(c, multiPart ? t('option.minSeeds') : t('option.seeds'))}</div>
        <div class="m"><span class="num">${gb(c.size)}</span><small>${merge ? t('option.toDownload') : multiPart || c.kind === 'cutmatch' ? t('option.total') : t('option.size')}</small></div>
        <div class="m"><span>${esc(c.indexer)}</span><small>${c.ageDays != null && !usenetDonor(c) ? t(multiPart ? 'option.oldest' : 'option.age', { n: c.ageDays }) : ''}</small></div>
      </div>
      <div class="o-actions">${action}</div>
    </div>
  </div>`;
}

// "2. série: CZ + EN" / "1., 3.–5. série: EN" – stav ostatních sérií seriálu (návrh se jich netýká)
function otherSeasonsNote(list, orig) {
  if (!list?.length) return '';
  const byTier = new Map();
  for (const x of list) byTier.set(x.tier, [...(byTier.get(x.tier) || []), x.season]);
  const ranges = (nums) => nums.reduce((acc, n) => {
    const last = acc[acc.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else acc.push([n, n]);
    return acc;
  }, []).map(([a, b]) => (a === b ? t('proposals.seasonNum', { n: a }) : `${t('proposals.seasonNum', { n: a })}–${t('proposals.seasonNum', { n: b })}`)).join(', ');
  const parts = [...byTier].sort((a, b) => Math.min(...a[1]) - Math.min(...b[1]))
    .map(([x, seasons]) => t('proposals.otherSeasons', { count: seasons.length, seasons: ranges(seasons), tier: x == null ? t('proposals.notDownloaded') : czOrig(x, orig) ? PRI_ORIG : TIER[x] }));
  return `<span class="sep"></span><span title="${t('proposals.otherSeasonsTitle')}">${esc(parts.join(' · '))}</span>`;
}

// Současný jazyk. S vybranými jazyky jen to, jestli je hledaný jazyk splněný ("CZ 4/8 ep."), skutečné stopy v tooltipu.
function currentChips(cur, it) {
  const tip = cur.audio ? t('proposals.audioTip', { audio: cur.audio }) : '';
  const want = it.want;
  if (!want?.length) return tierChip(cur.tier, it.originalLanguage, tip) + epsMixed(cur.tierCounts, cur.tier);
  const counts = cur.tierCounts;
  const total = counts ? counts.reduce((a, b) => a + b, 0) : 0;
  const ok = counts ? [3, 2, 1, 0].reduce((a, t) => a + (meetsWant(t, want, it.originalLanguage) ? counts[t] : 0), 0) : 0;
  if (counts && ok > 0 && ok < total) return `<span class="tier t1" title="${esc(tip)}">${t('proposals.wantEps', { langs: wantLabel(want), ok, total })}</span>`;
  if (counts ? ok === total && total > 0 : meetsWant(cur.tier, want, it.originalLanguage)) return wantChip(want, tip);
  return tierChip(cur.tier, it.originalLanguage, tip);
}

function proposalCard(p) {
  const it = p.item || {};
  const cur = p.current || {};
  const pending = p.status === 'pending';
  const best = p.candidates?.[0] || {};
  const afterQuality = best.kind === 'merge' ? cur.quality : best.quality;
  const status = { grabbed: ['ok', 'check', t('proposals.status.grabbed')], rejected: ['', 'ban', t('proposals.status.rejected')], expired: ['warn', 'clock', t('proposals.status.expired')] }[p.status];
  const off = approvingGuid(p) ? ' disabled' : '';
  return `<article class="card proposal ${pending ? '' : 'settled'} ${S.highlight === p.id ? 'flash' : ''}" id="p-${p.id}">
    ${poster(it.poster)}
    <div>
      <div class="p-head">
        <div>
          <h2 class="p-title">${icon(it.app === 'sonarr' ? 'tv' : 'film')}${esc(p.label)}</h2>
          <div class="p-meta">
            <span>${it.app === 'sonarr' ? t('common.series') : t('common.movie')}</span>
            ${it.originalLanguage ? `<span class="sep"></span><span>${t('common.original', { lang: esc(it.originalLanguage) })}</span>` : ''}
            <span class="sep"></span><span title="${esc(fullDate(p.updatedAt))}">${t('proposals.found', { ago: ago(p.updatedAt) })}</span>
            ${otherSeasonsNote(p.otherSeasons, it.originalLanguage)}
            ${it.want ? `<span class="sep"></span><span>${wantText(it.want)}</span>` : ''}
            ${it.codec ? `<span class="sep"></span><span>${codecText(it.codec)}</span>` : ''}
            ${it.watch ? `<span class="chip accent">${icon('eye')}${t('proposals.watched')}</span>` : ''}
          </div>
        </div>
        ${status ? `<span class="chip ${status[0]}">${icon(status[1])}${status[2]}${p.note ? ` – ${esc(p.note)}` : ''}</span>` : ''}
      </div>
      <div class="compare">
        <div class="side"><span class="lbl">${t('proposals.now')}</span>${currentChips(cur, it)}<span class="chip">${esc(cur.quality)}</span>${it.codec ? codecChip(cur.vcodecName) : ''}
          ${cur.truncated ? `<span class="chip warn" title="${esc(truncTitle())}">${icon('alert')}${esc(truncText(cur.truncated))}</span>` : ''}
          ${cur.audioSource === 'nazev' ? `<span class="chip warn" title="${t('proposals.nameGuessTitle')}">${t('common.guess')}</span>` : ''}
          ${cur.audioSource === 'poslech' ? `<span class="chip ok" title="${esc(t('proposals.speechTitle', { tag: cur.tagAudio || '?', audio: cur.audio }))}">${icon('check')}${t('common.verifiedBySpeech')}</span>` : ''}</div>
        ${best.tier != null ? `${icon('arrow')}<div class="side"><span class="lbl">${t('proposals.best')}</span>${it.want?.length && meetsWant(best.tier, it.want, it.originalLanguage) ? wantChip(it.want, t('proposals.releaseHas', { tier: TIER[best.tier] })) : tierChip(best.tier)}<span class="chip">${esc(afterQuality)}</span>${it.codec ? codecChip(best.kind === 'merge' ? cur.vcodecName : best.vcodecName, best.kind !== 'merge' && best.vcodec >= CODEC_RANK[it.codec]) : ''}
          ${best.kind === 'merge' ? `<span class="chip accent">${icon('merge')}${t('proposals.videoStays')}</span>` : `<span class="chip warn">${t('proposals.kind.replace')}</span>`}</div>` : ''}
      </div>
      <div class="options">${(p.candidates || []).map((c, i) => optionRow(p, c, i, pending)).join('')}</div>
      ${pending ? `<div class="p-foot">
        <button class="btn ghost sm" data-act="recheck" data-key="${esc(p.itemKey)}"${off}>${icon('refresh')}${t('proposals.searchAgain')}</button>
        <button class="btn ghost sm" data-act="reject" data-p="${p.id}" data-days="30"${off}>${icon('pause')}${t('proposals.snooze')}</button>
        <button class="btn ghost sm danger" data-act="reject" data-p="${p.id}" data-days="3650"${off}>${icon('ban')}${t('proposals.reject')}</button>
        <span class="spacer"></span>
        ${it.key ? `<button class="btn ghost sm" data-act="open" data-key="${esc(it.key)}">${t('proposals.detail')}${icon('chevron')}</button>` : ''}
      </div>` : ''}
    </div>
  </article>`;
}

function renderProposals() {
  const el = $('#view-proposals');
  const pending = S.proposals.filter((p) => p.status === 'pending');
  const settled = S.proposals.filter((p) => p.status !== 'pending');
  const kinds = {
    all: () => true,
    language: (p) => p.candidates?.some((c) => c.kind === 'language'),
    merge: (p) => p.candidates?.some((c) => c.kind === 'merge' || c.kind === 'cutmatch'),
    quality: (p) => p.candidates?.some((c) => c.kind === 'quality'),
    codec: (p) => p.candidates?.some((c) => c.kind === 'codec'),
    repair: (p) => p.candidates?.some((c) => c.kind === 'repair'),
  };
  if (!kinds[S.propFilter]) S.propFilter = 'all';
  const shown = pending.filter(kinds[S.propFilter]);
  const n = (k) => pending.filter(kinds[k]).length;
  const ov = S.ov || {};

  let body;
  if (!pending.length && ov.setupNeeded) {
    body = `<div class="card empty">${icon('mic', 'xl')}
      <h3>${t('proposals.setup.title')}</h3>
      <p>${t('proposals.setup.text')}</p>
      <button class="btn primary" data-act="tab" data-tab="settings">${icon('settings')}${t('proposals.setup.button')}</button></div>`;
  } else if (!pending.length) {
    const eta = ov.queue ? Math.round((ov.queue * (S.settings?.settings?.searchIntervalSec || 90)) / 3600) : 0;
    body = `<div class="card empty">${icon('inbox', 'xl')}
      <h3>${t('proposals.empty.title')}</h3>
      <p>${ov.queue ? t('proposals.empty.scanning', { items: t('count.items', { count: ov.queue }), eta: eta ? ` ${t('proposals.empty.eta', { dur: t('count.hours', { count: eta }) })}` : '' }) : t('proposals.empty.done')}</p>
      <button class="btn" data-act="tab" data-tab="library">${icon('library')}${t('proposals.empty.openLibrary')}</button></div>`;
  } else if (!shown.length) {
    body = `<div class="card empty"><h3>${t('proposals.noneInFilter')}</h3><p>${t('proposals.tryOtherFilter')}</p></div>`;
  } else {
    // Všechny návrhy otevřené pod sebou: každý release má své tlačítko, nic se nerozklikává
    body = `<div class="plist">${shown.map(proposalCard).join('')}</div>`;
  }

  // Při obnově drž na místě kartu, kterou má uživatel zrovna na očích (nové návrhy nad ní by jinak stránku posunuly).
  // Jen čekající návrhy: schválený se přesune do Vyřízených na konec stránky – na jeho místo pak přijde další v pořadí.
  let anchor = null;
  if (window.scrollY > 0) {
    const cards = [...el.querySelectorAll('article.proposal')].filter((c) => !c.closest('details.history'));
    const i = cards.findIndex((c) => c.getBoundingClientRect().bottom > 0);
    if (i >= 0) anchor = { ids: cards.slice(i).map((c) => c.id), top: cards[i].getBoundingClientRect().top };
  }

  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>${pending.length ? t('proposals.headline', { n: pending.length }) : t('proposals.title')}</h1>
        <p>${ov.setupNeeded ? t('proposals.leadSetup') : pending.length
    ? t('proposals.headlineSub', { add: `<b>${pending.filter((p) => p.candidates?.[0]?.kind === 'merge').length}</b>`, replace: `<b>${pending.filter((p) => p.candidates?.[0]?.kind !== 'merge').length}</b>` })
    : t('proposals.lead', { order: `<b>${esc(TIER[3])}</b> › <b>${esc(LANG.P)}</b> › <b>${esc(LANG.S)}</b>` })}</p>
      </div>
      ${pending.length ? `<div class="segmented" role="group" aria-label="${t('proposals.filterLabel')}">
        ${[['all', t('common.all'), pending.length], ['language', t('common.language'), n('language')], ['merge', t('proposals.filter.merge'), n('merge')], ['quality', t('common.quality'), n('quality')], ['codec', t('proposals.filter.codec'), n('codec')], ['repair', t('proposals.filter.repair'), n('repair')]]
          .filter(([k, , c]) => k === 'all' || c)
          .map(([k, l, c]) => `<button data-act="pfilter" data-f="${k}" aria-pressed="${S.propFilter === k}">${l} <span class="muted">${c}</span></button>`).join('')}
      </div>` : ''}
    </div>
    ${body}
    ${settled.length ? `<details class="history" ${lsGet('historyOpen', false) ? 'open' : ''}>
      <summary class="section-title">${icon('chevron')}${t('proposals.history', { n: settled.length })}</summary>
      ${settled.map(proposalCard).join('')}
    </details>` : ''}`;
  $('details.history', el)?.addEventListener('toggle', (e) => lsSet('historyOpen', e.target.open));
  const same = anchor?.ids.map((id) => document.getElementById(id)).find((c) => c && !c.closest('details.history'));
  if (same) window.scrollBy(0, same.getBoundingClientRect().top - anchor.top);

  if (S.highlight) {
    const card = $(`#p-${S.highlight}`);
    if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    S.highlight = null;
    history.replaceState(null, '', '#proposals');
  }
}

// ===================================================================================
// Knihovna
// ===================================================================================
const STATUS = {
  ok: t('status.ok'), proposal: t('status.proposal'), unchecked: t('status.unchecked'), waiting: t('status.waiting'),
  ignored: t('status.ignored'), downloading: t('status.downloading'), searching: t('status.searching'), fixing: t('status.fixing'),
};

// Posunutý dabing, který se dá opravit hned (pro položku zrovna nic neběží)
const syncFixable = (i) => i.sync?.warn && !i.downloadId;

function libFiltered() {
  const L = S.lib;
  const q = fold(L.q.trim());
  const list = S.items.filter((i) =>
    (!L.app || i.app === L.app) &&
    (L.tier === '' || String(i.current.tier) === L.tier) &&
    (!L.status || i.status === L.status) &&
    (!L.watched || i.watch) &&
    (!L.desync || i.sync?.warn) &&
    (!L.unverified || !heard(i)) &&
    (!L.wrong || i.langFixable) &&
    (!q || fold(i.label).includes(q)));
  const key = {
    label: (i) => i.label,
    tier: (i) => i.current.tier,
    quality: (i) => i.current.qrank ?? 0,
    status: (i) => i.status,
    checked: (i) => i.lastSearchedAt || '',
  }[L.sort.key] || ((i) => i.label);
  return list.sort((a, b) => {
    const x = key(a), y = key(b);
    return (compareValues(x, y) || textCompare(a.label, b.label)) * L.sort.dir;
  });
}

// U smíšené série: kolik epizod je na tom líp než nejhorší ("1/6 ep. EN")
function epsMixed(counts, tier) {
  if (!counts) return '';
  const total = counts.reduce((a, b) => a + b, 0);
  const better = [3, 2, 1].filter((t) => t > tier && counts[t]);
  if (!better.length) return '';
  return `<span class="chip" title="${t('library.mixedTip', { list: [3, 2, 1, 0].filter((x) => counts[x]).map((x) => `${TIER[x]}: ${counts[x]}`).join(', ') })}">${better.map((x) => t('library.epsAlready', { n: counts[x], total, tier: TIER[x] })).join(' · ')}</span>`;
}

function epsBar(counts) {
  if (!counts) return '';
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  return `<div class="eps" title="${t('library.epsTip', { list: [3, 2, 1, 0].map((x) => `${TIER[x]} ${counts[x]}`).join(', ') })}">${[3, 2, 1, 0].filter((t) => counts[t]).map((t) => `<div style="flex:${counts[t] / total};background:var(--t${t})"></div>`).join('')}</div>`;
}

function libRow(i) {
  const lr = i.lastResult;
  const checked = lr?.error
    ? `<span class="warn-text" title="${esc(lr.error)}">${icon('alert')}${t('common.errorWord')}</span>`
    : i.lastSearchedAt ? `<span title="${esc(fullDate(i.lastSearchedAt))}">${ago(i.lastSearchedAt)}</span>` : '<span class="muted">–</span>';
  return `<tr data-key="${esc(i.key)}" tabindex="0">
    <td class="hide-m">${i.poster ? `<img class="thumb" loading="lazy" src="${esc(i.poster)}" alt="" onerror="this.style.visibility='hidden'">` : '<div class="thumb"></div>'}</td>
    <td class="t-name">${esc(i.label)}${i.originalLanguage && i.originalLanguage !== LANG.secName ? `<small>${t('common.original', { lang: esc(i.originalLanguage) })}</small>` : ''}${i.want ? `<small>${wantText(i.want)}</small>` : ''}${i.codec ? `<small>${codecText(i.codec)}</small>` : ''}${i.current.extraMissing?.length ? `<small>${t('library.extraMissing', { langs: esc(i.current.extraMissing.map((x) => langLabel(x)).join(', ')) })}</small>` : ''}${i.current.truncated ? `<small class="sync-warn" title="${esc(truncTitle())}">${icon('alert')}${esc(truncText(i.current.truncated))}</small>` : ''}${i.sync?.warn ? `<small class="sync-warn" title="${esc(t('library.syncTip', { ...LP, lag: syncLagSentence(i.sync.offsetMs).toLowerCase() }))}">${icon('alert')}${esc(syncWarnText(i.sync))}</small>` : ''}<small class="show-m"><span class="status s-${i.status}">${STATUS[i.status] || i.status}</span></small></td>
    <td>${tierChip(i.current.tier, i.originalLanguage)}${epsBar(i.current.tierCounts)}</td>
    <td class="hide-m"><div class="audio" title="${esc(i.current.audio)}">${esc(i.current.audio)}${i.current.audioSource === 'nazev' ? ` <span class="chip warn">${t('common.guess')}</span>` : ''}${i.current.audioSource === 'poslech' ? ` <span class="chip ok" title="${esc(t('library.tagTip', { tag: i.current.tagAudio || '?' }))}">${t('library.bySpeech')}</span>` : heard(i) ? ` <span class="heard" title="${esc(t('library.heardTip'))}">${icon('headphones')}</span>` : ''}</div></td>
    <td class="hide-m nowrap">${esc(i.current.quality)}${i.current.vcodecName && i.current.vcodecName !== '?' ? `<small class="muted">${esc(i.current.vcodecName)}</small>` : ''}</td>
    <td class="hide-m"><span class="status s-${i.status}">${STATUS[i.status] || i.status}</span></td>
    <td class="hide-m nowrap small">${checked}</td>
    <td><div class="row-actions">
      <button class="icon-btn sm ${i.watch ? 'on' : ''}" data-act="watch" data-key="${esc(i.key)}" title="${i.watch ? t('library.watchOn') : t('library.watchOff')}${i.app === 'sonarr' ? ` ${t('common.wholeSeries')}` : ''}" aria-pressed="${Boolean(i.watch)}" aria-label="${t('library.watch')}">${icon('eye')}</button>
      <button class="icon-btn sm" data-act="recheck" data-key="${esc(i.key)}" title="${t('common.searchNow')}" aria-label="${t('common.searchNow')}">${icon('search')}</button>
    </div></td>
  </tr>`;
}

// --- Hromadná kontrola a poslech ----------------------------------------------------
// Ověřeno poslechem (pro aktuální soubory)
const heard = (i) => Boolean(i.langCheck && !i.langCheck.error);

// Odhad délky poslechu: průměr z už ověřených položek (film ~1 soubor, série 3 epizody)
function listenSec(items) {
  const avg = (app, dflt) => {
    const ms = S.items.filter((i) => i.app === app && heard(i) && i.langCheck.ms).map((i) => i.langCheck.ms);
    return ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length / 1000 : dflt;
  };
  const per = { radarr: avg('radarr', 25), sonarr: avg('sonarr', 75) };
  return items.reduce((a, i) => a + (per[i.app] || 30), 0);
}

function duration(sec) {
  if (sec < 90) return t('duration.fewMinutes');
  if (sec < 3600) return t('count.minutes', { count: Math.round(sec / 60) });
  const h = sec / 3600;
  return h < 10 ? `${(Math.round(h * 2) / 2).toLocaleString(I18N.locale)} h` : t('count.hours', { count: Math.round(h) });
}

// Pruh v Knihovně: kolik je ověřeno poslechem a průběh hromadného poslechu
function renderListen(scope) {
  const el = $('#lib-listen');
  if (!el) return;
  const q = S.ov?.langQueue || {};
  if (!S.ov?.speech) { el.hidden = true; return; }
  const done = scope.filter(heard).length;
  const total = scope.length || 1;
  const running = q.queued > 0;
  const left = running && S.items.length ? (listenSec(S.items) / S.items.length) * q.queued : 0;
  el.hidden = false;
  el.classList.toggle('on', running);
  el.innerHTML = `
    <span class="listen-ic">${icon('headphones', running ? 'pulse-ic' : '')}</span>
    <div class="listen-main">
      ${running
        ? `<div class="listen-line"><b>${t('listen.running', { n: q.done + (q.current ? 1 : 0), total: q.total })}</b><span class="muted"> · ${q.current ? esc(q.current) : t('listen.continuing')}</span></div>
           <small>${t('listen.left', { dur: duration(left) })}${q.corrected ? ` · <span class="warn-text">${t('listen.corrected', { n: q.corrected })}</span>` : ''}${q.failed ? ` · ${t('listen.failed', { n: q.failed })}` : ''}</small>`
        : `<div class="listen-line"><b>${t('listen.verified', { n: done, total: scope.length })}</b></div>
           <small>${done === scope.length ? t('listen.allOk') : t('listen.restByTags')}</small>`}
      <span class="listen-bar"><i style="width:${((running ? q.done / (q.total || 1) : done / total) * 100).toFixed(1)}%"></i></span>
    </div>
    ${running
      ? `<button class="btn sm ghost" data-act="listencancel">${t('listen.stop')}</button>`
      : done < scope.length ? `<button class="btn sm ghost" data-act="lunverified" aria-pressed="${S.lib.unverified}">${S.lib.unverified ? t('listen.showAll') : t('listen.showUnverified')}</button>` : ''}`;
}

// Dialog hromadné kontroly – vrací zvolenou akci, nebo null
function bulkDialog() {
  const dlg = $('#bulk');
  const scope = S.items.filter((i) => !S.lib.app || i.app === S.lib.app);
  const where = t({ radarr: 'bulk.scope.movies', sonarr: 'bulk.scope.series' }[S.lib.app] || 'bulk.scope.all');
  const sec = S.settings?.settings?.searchIntervalSec || 90;
  const q = S.ov?.langQueue || {};
  const model = S.settings?.settings?.speechModel;
  const unheard = scope.filter((i) => !heard(i));
  const opts = [];
  if (S.ov?.speech) {
    opts.push({ group: t('bulk.group.listen') },
      { v: 'listen', n: unheard.length, t: t('bulk.listen.title'), d: t('bulk.listen.text'),
        time: listenSec(unheard), badge: unheard.length ? t('bulk.recommended') : '' },
      { v: 'listen-all', n: scope.length, t: t('bulk.listenAll.title'),
        d: t(model ? 'bulk.listenAll.textModel' : 'bulk.listenAll.text', { model }), time: listenSec(scope) });
  }
  opts.push({ group: t('bulk.group.search') });
  for (const tier of [1, 2]) {
    const n = scope.filter((i) => i.current.tier <= tier).length;
    opts.push({ v: `search-${tier}`, n, t: t(tier === 1 ? 'bulk.search1.title' : 'bulk.search2.title', LP),
      d: t(tier === 1 ? 'bulk.search1.text' : 'bulk.search2.text', LP), time: n * sec });
  }
  const first = opts.find((o) => o.v && o.n);
  $('#bulk-body').innerHTML = `
    <p>${t('bulk.intro', { where, items: t('count.items', { count: scope.length }) })}</p>
    ${q.queued ? `<p class="note">${icon('headphones')} ${t('bulk.alreadyRunning', { n: q.queued, total: q.total })}</p>` : ''}
    <div class="bulk-opts" role="radiogroup">
      ${opts.map((o) => (o.group ? `<div class="bulk-group">${esc(o.group)}</div>` : `
        <label class="bulk-opt ${o.n ? '' : 'off'}">
          <input type="radio" name="bulk" value="${o.v}" ${o === first ? 'checked' : ''} ${o.n ? '' : 'disabled'}>
          <span class="bulk-txt"><b>${esc(o.t)}${o.badge ? ` <span class="chip ok">${o.badge}</span>` : ''}</b><small>${esc(o.d)}</small></span>
          <span class="bulk-n"><b>${o.n}</b><small>${o.n ? `~${duration(o.time)}` : t('bulk.nothing')}</small></span>
        </label>`)).join('')}
    </div>`;
  $('#bulk-ok').disabled = !first;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => {
    resolve(dlg.returnValue === 'ok' ? dlg.querySelector('input[name="bulk"]:checked')?.value || null : null);
  }, { once: true }));
}

function renderLibrary(full = true) {
  const el = $('#view-library');
  const L = S.lib;
  const scope = S.items.filter((i) => !L.app || i.app === L.app);
  const counts = [0, 0, 0, 0];
  scope.forEach((i) => counts[i.current.tier]++);
  const total = scope.length || 1;
  const watched = scope.filter((i) => i.watch).length;
  const desync = scope.filter((i) => i.sync?.warn).length;
  const sc = S.ov?.syncCheck || {};
  // Měří se jen soubory s CZ i EN ověřenými ze stop (ne odhad z názvu, ne české dílo jen s CZ)
  const measurable = scope.filter((i) => i.syncable).length;
  const measured = scope.filter((i) => i.syncable && i.sync).length;
  const list = libFiltered();
  const movies = S.items.filter((i) => i.app === 'radarr').length;
  const seasons = S.items.length - movies;

  if (full || !$('#lib-table')) {
    el.innerHTML = `
      <div class="page-head">
        <div>
          <h1>${t('nav.library')}</h1>
          <p>${t('library.lead', { movies: t('count.movies', { count: movies }), seasons: t('library.countSeasons', { count: seasons }) })}</p>
        </div>
        <div class="toolbar">
          <button class="btn" data-act="bulk" title="${t('library.bulkTitle')}">${icon('layers')}${t('library.bulk')}</button>
          <button class="icon-btn" data-act="sync" title="${t('library.syncTitle')}" aria-label="${t('library.syncLabel')}">${icon('refresh')}</button>
        </div>
      </div>
      <div class="stats" id="lib-stats"></div>
      <div class="listen" id="lib-listen" hidden></div>
      <div class="toolbar" style="margin-bottom:12px">
        <label class="search"><span class="sr-only">${t('common.search')}</span>${icon('search')}<input class="input" id="lib-q" type="search" placeholder="${t('library.searchPlaceholder')}" value="${esc(L.q)}"></label>
        <div class="segmented" role="group" aria-label="${t('library.typeLabel')}">
          ${[['', t('common.all')], ['radarr', t('library.movies')], ['sonarr', t('library.series')]].map(([v, l]) => `<button data-act="lapp" data-v="${v}" aria-pressed="${L.app === v}">${l}</button>`).join('')}
        </div>
        <select class="select" id="lib-status" aria-label="${t('common.status')}">
          <option value="">${t('library.anyStatus')}</option>
          ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${L.status === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
        <span id="lib-fixall"></span>
        <span class="spacer"></span>
        <span class="muted small" id="lib-count"></span>
      </div>
      <div class="table-wrap"><div class="table-scroll"><table class="lib" id="lib-table">
        <thead><tr>
          <th class="hide-m"></th>
          <th data-sort="label">${t('library.col.title')}</th><th data-sort="tier">${t('common.language')}</th><th class="hide-m">${t('common.audioTracks')}</th>
          <th class="hide-m" data-sort="quality">${t('common.quality')}</th><th class="hide-m" data-sort="status">${t('common.status')}</th><th class="hide-m" data-sort="checked">${t('library.col.checked')}</th><th></th>
        </tr></thead><tbody></tbody></table></div><div class="more" id="lib-more" hidden></div></div>`;
    $('#lib-q').addEventListener('input', (e) => { L.q = e.target.value; L.limit = 200; renderLibrary(false); });
    $('#lib-status').addEventListener('change', (e) => { L.status = e.target.value; L.limit = 200; renderLibrary(false); });
  }

  // Jak daleko je knihovna od cíle – věta a pruh, který je zároveň filtr
  const props = scope.filter((i) => i.status === 'proposal').length;
  const wrong = scope.filter((i) => i.langFixable).length;
  const unheard = S.ov?.speech ? scope.filter((i) => !heard(i)).length : 0;
  const pct = Math.round((counts[3] / total) * 100);
  const attn = [
    ['lprop', L.status === 'proposal', t('status.proposal'), props, ''],
    ['lwrong', L.wrong, t('library.chip.wrong'), wrong, 'warn'],
    ['ldesync', L.desync, t('library.stat.desync'), desync, 'warn'],
    ['lunverified', L.unverified, t('library.chip.unheard'), unheard, ''],
    ['lwatched', L.watched, t('library.stat.watched'), watched, ''],
  ];
  $('#lib-stats').innerHTML = `
    <div class="card goal">
      <div class="goal-head"><h2>${t('library.headline', { ok: counts[3], total: scope.length, tier: esc(TIER_LONG[3]) })}</h2><span class="muted">${t('library.headlineSub', { pct })}</span></div>
      <div class="goalbar" role="group" aria-label="${t('common.language')}">${[3, 2, 1, 0].filter((x) => counts[x]).map((x) => `<button type="button" data-act="ltier" data-t="${x}" aria-pressed="${L.tier === String(x)}" style="flex:${counts[x]} 1 0;background:var(--t${x})" title="${esc(TIER_LONG[x])}: ${counts[x]}" aria-label="${esc(TIER_LONG[x])}: ${counts[x]}">${counts[x]}</button>`).join('')}</div>
      <div class="goal-legend">${[3, 2, 1, 0].map((x) => `<span><i style="background:var(--t${x})"></i>${esc(TIER_LONG[x])}</span>`).join('')}</div>
    </div>
    <div class="attn" role="group" aria-label="${t('library.attnLabel')}">${attn.filter((x) => x[3] || x[1]).map(([act, on, label, n, cls]) => `<button type="button" class="attn-chip ${cls}" data-act="${act}" aria-pressed="${Boolean(on)}">${esc(label)} <b>${n}</b></button>`).join('')}
      <span class="muted small attn-sync" title="${esc(sc.checking ? t('library.measuringNow', { name: sc.checking }) : sc.enabled === false ? t('library.stat.syncOff') : t('library.stat.syncInfo', LP))}">${measurable ? t('library.stat.measured', { n: measured, total: measurable }) : ''}</span></div>`;
  $$('#lib-table th[data-sort]').forEach((th) => {
    th.innerHTML = th.textContent.replace(/[↑↓]/g, '').trim() + (L.sort.key === th.dataset.sort ? ` <span class="arrow">${L.sort.dir > 0 ? '↑' : '↓'}</span>` : '');
    th.setAttribute('aria-sort', L.sort.key === th.dataset.sort ? (L.sort.dir > 0 ? 'ascending' : 'descending') : 'none');
  });
  renderListen(scope);
  $('#lib-count').textContent = t('library.count', { n: list.length, total: S.items.length });
  const fixable = L.desync ? list.filter(syncFixable) : [];
  $('#lib-fixall').innerHTML = fixable.length ? `<button class="btn primary" data-act="syncfixall" title="${t('library.fixAllTitle')}">${icon('zap')}${t('library.fixAll', { n: fixable.length })}</button>` : '';
  $('#lib-table tbody').innerHTML = list.length
    ? list.slice(0, L.limit).map(libRow).join('')
    : `<tr><td colspan="8"><div class="empty" style="padding:40px">${t('library.noMatch')}</div></td></tr>`;
  const more = $('#lib-more');
  more.hidden = list.length <= L.limit;
  more.innerHTML = `<button class="btn ghost" data-act="lmore">${t('library.more', { n: Math.min(200, list.length - L.limit) })}</button>`;
}

// --- Detail položky ---------------------------------------------------------------
const STAT_LABELS = {
  total: t('drawer.stat.total'), notBetter: t('drawer.stat.notBetter'), dead: t('drawer.stat.dead'), junk: t('drawer.stat.junk'), rejected: t('drawer.stat.rejected'),
  res: t('drawer.stat.res'), size: t('drawer.stat.size'), ignored: t('drawer.stat.ignored'), notPack: t('drawer.stat.notPack'), multiSeason: t('drawer.stat.multiSeason'),
};

// Výsledek ověření jazyka poslechem (whisper) v detailu položky
// Kódy jazyků (ISO 639-1) → název v jazyce UI; 'other' = jazyk mimo tabulku
const LANG_NAME = (code) => (code === 'other' ? t('langcheck.otherLang') : code ? langName(code) : null);
function langCheckHtml(it) {
  if (!S.ov?.speech) return '';
  const lc = it.langCheck;
  const btn = `<button class="btn sm" data-act="verifylang" data-key="${esc(it.key)}">${icon('search')}${lc ? t('langcheck.again') : t('langcheck.verify')}</button>`;
  if (it.langChecking) return `<div class="d-sec"><h4>${t('langcheck.title')}</h4><p class="note">${icon('refresh', 'spin')} ${t('langcheck.listening')}</p></div>`;
  if (!lc) return `<div class="d-sec"><h4>${t('langcheck.title')}</h4><p class="note" style="margin:0 0 8px">${t('langcheck.intro')}</p>${btn}</div>`;
  if (lc.error) return `<div class="d-sec"><h4>${t('langcheck.title')}</h4><p class="warn-text">${icon('alert')}${esc(lc.error)}</p>${btn}</div>`;
  const rows = (lc.files || []).map((f) => `
    ${lc.files.length > 1 ? `<dt class="mono" style="grid-column:1/-1;margin-top:4px">${esc(f.name)}</dt>` : ''}
    ${f.tracks.map((tr, i) => `<dt>${t('langcheck.track', { n: i + 1 })}${tr.title ? ` <span class="muted small">${esc(tr.title)}</span>` : ''}</dt><dd>
      ${t('langcheck.tag', { lang: esc(LANG_NAME(tr.tag) || t('langcheck.noTag')) })} · ${t('langcheck.heard', { lang: tr.detected ? `${esc(langName(tr.detected))} <span class="muted small">(${t('langcheck.confidence', { pct: Math.round((tr.confidence || 0) * 100), n: tr.samples })})</span>` : `<span class="muted">${t('langcheck.noSpeech')}</span>` })}
      ${tr.corrected ? `<span class="chip warn">${t('langcheck.correctedTo', { lang: esc(LANG_NAME(tr.used) || tr.used) })}</span>` : ''}</dd>`).join('')}`).join('');
  return `<div class="d-sec"><h4>${t('langcheck.title')}</h4>
    <p style="margin:0 0 8px">${lc.corrected ? `<span class="warn-text">${icon('alert')}${t('langcheck.wrong', { tier: `<b>${czOrig(lc.tier, it.originalLanguage) ? PRI_ORIG_PAREN : TIER[lc.tier]}</b>` })}</span>` : `<span class="chip ok">${icon('check')}${t('langcheck.ok')}</span>`}
      <span class="muted small">${ago(lc.at)}${lc.sampled > 1 ? `, ${t('langcheck.sampled', { n: lc.sampled })}` : ''}</span></p>
    <dl class="kv">${rows}</dl>
    <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">${btn}${it.langFixable && !['fixing', 'downloading'].includes(it.status) ? `<button class="btn sm primary" data-act="langfix" data-key="${esc(it.key)}" title="${esc(t('langfix.btnTitle'))}">${icon('zap')}${t('langfix.btn')}</button>` : ''}</div></div>`;
}

// Donory, se kterými sloučení zvuku neprošlo – znovu se nestahují (ani pod jiným indexerem / magnetem)
function badDonorsHtml(it) {
  if (!it.badDonors?.length) return '';
  return `<div class="d-sec"><h4>${t('badDonors.title')}</h4>
    <p class="note" style="margin:0 0 8px">${t('badDonors.text')}</p>
    <ul class="results bad-donors">${it.badDonors.map((b) => `<li class="bad">${icon('ban')}<div>
      <span class="mono">${esc(b.title)}</span>
      <small class="muted">${esc(b.reason || '')} · <span title="${esc(fullDate(b.at))}">${ago(b.at)}</span>${b.times > 1 ? ` · ${t('badDonors.times', { n: b.times })}` : ''}</small></div>
      <button class="btn ghost sm" data-act="unbaddonor" data-id="${esc(b.id)}" title="${esc(t('badDonors.unblockTitle'))}">${t('badDonors.unblock')}</button></li>`).join('')}</ul></div>`;
}

// Co s položkou udělat dál – jedna doporučená akce nahoře v detailu (nic, když je všechno v pořádku)
function nextStep(it) {
  const busyNow = ['fixing', 'downloading'].includes(it.status);
  const prop = S.proposals.find((p) => p.status === 'pending' && (p.itemKeys || [p.itemKey]).includes(it.key));
  let body = null;
  if (busyNow) return '';
  if (prop) body = [t('drawer.next.proposal'), `<button class="btn primary sm" data-act="gotoproposal" data-p="${prop.id}">${t('activity.need.open')}</button>`];
  else if (it.sync?.warn) body = [esc(syncWarnText(it.sync)), `<button class="btn primary sm" data-act="syncfix" data-key="${esc(it.key)}">${icon('zap')}${t('sync.fix')}</button>`];
  else if (it.langFixable) body = [t('drawer.next.tag'), `<button class="btn primary sm" data-act="langfix" data-key="${esc(it.key)}">${icon('zap')}${t('langfix.btn')}</button>`];
  if (!body) return '';
  return `<div class="d-next" role="status"><h4>${t('drawer.next.title')}</h4><p>${body[0]}</p><div>${body[1]}</div></div>`;
}

function renderDrawer() {
  const d = $('#drawer');
  const it = S.items.find((x) => x.key === S.drawer);
  if (!S.drawer || !it) { closeDrawer(); return; }
  // Celá sada data-* atributů: data-act sdílí všechna tlačítka skupiny, fokus by přeskočil na první z nich
  const focused = Object.entries(document.activeElement?.dataset || {})
    .map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}="${CSS.escape(v)}"]`).join('');
  const c = it.current;
  const lr = it.lastResult;
  const w = it.watch;
  const st = S.settings?.settings || {};
  const breakdown = lr?.stats ? Object.entries(lr.stats).filter(([k, v]) => v && STAT_LABELS[k]).map(([k, v]) => `<span class="chip">${v} ${STAT_LABELS[k]}</span>`).join('') : '';
  const redrawn = setHtml(d, `
    <div class="d-hero">
      ${poster(it.poster)}
      <div>
        <h2 id="drawer-title">${esc(it.label)}</h2>
        <div class="p-meta"><span>${it.app === 'sonarr' ? t('common.series') : t('common.movie')}</span>${it.originalLanguage ? `<span class="sep"></span><span>${t('common.original', { lang: esc(it.originalLanguage) })}</span>` : ''}</div>
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">${tierChip(c.tier, it.originalLanguage)}<span class="status s-${it.status}">${STATUS[it.status] || it.status}</span></div>
      </div>
      <button class="icon-btn d-close" data-act="close" aria-label="${t('common.close')}">${icon('x')}</button>
    </div>
    <div class="d-body">
      ${nextStep(it)}
      <div class="d-sec">
        <h4>${t('drawer.inLibrary')}</h4>
        <dl class="kv">
          <dt>${t('common.language')}</dt><dd>${czOrig(c.tier, it.originalLanguage) ? esc(t('drawer.priOriginal', { name: ucFirst(langName(LANG.pri)) })) : TIER_LONG[c.tier]}${c.audioSource === 'nazev' ? ` <span class="chip warn">${t('drawer.nameGuess')}</span>` : c.audioSource === 'poslech' ? ` <span class="chip ok">${icon('check')}${t('common.verifiedBySpeech')}</span>` : ` <span class="muted small">${t('drawer.byTags')}</span>`}</dd>
          <dt>${t('common.audioTracks')}</dt><dd class="mono">${esc(c.audio)}</dd>
          ${c.extraMissing?.length ? `<dt>${t('drawer.extraMissing')}</dt><dd>${c.extraMissing.map((x) => `<span class="chip warn">${esc(langLabel(x))}</span>`).join(' ')}</dd>` : ''}
          <dt>${t('common.quality')}</dt><dd>${esc(c.quality)}</dd>
          <dt>${t('codec.title')}</dt><dd>${c.vcodecName && c.vcodecName !== '?' ? esc(c.vcodecName) : `<span class="muted">${t('drawer.vcodecUnknown')}</span>`}</dd>
          ${c.truncated ? `<dt>${t('drawer.length')}</dt><dd><span class="chip warn" title="${esc(truncTitle())}">${icon('alert')}${t('drawer.truncated')}</span> ${esc(t('drawer.truncatedText', { file: c.truncated.fileMin, runtime: c.truncated.runtimeMin }))}</dd>` : ''}
          <dt>${t('drawer.size')}</dt><dd>${gb(c.size)}${c.files > 1 ? ` · ${t('count.files', { count: c.files })}` : ''}</dd>
          ${c.tierCounts ? `<dt>${t('drawer.episodes')}</dt><dd>${[3, 2, 1, 0].filter((x) => c.tierCounts[x]).map((x) => `${TIER[x]}: ${c.tierCounts[x]}`).join(' · ')}${epsBar(c.tierCounts)}</dd>` : ''}
        </dl>
      </div>
      ${syncSection(it)}
      <div class="d-sec">
        <h4>${t('drawer.watching')}</h4>
        <div class="watch-box">
          <div class="row"><div><b>${it.app === 'sonarr' ? t('drawer.watchSeries') : t('drawer.watchMovie')}</b><small>${t(it.app === 'sonarr' ? 'drawer.watchEverySeries' : 'drawer.watchEvery', { count: st.watchIntervalDays || 2, recheck: st.recheckDays || 14 })}${w?.origin === 'new' ? ` ${t(it.app === 'sonarr' ? 'drawer.autoOnSeries' : 'drawer.autoOnMovie', { date: new Date(w.since).toLocaleDateString(I18N.locale) })}` : ''}</small></div>
            <label class="switch"><input type="checkbox" data-act="dwatch" ${w ? 'checked' : ''} aria-label="${t('library.watch')}"><span></span></label></div>
          <div class="row"><div><b>${t('drawer.auto')}</b><small>${t('drawer.autoHelp', { n: st.autoMinSeeders ?? 10 })}</small></div>
            <label class="switch"><input type="checkbox" data-act="dauto" ${w?.auto ? 'checked' : ''} ${w ? '' : 'disabled'} aria-label="${t('drawer.autoLabel')}"><span></span></label></div>
        </div>
      </div>
      <div class="d-sec">
        <h4>${t('drawer.want')}</h4>
        <div class="segmented" role="group" aria-label="${t('drawer.want')}">
          ${WANT_OPTS.map(([v, label, help]) => `<button data-act="dwant" data-key="${esc(it.key)}" data-langs="${v}" title="${esc(help)}" aria-pressed="${(it.want?.join(',') || 'pri,sec') === v}">${label}</button>`).join('')}
        </div>
        <p class="muted small" style="margin:8px 0 0">${esc(WANT_OPTS.find(([v]) => v === (it.want?.join(',') || 'pri,sec'))[2])}.${it.app === 'sonarr' ? ` ${t('drawer.wantSeries')}` : ''}</p>
      </div>
      ${it.current?.langs?.length ? `<div class="d-sec">
        <h4>${t('drawer.altAudio')}</h4>
        <div class="alt-langs" role="group" aria-label="${t('drawer.altAudio')}">
          ${it.current.langs.map((l) => `<button class="btn ghost sm" data-act="daltaudio" data-key="${esc(it.key)}" data-lang="${esc(l)}" aria-pressed="${(it.altAudio || []).includes(l)}" title="${esc(t((it.altAudio || []).includes(l) ? 'drawer.altAudioStop' : 'drawer.altAudioFind', { lang: langLabel(l) }))}">${icon((it.altAudio || []).includes(l) ? 'check' : 'search')}<span>${esc(langLabel(l))}</span></button>`).join('')}
        </div>
        <p class="muted small" style="margin:8px 0 0">${t(it.altAudio?.length ? 'drawer.altAudioOn' : 'drawer.altAudioHelp')}</p>
      </div>` : ''}
      <div class="d-sec">
        <h4>${t('codec.title')}</h4>
        <div class="segmented" role="group" aria-label="${t('codec.wanted')}">
          ${CODEC_OPTS.map(([v, label, help]) => `<button data-act="dcodec" data-key="${esc(it.key)}" data-codec="${v}" title="${esc(help)}" aria-pressed="${(it.codec || '') === v}">${label}</button>`).join('')}
        </div>
        <p class="muted small" style="margin:8px 0 0">${esc(CODEC_OPTS.find(([v]) => v === (it.codec || ''))[2])}.${it.codec ? ` ${t('codec.note')}` : ''}${it.codec && it.app === 'sonarr' ? ` ${t('codec.series')}` : ''}</p>
      </div>
      ${langCheckHtml(it)}
      ${badDonorsHtml(it)}
      <div class="d-sec">
        <h4>${t('drawer.lastCheck')}</h4>
        ${it.lastSearchedAt ? `<p style="margin:0 0 8px">${ago(it.lastSearchedAt)} <span class="muted small">(${esc(fullDate(it.lastSearchedAt))})</span>${lr?.found != null ? ` – ${lr.found ? `<b>${t('count.suitable', { count: lr.found })}</b>` : t('drawer.nothingBetter')}` : ''}</p>` : `<p class="muted" style="margin:0">${t('drawer.notChecked')}</p>`}
        ${lr?.error ? `<p class="warn-text">${icon('alert')}${esc(lr.error)}</p>` : ''}
        ${breakdown ? `<div class="breakdown">${breakdown}</div>` : ''}
        ${it.ignoredUntil && Date.parse(it.ignoredUntil) > Date.now() ? `<p class="note">${t('drawer.ignoredUntil', { date: new Date(it.ignoredUntil).toLocaleDateString(I18N.locale) })}</p>` : ''}
      </div>
      <div class="d-actions">
        <button class="btn primary" data-act="recheck" data-key="${esc(it.key)}">${icon('search')}${t('common.searchNow')}</button>
        ${it.proposalId ? `<a class="btn" href="#p=${it.proposalId}" data-act="close">${icon('inbox')}${t('drawer.openProposal')}</a>` : ''}
        ${it.downloadId ? `<a class="btn" href="#activity" data-act="close">${icon('activity')}${t('drawer.downloadProgress')}</a>` : ''}
        ${it.status === 'ignored'
          ? `<button class="btn ghost" data-act="unignore" data-key="${esc(it.key)}">${t('drawer.unignore')}</button>`
          : `<button class="btn ghost danger" data-act="ignore" data-key="${esc(it.key)}">${icon('ban')}${t('drawer.ignore')}</button>`}
      </div>
    </div>`);
  if (redrawn && focused) $(focused, d)?.focus();
}
function syncSection(it) {
  const sy = it.sync;
  const sc = S.ov?.syncCheck || {};
  if (!it.syncable && !sy?.ok) return '';
  const measuring = it.syncQueued;
  const when = sy?.at ? `<span title="${esc(fullDate(sy.at))}">${ago(sy.at)}</span>` : '';
  const progress = sy && sy.total > 1 ? ` · ${t('sync.measuredOf', { n: sy.checked, count: sy.total })}` : '';
  let body;
  if (it.status === 'fixing') {
    body = `<p class="sync-line">${icon('refresh', 'spin')}${t('sync.fixRunning', { link: `<a href="#activity" data-act="close">${t('sync.activityLink')}</a>` })}</p>`;
  } else if (sy?.warn) {
    body = `<div class="sync-box warn">
        <div class="sync-head">${icon('alert')}<b>${esc(syncWarnText(sy))}</b></div>
        <p>${syncLagSentence(sy.offsetMs)}${sy.matched ? `, ${t('sync.matchedMeasured', { n: esc(sy.matched) })}` : ''}${when ? ` · ${t('sync.measuredAgo', { when })}` : ''}${progress}.</p>
        ${sy.badFiles?.length > 1 ? `<ul class="results">${sy.badFiles.map((f) => `<li class="bad">${icon('alert')}<span class="mono">${esc(f.name)}</span><span class="muted">${Math.abs(f.offsetMs)} ms</span></li>`).join('')}</ul>` : ''}
        <p class="note">${t('sync.fixNote', { p: LANG.P, app: it.app === 'sonarr' ? 'Sonarr' : 'Radarr' })}</p>
      </div>`;
  } else if (sy?.ok) {
    body = `<p class="sync-line ok">${icon('check')}${t('sync.ok', { ms: Math.abs(sy.offsetMs) })}${sy.matched ? `, ${t('sync.matched', { n: esc(sy.matched) })}` : ''}${when ? ` · ${when}` : ''}${progress}</p>
      ${sy.fixedFrom != null ? `<p class="note">${t('sync.fixedFrom', { ms: Math.abs(sy.fixedFrom), lag: syncLag(sy.fixedFrom) })}</p>` : ''}`;
  } else if (sy) {
    body = `<p class="sync-line muted">${icon('alert')}${t('sync.failed')}${sy.reason ? `: ${esc(sy.reason)}` : ''}${when ? ` · ${when}` : ''}</p>`;
  } else {
    body = `<p class="sync-line muted">${sc.enabled === false ? t('sync.bgOff') : t('sync.bgWaiting')}</p>`;
  }
  const canFix = sy?.warn && !['fixing', 'downloading'].includes(it.status);
  return `<div class="d-sec">
    <h4>${t('sync.title')}</h4>
    ${body}
    ${it.status === 'fixing' ? '' : `<div class="d-actions" style="margin-top:10px">
      ${canFix ? `<button class="btn primary" data-act="syncfix" data-key="${esc(it.key)}">${icon('zap')}${t('sync.fix')}</button>` : ''}
      ${measuring
        ? `<span class="chip accent">${icon('refresh', 'spin')}${t('sync.measuring')}</span>`
        : `<button class="btn ${canFix ? 'ghost' : ''} sm" data-act="synccheck" data-key="${esc(it.key)}" title="${t('sync.checkTitle')}">${icon('refresh')}${sy ? t('sync.checkAgain') : t('sync.checkNow')}</button>`}
    </div>`}
  </div>`;
}
// Vrací, jestli se detail otevřel (položka existuje)
async function openDrawer(key) {
  // Položka přibyla až po načtení seznamu (nový film hned s návrhem) – nejdřív ji načíst. Bez ní by se vysunul
  // prázdný panel nebo detail naposledy otevřené položky, jehož tlačítka by platila pro ni.
  if (!S.items.some((x) => x.key === key)) S.items = await api('GET', 'items').catch(() => S.items);
  if (!S.items.some((x) => x.key === key)) return false;
  S.drawer = key;
  renderDrawer();
  $('#drawer-backdrop').hidden = false;
  const d = $('#drawer');
  d.classList.add('open');
  d.setAttribute('aria-hidden', 'false');
  setTimeout(() => $('.d-close', d)?.focus(), 60);
  return true;
}
function closeDrawer() {
  if (!S.drawer && !$('#drawer').classList.contains('open')) return;
  const key = S.drawer;
  S.drawer = null;
  $('#drawer-backdrop').hidden = true;
  const d = $('#drawer');
  d.classList.remove('open');
  d.setAttribute('aria-hidden', 'true');
  if (key) $(`#lib-table tr[data-key="${CSS.escape(key)}"]`)?.focus();
}
$('#drawer-backdrop').addEventListener('click', closeDrawer);

// ===================================================================================
// Aktivita
// ===================================================================================
const DL_STEPS = [t('activity.step.sent'), t('activity.step.download'), t('activity.step.import'), t('activity.step.langCheck')];
const MERGE_STEPS = [t('activity.step.downloadAudio'), t('activity.step.checkTracks'), t('activity.step.import'), t('activity.step.verify')];
const SYNCFIX_STEPS = [t('activity.step.measure'), t('activity.step.fix'), t('activity.step.import'), t('activity.step.done')];
const STATE_LABEL = {
  queued: t('activity.state.queued'), grabbed: t('activity.state.grabbed'), downloading: t('activity.state.downloading'), importing: t('activity.state.importing'), blocked: t('activity.state.blocked'),
  ready: t('activity.state.ready'), processing: t('activity.state.processing'), done: t('activity.state.done'), failed: t('activity.state.failed'), lost: t('activity.state.lost'), cancelled: t('activity.state.cancelled'),
};

function stepIndex(j) {
  if (j.type === 'syncfix') {
    const m = { queued: 0, importing: 2, blocked: 2, done: 4 };
    if (j.state in m) return m[j.state];
    return j.results?.length || j.phase === 'fix' || /vytvářím|ověřuji/.test(j.message || '') ? 1 : 0; // text jen u starších záznamů
  }
  const merge = j.type === 'merge';
  const map = merge
    ? { downloading: 0, ready: 1, processing: 1, importing: 2, blocked: 2, done: 4 }
    : { grabbed: 0, downloading: 1, importing: 2, blocked: 2, done: 4 };
  if (j.state in map) return map[j.state];
  if (merge) return j.results?.length || (j.progress || 0) >= 1 ? 1 : 0;
  return (j.progress || 0) >= 1 ? 2 : 1;
}

const jobSteps = (j) => (j.type === 'syncfix' ? SYNCFIX_STEPS : j.type === 'merge' ? MERGE_STEPS : DL_STEPS);
const jobKind = (j) => (j.active ? 'run' : j.state === 'done' ? 'done' : 'bad');
const jobEnd = (j) => j.finishedAt || j.grabbedAt;
const hhmm = (tm) => new Date(ts(tm)).toLocaleTimeString(I18N.locale, { hour: 'numeric', minute: '2-digit' });
// Zbývající čas z Radarru/Sonarru ("1.06:54:44") → "1 d 7 h"
function timeLeft(s) {
  const m = String(s).match(/^(?:(\d+)\.)?(\d+):(\d+):(\d+)/);
  if (!m) return s;
  const [d, h, min] = [Number(m[1] || 0), Number(m[2]), Number(m[3])];
  const D = t('time.dur.d', { n: d }), H = t('time.dur.h', { n: h });
  return d ? `${D}${h ? ` ${H}` : ''}` : h ? `${H}${min ? ` ${t('time.dur.min', { n: min })}` : ''}` : t('time.dur.min', { n: Math.max(1, min) });
}

// Opakované pokusy (retryOf) tvoří jednu řadu: v seznamu je jen poslední pokus, starší jsou v detailu
function jobChains(jobs) {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const chains = new Map();
  for (const j of jobs) {
    let r = j;
    for (let n = 0; r.retryOf && byId.has(r.retryOf) && n < 50; n++) r = byId.get(r.retryOf);
    if (!chains.has(r.id)) chains.set(r.id, []);
    chains.get(r.id).push(j);
  }
  return [...chains].map(([id, list]) => {
    list.sort((a, b) => (a.attempt || 1) - (b.attempt || 1) || a.grabbedAt - b.grabbedAt);
    return { id, j: list.at(-1), tries: list.slice(0, -1).reverse() };
  });
}

function jobBadge(j) {
  if (j.active) return `<span class="j-ic run">${icon(j.type === 'syncfix' ? 'zap' : j.type === 'merge' ? 'merge' : 'download')}</span>`;
  const [cls, ic] = { done: ['ok', 'check'], cancelled: ['off', 'ban'], blocked: ['warn', 'alert'] }[j.state] || ['bad', 'x'];
  return `<span class="j-ic ${cls}" title="${esc(STATE_LABEL[j.state] || j.state)}">${icon(ic)}</span>`;
}

// Druhý řádek: co se právě děje / jak to dopadlo
function jobSub(j) {
  if (j.active) return `<span class="j-sub"><span class="state s-${j.state}">${STATE_LABEL[j.state] || j.state}</span>${j.message ? ` · ${esc(j.message)}` : ''}</span>`;
  if (j.state === 'done') {
    if (j.warning) return `<span class="j-sub warn">${esc(j.warning)}</span>`;
    const c = j.candidate || {};
    if (j.type === 'syncfix') return `<span class="j-sub">${esc(j.message || t('activity.sub.syncFixed'))}</span>`;
    if (j.type === 'merge') return `<span class="j-sub">${t('activity.sub.trackAdded')}${j.result?.quality || j.prev?.quality ? ` · ${esc(j.result?.quality || j.prev.quality)}` : ''}</span>`;
    const q = j.result?.quality || c.quality || '';
    const from = j.prev?.quality && j.prev.quality !== q && !j.prev.quality.includes('|') ? `${esc(j.prev.quality)} → ` : '';
    return `<span class="j-sub">${from}${esc(q)}${j.size || c.size ? ` · ${gb(j.size || c.size)}` : ''}</span>`;
  }
  return `<span class="j-sub ${j.state === 'cancelled' ? '' : 'bad'}">${esc(j.message || STATE_LABEL[j.state] || j.state)}</span>`;
}

// Pravá část řádku: průběh u běžících, změna jazyka u hotových
function jobSide(j) {
  if (j.active) {
    const pct = Math.round((j.progress || 0) * 100);
    const indet = ['processing', 'ready', 'importing'].includes(j.state);
    return `<span class="j-side">${j.timeleft ? `<span class="hide-m" title="${t('activity.timeLeftTitle')}">${icon('clock')}${esc(timeLeft(j.timeleft))}</span>` : ''}
      <span class="progress ${indet ? 'indet' : ''}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></span>
      <span class="j-pct">${indet ? '' : `${pct} %`}</span></span>`;
  }
  if (j.state !== 'done' || j.type === 'syncfix') return '<span class="j-side"></span>';
  const to = j.result?.tier ?? j.candidate?.tier;
  if (j.first) return `<span class="j-side">${tierChip(to)}</span>`;
  return `<span class="j-side">${tierChip(j.prev?.tier)}${icon('arrow')}${tierChip(to)}</span>`;
}

function jobRow({ id, j, tries }, { clock = false } = {}) {
  const open = S.act.open.has(id);
  const typeChip = j.type === 'syncfix' ? `<span class="chip xs warn">${j.mode === 'langtags' ? t('activity.type.langfix') : t('activity.type.syncfixShort')}</span>` : j.type === 'merge' ? `<span class="chip xs accent">${t('activity.type.mergeShort')}</span>`
    : j.first ? `<span class="chip xs accent" title="${esc(t('activity.type.firstTitle'))}">${t('activity.type.first')}</span>` : '';
  const cancellable = j.active && !['processing', 'importing'].includes(j.state);
  const tm = j.active ? j.grabbedAt : jobEnd(j);
  return `<div class="jitem ${open ? 'open' : ''}">
    <div class="jrow">
      <button class="j-btn" data-act="jtoggle" data-id="${esc(id)}" aria-expanded="${open}">
        ${jobBadge(j)}
        <span class="j-main">
          <span class="j-title"><b>${esc(j.label)}</b>${typeChip}${j.auto && !j.first ? `<span class="chip xs">${t('activity.autoShort')}</span>` : ''}${tries.length ? `<span class="chip xs" title="${t('activity.retriedTitle')}">${t('activity.attemptNth', { n: tries.length + 1 })}</span>` : ''}</span>
          ${jobSub(j)}
        </span>
        ${jobSide(j)}
        <time title="${esc(fullDate(tm))}">${clock ? hhmm(tm) : ago(tm)}</time>
        ${icon('chevron')}
      </button>
      ${cancellable ? `<button class="icon-btn sm danger" data-act="cancel" data-id="${j.id}" title="${t('activity.cancel')}" aria-label="${t('activity.cancel')}">${icon('x')}</button>` : ''}
    </div>
    ${open ? jobDetail(j, tries) : ''}
  </div>`;
}

function jobDetail(j, tries) {
  const merge = j.type === 'merge';
  const fix = j.type === 'syncfix';
  const steps = jobSteps(j);
  const idx = stepIndex(j);
  const bad = ['failed', 'lost', 'blocked', 'cancelled'].includes(j.state);
  const c = j.candidate || {};
  const kind = c.set ? `<span class="chip">${icon('layers')}${t('activity.type.set')}</span>` : j.seasons?.length > 1 ? `<span class="chip">${icon('layers')}${t('activity.type.pack')}</span>` : '';
  const results = (j.results || []).map((r) => (fix && r.ok
    ? `<li class="ok">${icon('check')}<span><b>${esc(r.target)}</b> – ${r.skipped
      ? t('activity.fix.skipped', { ms: Math.abs(r.offsetMs) })
      : `${t('activity.fix.result', { p: LANG.P, ms: Math.abs(r.offsetMs), lag: syncLag(r.offsetMs), m: esc(r.matched || '?'), v: Math.abs(r.verifyMs), vm: esc(r.verifyMatched || '?') })}${(r.applied || []).length > 1 ? ` · ${t('activity.fix.shifted', { n: r.applied.length, p: LANG.P })}` : ''}`}</span></li>`
    : r.ok
    ? `<li class="ok">${icon('check')}<span><b>${esc(r.target)}</b> – ${r.skipped ? t('activity.merge.hasTrack') : `${t('activity.merge.offset', { ms: `${r.offsetMs > 0 ? '+' : ''}${r.offsetMs}` })}, ${t('sync.matched', { n: esc(r.matched || '?') })}${r.via ? ` (${esc(r.via)})` : ''}${r.langNote ? ` · ${esc(r.langNote)}` : ''}`}</span></li>`
    : `<li class="bad">${icon('x')}<span><b>${esc(r.target)}</b> – ${esc(r.reason)}</span></li>`)).join('');
  const parts = (j.parts || []).length > 1 ? `<ul class="results">${j.parts.map((p) => `<li class="${p.state === 'failed' ? 'bad' : 'ok'}">${icon(p.state === 'failed' ? 'x' : p.state === 'dismissed' || p.progress >= 1 ? 'check' : 'download')}<span class="mono">${esc(p.title)}</span><span class="muted">${p.state === 'failed' && p.reason ? t('activity.part.skipped', { reason: esc(p.reason) }) : `${Math.round((p.progress || 0) * 100)} %`}${p.history?.length ? t('activity.part.altSource', { indexer: p.indexer ? ` (${esc(p.indexer)})` : '', list: p.history.map((h) => `${esc(h.indexer || h.title)}: ${esc(h.reason)}`).join('; ') }) : ''}</span></li>`).join('')}</ul>` : '';
  const result = j.result ? tierChip(j.result.tier) : tierChip(c.tier);
  return `<div class="j-detail">
    <div class="o-title">${icon(j.app === 'sonarr' ? 'tv' : 'film')} ${esc(j.title)}</div>
    <div class="steps">${steps.map((s, i) => {
      const cls = i < idx || j.state === 'done' ? 'done' : i === idx ? (bad ? 'bad' : 'now') : '';
      return `<span class="step ${cls}"><i>${cls === 'done' ? icon('check') : cls === 'bad' ? '!' : i + 1}</i>${s}</span>`;
    }).join('')}</div>
    ${fix ? `<div class="job-meta">
      <span>${t('activity.fix.dub', { p: LANG.P, v: j.expectedMs != null ? `${Math.abs(j.expectedMs)} ms (${syncLag(j.expectedMs)})` : '?' })}</span>${icon('arrow')}<span>${(() => { const r = (j.results || []).find((x) => x.ok && !x.skipped); return r ? `${Math.abs(r.verifyMs)} ms` : j.state === 'done' ? t('activity.fix.unchanged') : '…'; })()}</span>
      <span>${esc(j.prev?.quality || '')}</span>
      <span title="${esc(fullDate(j.grabbedAt))}">${t('activity.started', { ago: ago(j.grabbedAt) })}</span>
    </div>` : `<div class="job-meta">
      ${kind}
      ${j.first ? `<span>${t('activity.noFileYet')}</span>` : `<span>${tierChip(j.prev?.tier)} ${esc(j.prev?.quality || '')}</span>`}${icon('arrow')}<span>${result} ${esc(j.result?.quality || (merge ? j.prev?.quality : c.quality) || '')}</span>
      ${c.indexer ? `<span>${esc(c.indexer)}</span>` : ''}
      ${c.seeders != null ? `<span class="seeds ${seedClass(c.seeders)}">${c.seeders} ${t('option.seeds')}</span>` : usenetDonor(c) && c.ageDays != null ? `<span>${t('activity.usenetAge', { n: c.ageDays })}</span>` : ''}
      <span>${gb(j.size || c.size)}</span>
      <span title="${esc(fullDate(j.grabbedAt))}">${t('activity.sent', { ago: ago(j.grabbedAt) })}</span>
      ${!j.active && j.finishedAt ? `<span title="${esc(fullDate(j.finishedAt))}">${t('activity.finished', { ago: ago(j.finishedAt) })}</span>` : ''}
    </div>`}
    ${j.message ? `<div class="job-msg">${esc(j.message)}</div>` : ''}
    ${j.offerPending ? `<div style="margin-top:8px"><a class="btn sm" href="#p=${esc(j.offerProposalId)}">${icon('inbox')}${t('activity.openOffer')}</a></div>` : ''}
    ${j.cancelledForeign?.length ? `<div class="note" style="margin-top:6px">${t('activity.cancelledForeign', { app: j.app === 'sonarr' ? 'Sonarr' : 'Radarr' })} <span class="mono">${j.cancelledForeign.map(esc).join(', ')}</span></div>` : ''}
    ${j.warning ? `<div class="warn-text" style="margin-top:6px">${icon('alert')}${esc(j.warning)}</div>` : ''}
    ${results ? `<ul class="results">${results}</ul>` : ''}
    ${parts}
    ${j.backupDir && !j.backupRemoved && (j.backupUntil || j.backupKeep) ? `<div class="note" style="margin-top:6px">${t('activity.backup', { when: j.backupKeep === 'forever' ? t('backups.forever') : t('backups.until', { date: new Date(j.backupUntil).toLocaleDateString(I18N.locale) }) })}: <span class="mono">${esc(j.backupDir)}</span> · <a href="#backups" data-act="tab" data-tab="backups">${t('nav.backups')}</a></div>` : ''}
    ${tries.length ? `<div class="j-tries"><div class="j-h">${t('activity.prevTries')}</div><ul class="results">${tries.map((p) => `<li class="bad">${icon('x')}<span><b>${t('activity.attemptNth', { n: p.attempt || 1 })}</b> · <span title="${esc(fullDate(jobEnd(p)))}">${ago(jobEnd(p))}</span> – ${esc(p.message || STATE_LABEL[p.state] || p.state)}<span class="o-title" style="display:block">${esc(p.title)}</span></span></li>`).join('')}</ul></div>` : ''}
  </div>`;
}

function dayLabel(tm) {
  const d = new Date(ts(tm)); d.setHours(0, 0, 0, 0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - d) / 86400e3);
  if (diff === 0) return t('time.today');
  if (diff === 1) return t('time.yesterdayDay');
  return d.toLocaleDateString(I18N.locale, { weekday: 'long', day: 'numeric', month: 'numeric', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}

function renderActivity(full = true) {
  const el = $('#view-activity');
  const A = S.act;
  if (full || !$('#act-list', el)) {
    el.innerHTML = `
      <div class="page-head">
        <div><h1>${t('nav.activity')}</h1>
        <p id="act-lead">${t('activity.lead')}</p></div>
      </div>
      <div class="toolbar" style="margin-bottom:16px">
        <label class="search"><span class="sr-only">${t('common.search')}</span>${icon('search')}<input class="input" id="act-q" type="search" placeholder="${t('library.searchPlaceholder')}" value="${esc(A.q)}"></label>
        <div class="segmented" role="group" aria-label="${t('common.status')}" id="act-seg"></div>
      </div>
      <div id="act-list"></div>`;
    $('#act-q', el).addEventListener('input', (e) => { A.q = e.target.value; A.limit = 60; renderActivity(false); });
  }
  const focused = document.activeElement?.closest?.('#act-list [data-act]');
  const focusSel = focused ? `[data-act="${focused.dataset.act}"][data-id="${CSS.escape(focused.dataset.id || '')}"]` : null;

  const q = fold(A.q.trim());
  const chains = jobChains(S.jobs).filter((c) => !q || fold(`${c.j.label} ${c.j.title}`).includes(q));
  const n = { all: chains.length, run: 0, done: 0, bad: 0 };
  for (const c of chains) n[jobKind(c.j)]++;
  $('#act-seg', el).innerHTML = [['all', t('common.all')], ['run', t('activity.filter.run')], ['done', t('activity.filter.done')], ['bad', t('activity.filter.bad')]]
    .map(([k, l]) => `<button data-act="afilter" data-f="${k}" aria-pressed="${A.f === k}">${l} <span class="muted">${n[k]}</span></button>`).join('');

  const shown = chains.filter((c) => A.f === 'all' || jobKind(c.j) === A.f);
  const run = shown.filter((c) => c.j.active);
  const hist = shown.filter((c) => !c.j.active).sort((a, b) => jobEnd(b.j) - jobEnd(a.j));
  let html = '';
  // Co čeká na uživatele: nedávno nevyšlo, pro položku teď nic neběží a pořád jí něco chybí
  const left = new Set(S.needLeft || []);
  const busyKeys = new Set(chains.filter((c) => c.j.active).map((c) => c.j.itemKey));
  const latest = new Map(); // poslední pokus u každé položky (bez ohledu na filtr)
  for (const c of chains.filter((x) => !x.j.active).sort((x, y) => jobEnd(y.j) - jobEnd(x.j))) if (!latest.has(c.j.itemKey)) latest.set(c.j.itemKey, c);
  const need = (A.f === 'all' || A.f === 'bad') ? [...latest.values()].filter((c) => {
    const it = S.items.find((i) => i.key === c.j.itemKey);
    return jobKind(c.j) === 'bad' && c.j.state !== 'cancelled' && !left.has(c.id) && !busyKeys.has(c.j.itemKey)
      && Date.now() - jobEnd(c.j) < 14 * 86400e3 && it && it.status !== 'ok' && it.status !== 'ignored';
  }).slice(0, 6) : [];
  $('#act-lead', el).textContent = t('activity.headline', { run: n.run, need: need.length, done: n.done });
  if (need.length) {
    html += `<div class="section-title need-title">${t('activity.need.title')} <span class="count-pill">${need.length}</span></div>
      <div class="need-grid">${need.map((c) => {
    const it = S.items.find((i) => i.key === c.j.itemKey);
    const prop = S.proposals.find((p) => p.status === 'pending' && (p.itemKeys || [p.itemKey]).includes(c.j.itemKey));
    return `<article class="card need">
        <div class="need-head"><h3>${esc(c.j.label)}</h3><small title="${esc(fullDate(jobEnd(c.j)))}">${ago(jobEnd(c.j))}</small></div>
        <p>${esc(c.j.message || STATE_LABEL[c.j.state] || c.j.state)}</p>
        <div class="need-actions">
          ${prop ? `<button class="btn primary sm" data-act="gotoproposal" data-p="${prop.id}">${t('activity.need.open')}</button>` : `<button class="btn primary sm" data-act="recheck" data-key="${esc(it.key)}">${icon('search')}${t('proposals.searchAgain')}</button>`}
          <button class="btn ghost sm" data-act="open" data-key="${esc(it.key)}">${t('proposals.detail')}</button>
          <button class="btn ghost sm" data-act="needleave" data-id="${esc(c.id)}">${t('activity.need.leave')}</button>
        </div></article>`;
  }).join('')}</div>`;
  }
  if (run.length) html += `<div class="section-title">${t('activity.filter.run')} <span class="count-pill">${run.length}</span></div><div class="card jlist">${run.map((c) => jobRow(c)).join('')}</div>`;
  else if (!q && A.f !== 'done' && A.f !== 'bad') html += `<div class="card empty" style="padding:28px">${icon('activity', 'xl')}<h3>${t('activity.empty.title')}</h3><p>${t('activity.empty.text')}</p></div>`;
  const groups = [];
  for (const c of hist.slice(0, A.limit)) {
    const label = dayLabel(jobEnd(c.j));
    if (groups.at(-1)?.label !== label) groups.push({ label, list: [] });
    groups.at(-1).list.push(c);
  }
  html += groups.map((g) => `<div class="section-title">${esc(g.label)} <span class="count-pill">${g.list.length}</span></div>
    <div class="card jlist">${g.list.map((c) => jobRow(c, { clock: true })).join('')}</div>`).join('');
  if (hist.length > A.limit) html += `<div class="more"><button class="btn ghost" data-act="amore">${t('library.more', { n: Math.min(60, hist.length - A.limit) })}</button></div>`;
  if (!shown.length && (q || A.f === 'done' || A.f === 'bad')) html += `<div class="card empty" style="padding:28px">${icon('search', 'xl')}<h3>${t('activity.noMatch.title')}</h3><p>${t('activity.noMatch.text')}</p></div>`;
  $('#act-list', el).innerHTML = html;
  if (focusSel) $(focusSel, el)?.focus();
}

// ===================================================================================
// Zálohy
// ===================================================================================
const DAY_MS = 86400e3;
const fmtDate = (tm) => new Date(tm).toLocaleDateString(I18N.locale);
const KEEP_OPTS = [['auto', t('backups.keep.auto')], ['30', t('backups.keep.days', { n: 30 })], ['90', t('backups.keep.days', { n: 90 })], ['365', t('backups.keep.year')], ['forever', t('backups.keep.forever')]];

function bkExpiry(b) {
  if (b.keep === 'orphan') return `<span class="muted">${t('backups.expiry.orphan')}</span>`;
  if (b.keep === 'forever') return `<span class="chip accent">${t('backups.forever')}</span>`;
  if (b.active) return `<span class="muted">${t('backups.expiry.active')}</span>`;
  if (S.backups?.deleteVerified && b.keep === 'auto' && b.check?.status === 'pending') return `${t('backups.expiry.afterVerify')}${b.expiresAt ? ` <span class="muted">(${t('backups.expiry.latest', { date: fmtDate(b.expiresAt) })})</span>` : ''}`;
  if (!b.expiresAt) return '<span class="muted">–</span>';
  // Podle kalendářních dní: co vyprší dnes večer, je „dnes“, ne „zítra“
  const days = calendarDays(b.expiresAt);
  const when = ts(b.expiresAt) <= Date.now() ? t('backups.expiry.nextCleanup') : days === 0 ? t('time.today').toLocaleLowerCase(I18N.locale) : days === 1 ? t('time.tomorrow') : t('time.inDays', { count: days });
  return `<span title="${esc(fullDate(b.expiresAt))}">${fmtDate(b.expiresAt)} <span class="muted">(${when})</span></span>${b.keep === 'custom' ? ` <span class="chip xs">${t('backups.customDate')}</span>` : ''}`;
}

// Sloučilo se? Stav úlohy a ověření výsledku v knihovně proti záloze (backups.js)
function bkCheckChip(b) {
  const c = b.check || {};
  const fix = b.type === 'syncfix';
  if (c.status === 'ok') return `<span class="chip ok" title="${esc(t('backups.check.okTitle', { date: fullDate(c.at) }))}">${icon('check')}${t(fix ? 'backups.check.okFix' : 'backups.check.okMerge')}</span>`;
  if (c.status === 'review' && b.state !== 'blocked') return `<span class="chip warn" title="${t('backups.check.reviewTitle')}">${icon('alert')}${t('backups.check.review')}</span>`;
  if (c.status === 'pending') return `<span class="chip" title="${t('backups.check.pendingTitle')}">${icon('clock')}${t(fix ? 'backups.check.pendingFix' : 'backups.check.pendingMerge')}</span>`;
  if (c.status === 'notMerged') return `<span class="chip" title="${t('backups.check.notMergedTitle')}">${t(fix ? 'backups.check.notFixed' : 'backups.check.notMerged')}</span>`;
  return '';
}

function bkCheckDetail(b) {
  const c = b.check || {};
  const issues = c.status === 'review' && b.state !== 'blocked' ? c.issues || [] : [];
  const notes = c.notes || [];
  if (!issues.length && !notes.length) return '';
  return `<ul class="results bk-issues">${issues.map((i) => `<li class="bad">${icon('alert')}<span>${i.file ? `<span class="mono">${esc(i.file)}</span>: ` : ''}${esc(i.msg)}</span></li>`).join('')}${notes.map((n) => `<li class="muted">${icon('layers')}<span>${esc(n)}</span></li>`).join('')}</ul>`;
}

// Přidaný zvuk ze sloučení: „přidán CZ zvuk · E-AC3 5.1 · posun +980 ms“
const CODEC_NAME = { ac3: 'AC3', eac3: 'E-AC3', dts: 'DTS', truehd: 'TrueHD', aac: 'AAC', flac: 'FLAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis' };
const chLabel = (n) => ({ 1: 'mono', 2: '2.0', 6: '5.1', 7: '6.1', 8: '7.1' })[n] || (n ? `${n} ch` : '');
const offLabel = (ms) => `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${Math.abs(ms) >= 1000 ? `${(Math.abs(ms) / 1000).toLocaleString(I18N.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s` : `${Math.abs(ms)} ms`}`;
function bkAdded(b) {
  const a = b.added;
  if (!a) return '';
  const tracks = a.tracks.map((tr) => [CODEC_NAME[tr.codec] || String(tr.codec).toUpperCase(), chLabel(tr.channels)].filter(Boolean).join(' ')).join(', ');
  const [lo, hi] = a.offsetMs || [];
  const off = a.offsetMs ? (lo === hi ? offLabel(lo) : t('backups.added.range', { from: offLabel(lo), to: offLabel(hi) })) : '';
  return `<span class="bk-added" title="${esc(off ? t('backups.added.titleOffset', { off }) : t('backups.added.title'))}">${icon('mic')}${t('backups.added.text', { lang: `<b>${esc(langLabel(a.lang))}</b>` })}${tracks ? ` · ${esc(tracks)}` : ''}${off ? ` · ${t('backups.added.offset', { off })}` : ''}</span>`;
}

function backupCard(b) {
  const shared = b.size - b.exclusive;
  const typeChip = b.type === 'syncfix' ? `<span class="chip warn">${icon('zap')}${b.mode === 'langtags' ? t('activity.type.langfix') : t('activity.type.syncfix')}</span>`
    : b.type === 'merge' ? `<span class="chip accent">${icon('merge')}${t('activity.type.merge')}</span>`
    : `<span class="chip">${t('backups.noRecord')}</span>`;
  const keepVal = b.keep === 'forever' ? 'forever' : b.keep === 'custom' ? 'custom' : 'auto';
  const opts = [...KEEP_OPTS.slice(0, 1), ...(b.keep === 'custom' ? [['custom', t('backups.keep.until', { date: fmtDate(b.expiresAt) })]] : []), ...KEEP_OPTS.slice(1)];
  return `<article class="card job backup" data-id="${esc(b.id)}">
    <div class="job-head">
      <div style="min-width:0">
        <h3 class="job-title">${icon(b.app === 'sonarr' ? 'tv' : b.app ? 'film' : 'archive')}${esc(b.label)}${typeChip}${bkCheckChip(b)}${b.state === 'blocked' ? `<span class="chip danger" title="${t('backups.blockedTitle')}">${t('backups.blocked')}</span>` : ''}${b.active ? `<span class="chip">${t('backups.jobRunning')}</span>` : ''}</h3>
        ${b.title ? `<div class="o-title">${esc(b.title)}</div>` : ''}
      </div>
      <div class="bk-actions">
        ${b.keep !== 'orphan' ? `<label class="sr-only" for="bk-keep-${esc(b.id)}">${t('backups.keepLabel')}</label>
        <select class="select sm" id="bk-keep-${esc(b.id)}" data-bk-keep="${esc(b.id)}" ${b.active ? 'disabled' : ''}>${opts.map(([v, l]) => `<option value="${v}" ${v === keepVal ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : ''}
        ${b.state === 'done' && !b.active && b.keep !== 'orphan' ? `<button class="btn sm" data-act="bkverify" data-id="${esc(b.id)}" title="${t('backups.verifyTitle')}">${icon('refresh')}${b.check?.status === 'pending' ? t('backups.verifyNow') : t('backups.verifyAgain')}</button>` : ''}
        <button class="btn sm danger" data-act="bkdelete" data-id="${esc(b.id)}" ${b.active ? 'disabled' : ''}>${icon('trash')}${t('common.delete')}</button>
      </div>
    </div>
    <div class="job-meta">
      <span title="${b.exclusive ? t('backups.freesTitle') : t('backups.hardlinkTitle')}"><b class="bk-size">${gb(b.exclusive) === '–' ? '0 GB' : gb(b.exclusive)}</b> ${t('backups.onDisk')}${shared ? ` · ${t('backups.sharedSize', { size: gb(shared) })}` : ''}</span>
      <span>${t('count.files', { count: b.files.length })}</span>
      ${bkAdded(b)}
      <span title="${esc(fullDate(b.createdAt))}">${t('backups.created', { ago: ago(b.createdAt) })}</span>
      <span>${icon('clock')} ${t('backups.deletes', { when: bkExpiry(b) })}</span>
    </div>
    ${bkCheckDetail(b)}
    <details class="history bk-files">
      <summary class="note">${icon('chevron')}${t('backups.filesAndPath')}</summary>
      <ul class="results">${b.files.map((f) => `<li class="ok"><span class="mono" style="flex:1;min-width:0;overflow-wrap:anywhere">${esc(f.name)}</span><span class="muted num">${gb(f.size)}</span>${f.shared ? `<span class="chip xs" title="${t('backups.fileSharedTitle')}">${t('backups.shared')}</span>` : ''}</li>`).join('')}</ul>
      <div class="note" style="margin-top:8px">${t('backups.folder', { dir: `<span class="mono">${esc(b.dir)}</span>` })} <button class="icon-btn sm" data-act="copy" data-text="${esc(b.dir)}" title="${t('backups.copyPath')}" aria-label="${t('backups.copyPath')}">${icon('copy')}</button></div>
    </details>
  </article>`;
}

function renderBackups() {
  const o = S.backups;
  if (!o) return;
  const shared = o.size - o.exclusive;
  const toReview = o.backups.filter((b) => b.check?.status === 'review');
  const rest = o.backups.filter((b) => b.check?.status !== 'review');
  const review = toReview.length;
  const next = o.backups.filter((b) => b.expiresAt && b.keep !== 'forever' && !b.active).sort((a, b) => a.expiresAt - b.expiresAt)[0];
  const over = o.maxBackupGB > 0 && o.exclusive > o.maxBackupGB * 1024 ** 3;
  const usedPct = o.maxBackupGB ? Math.min(100, (o.exclusive / (o.maxBackupGB * 1024 ** 3)) * 100) : 0;
  $('#view-backups').innerHTML = `
    <div class="page-head">
      <div><h1>${o.backups.length ? t(review ? 'backups.headlineReview' : 'backups.headline', { n: o.backups.length, review }) : t('nav.backups')}</h1>
      <p>${t('backups.lead')}</p></div>
      <div class="toolbar"><button class="btn" data-act="gosettings" data-sec="backups">${icon('settings')}${t('backups.retentionLink', { days: o.keepBackupDays, limit: o.maxBackupGB ? `${o.maxBackupGB} GB` : t('backups.noLimit') })}</button><button class="icon-btn" data-act="bkrefresh" title="${t('common.reload')}" aria-label="${t('common.reload')}">${icon('refresh')}</button></div>
    </div>
    <div class="stats bk-stats">
      <div class="stat"><span class="v">${o.backups.length}</span><span class="l">${t('backups.stat.count', { count: o.backups.length })} · ${t('count.files', { count: o.backups.reduce((n, b) => n + b.files.length, 0) })}</span></div>
      <div class="stat ${over ? 'warn' : ''}"><span class="v">${o.exclusive ? gb(o.exclusive) : '0 GB'}</span><span class="l">${t('backups.stat.used')}${o.maxBackupGB ? ` ${t('backups.stat.ofLimit', { n: o.maxBackupGB })}` : ''}</span>${o.maxBackupGB ? `<i class="bar" style="width:${usedPct.toFixed(1)}%;background:var(${over ? '--warn' : '--accent'})"></i>` : ''}</div>
      <div class="stat"><span class="v">${shared ? gb(shared) : '0 GB'}</span><span class="l">${t('backups.stat.shared')}</span></div>
      <div class="stat"><span class="v">${o.disk ? gb(o.disk.free) : '–'}</span><span class="l">${t('backups.stat.free')}${o.disk ? ` ${t('backups.stat.ofTotal', { total: gb(o.disk.total) })}` : ''}</span></div>
    </div>
    <p class="note bk-note">${t('backups.ret.lead', { n: o.blockedMinDays })}${next ? ` ${t('backups.ret.next', { name: `<b>${esc(next.label)}</b>`, date: fmtDate(next.expiresAt) })}` : ''}</p>
    ${o.backups.length ? `${toReview.length ? `<div class="section-title need-title">${t('backups.toReview')} <span class="count-pill">${toReview.length}</span></div>${toReview.map(backupCard).join('')}` : ''}
      ${rest.length ? `<div class="section-title">${toReview.length ? t('backups.others') : t('nav.backups')}</div>${rest.map(backupCard).join('')}` : ''}`
      : `<div class="card empty" style="padding:40px;margin-top:14px">${icon('archive', 'xl')}<h3>${t('backups.empty.title')}</h3><p>${t('backups.empty.text')} ${t('backups.folder', { dir: `<span class="mono">${esc(o.root)}</span>` })}</p></div>`}`;
}

async function loadBackups(force = false) {
  const o = await api('GET', 'backups');
  S.backups = o;
  // Volné místo se porovnává tak, jak se ukazuje: v bajtech se mění pořád a stránka by se co půl minuty
  // překreslila (zavřela by rozbalené soubory i otevřený výběr)
  if (changed('backups', { ...o, disk: o.disk && [gb(o.disk.free), gb(o.disk.total)] }) || force) renderBackups();
}

// ===================================================================================
// Log
// ===================================================================================
const LOG_FMT = new Intl.DateTimeFormat(I18N.locale, { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const LOG_LVL = { info: t('log.level.info'), warn: t('log.level.warn'), error: t('log.level.error') };
function renderLog(full = true) {
  const el = $('#view-log');
  if (full || !$('#log-list')) {
    el.innerHTML = `
      <div class="page-head"><div><h1>${t('nav.log')}</h1><p>${t('log.lead')}</p></div>
        <div class="toolbar">
          <label class="search"><span class="sr-only">${t('log.filter')}</span>${icon('search')}<input class="input" id="log-q" type="search" placeholder="${t('log.filterPlaceholder')}" value="${esc(S.logQ)}"></label>
          <div class="segmented" role="group" aria-label="${t('log.levelLabel')}">${[['all', t('common.all')], ['warn', t('log.warnings')], ['error', t('log.errors')]].map(([k, l]) => `<button data-act="loglevel" data-v="${k}" aria-pressed="${S.logLevel === k}">${l} <span class="muted"></span></button>`).join('')}</div>
        </div></div>
      <div class="log" id="log-list"></div>`;
    $('#log-q').addEventListener('input', (e) => { S.logQ = e.target.value; renderLog(false); });
  }
  const q = fold(S.logQ.trim()); // bez diakritiky jako v Knihovně: „pelisky“ najde i „Pelíšky“
  const list = S.log.filter((l) => (S.logLevel === 'all' || (S.logLevel === 'warn' ? l.level !== 'info' : l.level === 'error')) && (!q || fold(l.msg).includes(q)));
  const cnt = { all: S.log.length, warn: S.log.filter((l) => l.level !== 'info').length, error: S.log.filter((l) => l.level === 'error').length };
  $$('[data-act="loglevel"] .muted', el).forEach((x) => { x.textContent = cnt[x.parentElement.dataset.v] ?? ''; });
  // Stejná zpráva několikrát po sobě = jeden řádek s počtem
  const rows = [];
  for (const l of list) {
    const prev = rows.at(-1);
    if (prev && prev.l.level === l.level && prev.l.msg === l.msg) prev.n++;
    else rows.push({ l, n: 1 });
  }
  // „Název položky: zpráva“ → název vede do detailu položky
  const byLabel = new Map((S.items || []).map((i) => [i.label, i.key]));
  const text = (msg) => {
    const cut = labelCut(msg, (s) => byLabel.has(s));
    const key = cut > 0 ? byLabel.get(msg.slice(0, cut)) : null;
    return key ? `<button type="button" class="log-item" data-act="open" data-key="${esc(key)}">${esc(msg.slice(0, cut))}</button>${esc(msg.slice(cut))}` : esc(msg);
  };
  $('#log-list').innerHTML = rows.length
    ? rows.map(({ l, n }) => `<div class="log-row"><time datetime="${esc(l.t)}">${LOG_FMT.format(new Date(l.t))}</time><span class="lvl ${l.level}">${LOG_LVL[l.level] || l.level}</span><span>${text(l.msg)}</span>${n > 1 ? `<span class="log-n" title="${esc(t('log.folded', { n }))}">×${n}</span>` : ''}</div>`).join('')
    : `<div class="empty" style="padding:40px">${t('log.empty')}</div>`;
}

// ===================================================================================
// Nastavení
// ===================================================================================
// Sekce → skupiny → pole. Pole: k (klíč), label, help, unit, min/max/step,
// kind ('choice' = karty s popisem, 'res' = rozsah rozlišení, 'list' = seznam oddělený čárkou),
// dep (platí jen se zapnutým jiným polem), need (vyžaduje službu z .env), warn (riskantní volba), restart
const RES = [[480, '480p'], [576, '576p'], [720, '720p · HD'], [1080, '1080p · Full HD'], [2160, '2160p · 4K']];
const TORRENT_KEYS = ['mergeDeleteDonor', 'qbitRemoveImported', 'seedRespectIndexer', 'qbitKeepTorrents'];
const modeVals = (keys, get) => Object.fromEntries(keys.map((k) => [k, get(k)]));
// Skupiny v menu nastavení – sekce jsou seřazené podle záměru, ne podle toho, jak vznikaly
const SET_GROUPS = [['look', t('settings.group.look')], ['dl', t('settings.group.dl')], ['files', t('settings.group.files')], ['sys', t('settings.group.sys')]];
// Co s torrentem, který už není potřeba: jedna volba místo čtyř přepínačů, které šly nastavit proti sobě.
// Volba nastaví klíče z `set`; `is` pozná, které volbě současné hodnoty odpovídají (žádné = starší vlastní kombinace).
const TORRENT_MODE = [
  ['now', t('settings.field.torrentMode.opt.now'), t('settings.field.torrentMode.opt.now.help'),
    { mergeDeleteDonor: true, qbitRemoveImported: true, seedRespectIndexer: false, qbitKeepTorrents: false },
    (v) => !v.qbitKeepTorrents && !v.seedRespectIndexer && v.mergeDeleteDonor && v.qbitRemoveImported],
  ['seed', t('settings.field.torrentMode.opt.seed'), t('settings.field.torrentMode.opt.seed.help'),
    { mergeDeleteDonor: true, qbitRemoveImported: true, seedRespectIndexer: true, qbitKeepTorrents: false },
    (v) => !v.qbitKeepTorrents && v.seedRespectIndexer && v.mergeDeleteDonor && v.qbitRemoveImported],
  ['never', t('settings.field.torrentMode.opt.never'), t('settings.field.torrentMode.opt.never.help'),
    { qbitKeepTorrents: true, seedRespectIndexer: false },
    (v) => Boolean(v.qbitKeepTorrents)],
];
const SETTINGS_UI = [
  { id: 'lang', grp: 'look', icon: 'mic', title: t('settings.lang.title'), lead: t('settings.lang.lead'),
    meta: () => [setVal('language'), setVal('secondLanguage')].filter(Boolean).map((x) => langLabel(x)).join(' + '),
    groups: [
      { title: t('settings.lang.group.dub'), live: 'ladder', fields: [
        { k: 'language', label: t('settings.field.language.label'), help: t('settings.field.language.help'), kind: 'lang' },
        { k: 'secondLanguage', label: t('settings.field.secondLanguage.label'), help: t('settings.field.secondLanguage.help'), kind: 'lang' },
        { k: 'originalCounts', label: t('settings.field.originalCounts.label'), help: t('settings.field.originalCounts.help') },
        { k: 'extraLanguages', label: t('settings.field.extraLanguages.label'), help: t('settings.field.extraLanguages.help'), kind: 'list' },
      ] },
      { title: t('settings.lang.group.local'), fields: [
        { k: 'localIndexers', label: t('settings.field.localIndexers.label'), help: t('settings.field.localIndexers.help', LP), kind: 'list' },
      ] },
      { title: t('settings.lang.group.ui'), fields: [
        { k: 'uiLanguage', label: t('settings.field.uiLanguage.label'), help: t('settings.field.uiLanguage.help'), kind: 'locale' },
      ] },
    ] },
  { id: 'criteria', grp: 'look', icon: 'up', title: t('settings.criteria.title'), lead: t('settings.criteria.lead', LP),
    groups: [
      { title: t('settings.criteria.group.trade'), fields: [
        { k: 'allowLowerQualityForLanguage', label: t('settings.field.allowLowerQualityForLanguage.label'), help: t('settings.field.allowLowerQualityForLanguage.help', LP), warn: true },
        { k: 'qualityUpgrades', label: t('settings.field.qualityUpgrades.label'), help: t('settings.field.qualityUpgrades.help') },
      ] },
      { title: t('common.quality'), fields: [
        { k: 'minResolution', k2: 'maxResolution', label: t('settings.field.minResolution.label'), help: t('settings.field.minResolution.help'), kind: 'res' },
      ] },
      { title: t('settings.criteria.group.skip'), fields: [
        { k: 'minSeeders', label: t('settings.field.minSeeders.label'), help: t('settings.field.minSeeders.help'), min: 0 },
        { k: 'maxMovieSizeGB', label: t('settings.field.maxMovieSizeGB.label'), unit: 'GB', min: 1 },
        { k: 'maxEpisodeSizeGB', label: t('settings.field.maxEpisodeSizeGB.label'), unit: 'GB', min: 0.5, step: 0.5 },
        { k: 'candidatesPerProposal', label: t('settings.field.candidatesPerProposal.label'), min: 1, max: 20 },
      ] },
    ] },
  { id: 'series', grp: 'look', icon: 'tv', title: t('settings.series.title'), lead: t('settings.series.lead'),
    groups: [
      { fields: [
        { k: 'multiSeasonPacks', label: t('settings.field.multiSeasonPacks.label'), help: t('settings.field.multiSeasonPacks.help', LP) },
        { k: 'episodeSets', label: t('settings.field.episodeSets.label'), help: t('settings.field.episodeSets.help') },
        { k: 'maxEpisodeSetParts', label: t('settings.field.maxEpisodeSetParts.label'), min: 2, dep: 'episodeSets' },
      ] },
    ] },
  { id: 'scan', grp: 'look', icon: 'search', title: t('settings.scan.title'), lead: t('settings.scan.lead'),
    meta: () => `${setVal('searchIntervalSec')} s`,
    master: { k: 'scannerEnabled', label: t('settings.field.scannerEnabled.label'), help: t('settings.field.scannerEnabled.help') },
    groups: [
      { title: t('settings.scan.group.what'), fields: [
        { k: 'scanRadarr', label: t('settings.field.scanRadarr.label'), help: t('settings.field.scanRadarr.help'), dep: 'scannerEnabled' },
        { k: 'scanSonarr', label: t('settings.field.scanSonarr.label'), help: t('settings.field.scanSonarr.help'), dep: 'scannerEnabled' },
      ] },
      { title: t('settings.scan.group.tempo'), live: 'tempo', fields: [
        { k: 'searchIntervalSec', label: t('settings.field.searchIntervalSec.label'), help: t('settings.field.searchIntervalSec.help'), unit: 's', min: 10, step: 5, dep: 'scannerEnabled' },
        { k: 'maxSearchesPerDay', label: t('settings.field.maxSearchesPerDay.label'), min: 1, step: 10, dep: 'scannerEnabled' },
      ] },
      { title: t('settings.scan.group.recheck'), fields: [
        { k: 'recheckDays', label: t('settings.field.recheckDays.label'), help: t('settings.field.recheckDays.help'), unit: t('unit.daysAfter'), longUnit: true, min: 1, dep: 'scannerEnabled' },
        { k: 'watchIntervalDays', label: t('settings.field.watchIntervalDays.label'), help: t('settings.field.watchIntervalDays.help'), unit: t('unit.daysAfter'), longUnit: true, min: 1, dep: 'scannerEnabled' },
        { k: 'librarySyncMin', label: t('settings.field.librarySyncMin.label'), unit: 'min', min: 5, step: 5, restart: true },
      ] },
      { title: t('settings.scan.group.new'), fields: [
        { k: 'autoWatchNew', label: t('settings.field.autoWatchNew.label'), help: t('settings.field.autoWatchNew.help', LP), kind: 'choice', dep: 'scannerEnabled', options: [
          ['off', t('settings.field.autoWatchNew.opt.off'), t('settings.field.autoWatchNew.opt.off.help')],
          ['auto', t('settings.field.autoWatchNew.opt.auto'), t('settings.field.autoWatchNew.opt.auto.help')],
          ['ask', t('settings.field.autoWatchNew.opt.ask'), t('settings.field.autoWatchNew.opt.ask.help')],
        ] },
      ] },
    ] },
  { id: 'download', grp: 'dl', icon: 'download', title: t('settings.download.title'), lead: t('settings.download.lead'),
    groups: [
      { title: t('settings.download.group.approval'), fields: [
        { k: 'autoGrab', label: t('settings.field.autoGrab.label'), help: t('settings.field.autoGrab.help'), kind: 'choice', options: [
          ['off', t('settings.field.autoGrab.opt.off'), t('settings.field.autoGrab.opt.off.help')],
          ['target', t('settings.field.autoGrab.opt.target', LP), t('settings.field.autoGrab.opt.target.help')],
          ['any', t('settings.field.autoGrab.opt.any'), t('settings.field.autoGrab.opt.any.help', LP)],
        ] },
        { k: 'autoMinSeeders', label: t('settings.field.autoMinSeeders.label'), help: t('settings.field.autoMinSeeders.help'), min: 1 },
      ] },
      { title: t('settings.download.group.health'), fields: [
        { k: 'stallHours', label: t('settings.field.stallHours.label'), help: t('settings.field.stallHours.help'), unit: 'h', min: 1 },
        { k: 'retryOnStall', label: t('settings.field.retryOnStall.label'), help: t('settings.field.retryOnStall.help') },
        { k: 'maxRetries', label: t('settings.field.maxRetries.label'), min: 1, max: 10, dep: 'retryOnStall' },
      ] },
      { title: t('settings.download.group.import'), fields: [
        { k: 'forceImport', label: t('settings.field.forceImport.label'), help: t('settings.field.forceImport.help'), warn: true },
      ] },
    ] },
  { id: 'torrents', grp: 'dl', icon: 'layers', title: t('settings.torrents.title'), lead: t('settings.torrents.lead'),
    meta: () => TORRENT_MODE.find((o) => o[4](modeVals(TORRENT_KEYS, setVal)))?.[1] || '',
    groups: [
      { title: t('settings.torrents.group.mode'), live: 'indexers', fields: [
        { k: 'mergeDeleteDonor', keys: TORRENT_KEYS, kind: 'mode', need: 'donor', label: t('settings.field.torrentMode.label'), help: t('settings.field.torrentMode.help'), options: TORRENT_MODE },
      ] },
      { title: t('settings.download.group.qbit'), live: 'stalls', fields: [
        { k: 'qbitStopStalled', label: t('settings.field.qbitStopStalled.label'), help: t('settings.field.qbitStopStalled.help'), need: 'qbit' },
        { k: 'qbitStallMin', label: t('settings.field.qbitStallMin.label'), help: t('settings.field.qbitStallMin.help'), unit: 'min', min: 5, step: 5, dep: 'qbitStopStalled' },
        { k: 'qbitStallRetryMin', label: t('settings.field.qbitStallRetryMin.label'), help: t('settings.field.qbitStallRetryMin.help'), unit: 'min', min: 15, step: 15, dep: 'qbitStopStalled' },
      ] },
    ] },
  { id: 'first', grp: 'dl', icon: 'sparkles', title: t('settings.first.title'), nav: t('settings.first.nav'), lead: t('settings.first.lead', LP),
    master: { k: 'firstGrab', label: t('settings.field.firstGrab.label'), help: t('settings.field.firstGrab.help') },
    groups: [
      { title: t('settings.first.group.what'), live: 'first', fields: [
        { k: 'firstGrabMovies', label: t('settings.field.firstGrabMovies.label'), help: t('settings.field.firstGrabMovies.help'), dep: 'firstGrab' },
        { k: 'firstGrabSeries', label: t('settings.field.firstGrabSeries.label'), help: t('settings.field.firstGrabSeries.help'), dep: 'firstGrab' },
      ] },
      { title: t('settings.first.group.arr'), fields: [
        { k: 'firstGrabCancelArr', label: t('settings.field.firstGrabCancelArr.label'), help: t('settings.field.firstGrabCancelArr.help'), dep: 'firstGrab' },
        { k: 'firstGrabFallback', label: t('settings.field.firstGrabFallback.label'), help: t('settings.field.firstGrabFallback.help'), dep: 'firstGrab' },
        { k: 'firstGrabComplete', label: t('settings.field.firstGrabComplete.label'), help: t('settings.field.firstGrabComplete.help'), dep: 'firstGrab' },
      ] },
    ] },
  { id: 'merge', grp: 'files', icon: 'merge', title: t('settings.merge.title'), nav: t('settings.merge.nav'), lead: t('settings.merge.lead'),
    master: { k: 'mergeEnabled', label: t('settings.field.mergeEnabled.label'), help: t('settings.field.mergeEnabled.help'), need: 'donor' },
    groups: [
      { title: t('settings.merge.group.scope'), fields: [
        { k: 'mergeOnly', label: t('settings.field.mergeOnly.label'), help: t('settings.field.mergeOnly.help'), kind: 'choice', dep: 'mergeEnabled', options: [
          [false, t('settings.field.mergeOnly.opt.both'), t('settings.field.mergeOnly.opt.both.help')],
          [true, t('settings.field.mergeOnly.opt.only'), t('settings.field.mergeOnly.opt.only.help')],
        ] },
      ] },
      { title: t('settings.merge.group.track'), fields: [
        { k: 'mergePrimaryDefault', label: t('settings.field.mergePrimaryDefault.label', LP), dep: 'mergeEnabled' },
        { k: 'mergeCredit', label: t('settings.field.mergeCredit.label'), help: t('settings.field.mergeCredit.help', { name: ucFirst(langName(LANG.pri) || '') }), dep: 'mergeEnabled' },
      ] },
      { title: t('settings.merge.group.donor'), fields: [
        { k: 'mergeMaxDonorGB', label: t('settings.field.mergeMaxDonorGB.label'), help: t('settings.field.mergeMaxDonorGB.help'), unit: 'GB', min: 1, dep: 'mergeEnabled' },
        { k: 'mergeSaveData', label: t('settings.field.mergeSaveData.label'), help: t('settings.field.mergeSaveData.help'), dep: 'mergeEnabled' },
        { k: 'mergeMaxOffsetSec', label: t('settings.field.mergeMaxOffsetSec.label'), unit: 's', min: 1, max: 600, dep: 'mergeEnabled' },
      ] },
    ] },
  { id: 'sync', grp: 'files', icon: 'refresh', title: t('sync.title'), lead: t('settings.sync.lead', LP),
    master: { k: 'syncCheckEnabled', label: t('settings.field.syncCheckEnabled.label'), help: t('settings.field.syncCheckEnabled.help') },
    groups: [
      { live: 'sync', fields: [
        { k: 'syncCheckPauseSec', label: t('settings.field.syncCheckPauseSec.label'), help: t('settings.field.syncCheckPauseSec.help'), unit: 's', min: 10, step: 5, dep: 'syncCheckEnabled' },
        { k: 'syncWarnMs', label: t('settings.field.syncWarnMs.label'), help: t('settings.field.syncWarnMs.help'), unit: 'ms', min: 20, step: 10, dep: 'syncCheckEnabled' },
      ] },
    ] },
  { id: 'gpu', grp: 'files', icon: 'zap', title: t('settings.listen.title'), lead: t('settings.listen.lead'),
    meta: () => (S.ov?.gpu?.lastCheck?.ok && setVal('useGpu') ? 'GPU' : ''),
    master: { k: 'verifySpeech', label: t('settings.field.verifySpeech.label'), help: t('settings.field.verifySpeech.help'), need: 'speech' },
    groups: [
      { title: t('settings.gpu.group.model'), live: 'listen', fields: [
        { k: 'speechModel', label: t('settings.field.speechModel.label'), help: t('settings.field.speechModel.help'), kind: 'choice', need: 'speech', dep: 'verifySpeech', options: [
          ['base', t('settings.field.speechModel.opt.base'), t('settings.field.speechModel.opt.base.help')],
          ['small', t('settings.field.speechModel.opt.small'), t('settings.field.speechModel.opt.small.help')],
        ] },
      ] },
      { title: t('settings.gpu.title'), fields: [
        { k: 'useGpu', label: t('settings.field.useGpu.label'), help: t('settings.field.useGpu.help'), need: 'speech', dep: 'verifySpeech' },
      ] },
    ] },
  { id: 'conn', grp: 'sys', icon: 'plug', title: t('settings.conn.title'), lead: t('settings.conn.lead'),
    meta: () => { const c = connStates(); return `${c.filter(Boolean).length}/${c.length}`; } },
  { id: 'notify', grp: 'sys', icon: 'bell', title: t('settings.notify.title'), lead: t('settings.notify.lead'),
    meta: () => (SET_NEEDS.notify[0]() ? '' : t('settings.offShort')),
    groups: [
      { fields: [
        { k: 'notifyProposals', label: t('settings.field.notifyProposals.label'), need: 'notify' },
        { k: 'notifyDownloads', label: t('settings.field.notifyDownloads.label'), need: 'notify' },
      ] },
      { title: t('settings.updates.title'), live: 'updates', fields: [
        { k: 'updateCheck', label: t('settings.field.updateCheck.label'), help: t('settings.field.updateCheck.help') },
        { k: 'notifyUpdates', label: t('settings.field.notifyUpdates.label'), help: t('settings.field.notifyUpdates.help'), need: 'notify', dep: 'updateCheck' },
      ] },
    ] },
  { id: 'backups', grp: 'sys', icon: 'archive', title: t('nav.backups'), lead: t('settings.backups.lead'),
    meta: () => `${setVal('keepBackupDays')} ${t('unit.days')}`,
    groups: [
      { fields: [
        { k: 'keepBackupDays', label: t('settings.field.keepBackupDays.label'), help: t('settings.field.keepBackupDays.help'), unit: t('unit.days'), min: 0 },
        { k: 'maxBackupGB', label: t('settings.field.maxBackupGB.label'), help: t('settings.field.maxBackupGB.help'), unit: 'GB', min: 0 },
        { k: 'backupDeleteVerified', label: t('settings.field.backupDeleteVerified.label'), help: t('settings.field.backupDeleteVerified.help') },
      ] },
    ] },
  { id: 'about', grp: 'sys', icon: 'info', title: t('settings.about.title'), lead: t('settings.about.lead'), meta: () => S.ov?.version || '' },
];
const SET_FIELDS = SETTINGS_UI.flatMap((s) => [...(s.master ? [{ ...s.master, sec: s.id }] : []), ...(s.groups || []).flatMap((g) => g.fields.map((f) => ({ ...f, sec: s.id })))]);
const SET_NEEDS = {
  qbit: [() => S.ov?.qbit && S.ov?.versions?.qbit, t('settings.need.qbit')],
  // Slučování stop: stačí jeden klient, ze kterého se dá stáhnout donor
  donor: [() => (S.ov?.qbit && S.ov?.versions?.qbit) || (S.ov?.nzbget && S.ov?.versions?.nzbget), t('settings.need.donor')],
  speech: [() => S.ov?.speech, t('settings.need.speech')],
  notify: [() => S.ov?.notify?.telegram || S.ov?.notify?.ntfy, t('settings.need.notify')],
};
const setVal = (k) => (k in S.draft ? S.draft[k] : S.settings.settings[k]);
const setDef = (k) => S.settings.defaults?.[k];
const keysOf = (f) => f.keys || (f.k2 ? [f.k, f.k2] : [f.k]);
// Která volba složeného pole (kind: 'mode') odpovídá hodnotám z `get`; null = žádná (starší vlastní kombinace)
const modeOf = (f, get = setVal) => f.options.find((o) => o[4](modeVals(f.keys, get)))?.[0] ?? null;
// Stav připojení pro souhrn „5/7“ v menu (stejné pořadí jako karty v sekci Připojení)
const connStates = () => {
  const ov = S.ov || {};
  return [ov.radarr, ov.sonarr, ov.qbit && ov.versions?.qbit, ...(ov.nzbget ? [ov.versions?.nzbget] : []), ov.speech, ov.gpu?.lastCheck?.ok, ov.notify?.telegram, ov.notify?.ntfy].map(Boolean);
};
const needOk = (f) => !f.need || !!SET_NEEDS[f.need][0]();
S.needLeft = lsGet('needLeft', []);
S.setQ = '';
S.setSec = lsGet('setSec', 'lang');
S.seeding = null; // požadavky indexerů na seedování (GET /api/seeding) – načte se při prvním otevření Nastavení

function fmtSetting(f, k, v) {
  if (f.kind === 'res') return `${v}p`;
  if (f.options) return f.options.find(([x]) => x === v)?.[1] ?? v;
  if (typeof v === 'boolean') return v ? t('settings.value.on') : t('settings.value.off');
  if (f.kind === 'lang') return v ? langName(v) : t('settings.value.unset');
  if (f.kind === 'locale') return v === 'auto' ? t('settings.value.autoLocale') : langName(v);
  if (f.kind === 'list') return v || t('settings.value.empty');
  return `${v}${f.unit && !f.longUnit ? ` ${f.unit}` : ''}`;
}

function fmtDuration(sec) {
  if (sec < 5400) return t('count.minutes', { count: Math.max(1, Math.round(sec / 60)) });
  if (sec < 2 * 86400) return t('count.hours', { count: Math.round(sec / 3600) });
  return t('count.days', { count: Math.round(sec / 86400) });
}

function setError(f) {
  const msg = [];
  for (const k of keysOf(f)) {
    const v = setVal(k);
    if (typeof setDef(k) !== 'number') continue;
    if (!Number.isFinite(v)) msg.push(t('settings.err.number'));
    else if (f.min != null && v < f.min) msg.push(t('settings.err.min', { v: `${f.min}${f.unit && !f.longUnit ? ` ${f.unit}` : ''}` }));
    else if (f.max != null && v > f.max) msg.push(t('settings.err.max', { v: `${f.max}${f.unit && !f.longUnit ? ` ${f.unit}` : ''}` }));
  }
  if (f.kind === 'res' && setVal(f.k) > setVal(f.k2)) msg.push(t('settings.err.minMax'));
  if (f.k === 'language' && !setVal('language')) msg.push(t('settings.err.language'));
  if (f.k === 'secondLanguage' && setVal('secondLanguage') && setVal('secondLanguage') === setVal('language')) msg.push(t('settings.err.sameLanguage'));
  return msg[0] || '';
}

function setControl(f) {
  const v = setVal(f.k);
  const id = `set-${f.k}`;
  if (f.kind === 'mode') {
    const cur = modeOf(f);
    return `<div class="mode-ctl"><div class="choices" role="radiogroup" aria-labelledby="${id}-l">${f.options.map(([val, l, d]) => `
      <label class="choice"><input type="radio" name="${id}" data-mode="${f.k}" value="${val}" ${cur === val ? 'checked' : ''}><span><b>${esc(l)}</b><small>${esc(d)}</small></span></label>`).join('')}</div>
      <p class="mode-custom" hidden>${icon('alert')}<span>${t('settings.mode.custom')}</span></p></div>`;
  }
  if (f.kind === 'choice') {
    return `<div class="choices" role="radiogroup" aria-labelledby="${id}-l">${f.options.map(([val, l, d]) => `
      <label class="choice"><input type="radio" name="${id}" data-k="${f.k}" value="${val}" ${v === val ? 'checked' : ''}><span><b>${esc(l)}</b><small>${esc(d)}</small></span></label>`).join('')}</div>`;
  }
  if (f.kind === 'res') {
    const sel = (k, lbl) => {
      const cur = setVal(k);
      const opts = RES.some(([x]) => x === cur) ? RES : [...RES, [cur, `${cur}p`]].sort((a, b) => a[0] - b[0]);
      return `<select class="select" id="${k === f.k ? id : `set-${k}`}" data-k="${k}" aria-label="${lbl}">${opts.map(([x, l]) => `<option value="${x}" ${x === cur ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    };
    return `<span class="res-range">${sel(f.k, t('settings.res.min'))}<span class="muted">${t('settings.res.to')}</span>${sel(f.k2, t('settings.res.max'))}</span>`;
  }
  if (f.kind === 'lang' || f.kind === 'locale') {
    const opts = f.kind === 'lang'
      ? (S.langs?.languages || []).map((l) => [l.code, `${langName(l.code)} (${l.label})`]).sort((a, b) => a[1].localeCompare(b[1], I18N.locale))
      : [['auto', t('settings.locale.auto')], ...(S.langs?.locales || []).map((l) => [l, langName(l)])];
    if (f.k === 'language' && !v) opts.unshift(['', t('settings.lang.choose')]);
    if (!opts.some(([x]) => x === v)) opts.unshift([v, v]);
    return `<select class="select" id="${id}" data-k="${f.k}">${opts.map(([x, l]) => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  }
  if (f.kind === 'list') return `<div class="list-ctl"><input class="input" id="${id}" type="text" data-k="${f.k}" value="${esc(v)}" spellcheck="false" autocomplete="off"><div class="tag-preview" aria-hidden="true"></div></div>`;
  if (typeof v === 'boolean') return `<label class="switch"><input type="checkbox" role="switch" id="${id}" data-k="${f.k}" ${v ? 'checked' : ''}><span></span></label>`;
  return `<span class="num-ctl"><input class="input num" id="${id}" type="number" inputmode="decimal" data-k="${f.k}" value="${Number.isFinite(v) ? v : ''}" min="${f.min ?? 0}" ${f.max != null ? `max="${f.max}"` : ''} step="${f.step ?? 1}"><span class="unit">${esc(f.unit || '')}</span></span>`;
}

function setRow(f, group, master) {
  const block = f.kind === 'choice' || f.kind === 'mode' || f.kind === 'list';
  const id = `set-${f.k}`;
  const def = f.kind === 'mode'
    ? f.options.find((o) => o[0] === modeOf(f, setDef))?.[1] ?? ''
    : keysOf(f).map((k) => fmtSetting(f, k, setDef(k))).join(' – ');
  const needMsg = needOk(f) ? '' : SET_NEEDS[f.need][1];
  const lbl = block && f.kind !== 'list' ? `<span class="f-label" id="${id}-l">${esc(f.label)}</span>` : `<label class="f-label" for="${id}">${esc(f.label)}</label>`;
  return `<div class="field ${block ? 'block' : ''} ${f.kind === 'res' ? 'wrap-m' : ''} ${master ? 'master' : ''}" data-keys="${keysOf(f).join(' ')}" ${f.dep ? `data-dep="${f.dep}"` : ''} ${needMsg ? 'data-need-off' : ''}
      data-search="${esc(fold([f.label, f.help, group, keysOf(f).join(' ')].filter(Boolean).join(' ')))}">
    <div class="f-text">
      <div class="f-head">${lbl}${f.restart ? `<span class="chip xs" title="${t('settings.restartTitle')}">${t('settings.restart')}</span>` : ''}</div>
      ${f.help ? `<small class="${f.warn ? 'f-warn' : ''}">${f.warn ? icon('alert') : ''}${esc(f.help)}</small>` : ''}
      <small class="f-err" role="alert"></small>
    </div>
    <div class="f-ctl">
      ${setControl(f)}
      <button class="icon-btn xs f-reset" data-act="setdefault" data-keys="${keysOf(f).join(' ')}" title="${esc(t('settings.resetTitle', { v: def }))}" aria-label="${esc(t('settings.resetLabel', { v: def }))}">${icon('reset')}</button>
    </div>
  </div>`;
}

function connRow(state, ic, name, detail, search) {
  const chip = { ok: ['ok', t('conn.ok')], err: ['danger', t('conn.err')], off: ['', t('conn.off')] }[state];
  return `<div class="conn-row" data-search="${esc(fold(`${name} ${search || ''}`))}">
    <div class="conn-ic ${state}">${icon(ic)}</div>
    <div class="conn-text"><b>${name}</b><small>${detail}</small></div>
    <span class="chip ${chip[0]}">${chip[1]}</span>
  </div>`;
}

// Stav grafické karty podle posledního ověření (při startu kontejneru a ručně v Nastavení)
function gpuConnRow(g) {
  const lc = g?.lastCheck;
  const env = (x) => `<span class="mono">${x}</span>`;
  const name = t('settings.gpu.title');
  if (!g?.enabled) return connRow('off', 'zap', name, t('conn.gpu.off'), 'gpu vulkan');
  if (!lc) return connRow('off', 'zap', name, g.devices ? t('conn.gpu.untested') : t('conn.gpu.noDevice', { dev: env('/dev/dri') }), 'gpu vulkan');
  const bad = lc.steps.find((x) => !x.ok);
  return connRow(lc.ok ? 'ok' : 'err', 'zap', name, lc.ok ? t('conn.gpu.ok', { device: esc(lc.device) }) : `${esc(bad?.label || t('common.errorWord'))}: ${esc(bad?.detail || '')}`, 'gpu vulkan');
}

// Informace: verze a odkazy na projekt. Nic se tu nenastavuje, proto řádky bez polí.
const REPO_URL = 'https://github.com/nechodom/updaterr';
function aboutSection() {
  const row = (key, ctl, vars) => {
    const label = t(`settings.about.${key}.label`, vars);
    const help = t(`settings.about.${key}.help`);
    return `<div class="field" data-search="${esc(fold(`${label} ${help} ${t('settings.about.title')} github`))}"><div class="f-text"><span class="f-label">${esc(label)}</span><small>${esc(help)}</small></div><div class="f-ctl">${ctl}<span class="f-reset-space"></span></div></div>`;
  };
  // Adresu repozitáře posílá server v přehledu; jinou než na GitHubu nebrat
  const sent = String(S.ov?.repoUrl || '');
  const repo = sent.startsWith('https://github.com/') ? sent.replace(/\/+$/, '') : REPO_URL;
  // README ve verzi, která běží (značka vX.Y.Z); bez známé verze z hlavní větve
  const ref = S.ov?.version ? `v${encodeURIComponent(S.ov.version)}` : 'main';
  const link = (path, text) => `<a class="btn sm" href="${esc(repo + path)}" target="_blank" rel="noopener noreferrer"><span>${text}</span>${icon('external')}</a>`;
  return `<div class="set-group">
    ${row('version', `<button type="button" class="btn sm" data-act="whatsnew">${icon('sparkles')}<span>${t('updates.title')}</span></button>`, { version: S.ov?.version || '' })}
    ${row('repo', link('', 'GitHub'))}
    ${row('docs', link(`/blob/${ref}/README${I18N.locale === 'cs' ? '.cs' : ''}.md`, 'README'))}
    ${row('issues', link('/issues', 'Issues'))}
    ${row('releases', link('/releases', 'Releases'))}
  </div>`;
}

function connSection() {
  const ov = S.ov || {};
  const v = ov.versions || {};
  const env = (s) => `<span class="mono">${s}</span>`;
  const arr = (on, name, key) => connRow(on ? 'ok' : 'off', key === 'radarr' ? 'film' : 'tv', name, on ? t('conn.version', { v: esc(v[key] || '?') }) : t('conn.arrMissing', { env: env(`${key.toUpperCase()}_URL`) }));
  const notif = t('settings.notify.title');
  return `
    <div class="conn-grid">
      ${arr(ov.radarr, 'Radarr', 'radarr')}
      ${arr(ov.sonarr, 'Sonarr', 'sonarr')}
      ${connRow(!ov.qbit ? 'off' : v.qbit ? 'ok' : 'err', 'download', 'qBittorrent', !ov.qbit ? t(ov.nzbget ? 'conn.qbitOptional' : 'conn.qbitMissing', { env: env('QBIT_PASSWORD') }) : v.qbit ? t('conn.version', { v: esc(v.qbit) }) : t('conn.noResponse'), t('settings.merge.nav'))}
      ${connRow(!ov.nzbget ? 'off' : v.nzbget ? 'ok' : 'err', 'download', 'NZBGet', !ov.nzbget ? t('conn.nzbgetMissing', { env: env('NZBGET_URL') }) : v.nzbget ? t('conn.version', { v: esc(v.nzbget) }) : t('conn.noResponse'), t('settings.merge.nav'))}
      ${connRow(ov.speech ? 'ok' : 'off', 'mic', t('conn.speech'), ov.speech ? t('conn.speechOk') : t('conn.speechMissing'), `whisper ${t('common.language')}`)}
      ${gpuConnRow(ov.gpu)}
      ${connRow(ov.notify?.telegram ? 'ok' : 'off', 'bell', 'Telegram', ov.notify?.telegram ? t('conn.telegramOk') : `${env('TELEGRAM_BOT_TOKEN')} + ${env('TELEGRAM_CHAT_ID')}`, notif)}
      ${connRow(ov.notify?.ntfy ? 'ok' : 'off', 'bell', 'ntfy', ov.notify?.ntfy ? t('conn.ntfyOk') : env('NTFY_URL'), notif)}
    </div>
    <div class="set-group" data-search-group>
      <h3>${t('settings.webhook.title')}</h3>
      <div class="webhook" data-search="${esc(fold(`webhook ${t('settings.webhook.title')} connect import upgrade`))}">
        <p>${t('settings.webhook.help', { path: '<i>Settings → Connect → + → Webhook</i>', a: '<b>On File Import</b>', b: '<b>On File Upgrade</b>' })}</p>
        ${['radarr', 'sonarr'].map((a) => `<div class="copy-row"><span class="copy-lbl">${a === 'radarr' ? 'Radarr' : 'Sonarr'}</span><code>http://updaterr:8080/api/webhook/${a}</code><button class="icon-btn sm" data-act="copy" data-text="http://updaterr:8080/api/webhook/${a}" title="${t('common.copy')}" aria-label="${t('settings.webhook.copyLabel', { app: a === 'radarr' ? 'Radarr' : 'Sonarr' })}">${icon('copy')}</button></div>`).join('')}
        <p class="note">${t('settings.webhook.outside', { url: `<span class="mono">${esc(location.origin + location.pathname.replace(/\/$/, ''))}/api/webhook/radarr</span>` })}</p>
      </div>
    </div>`;
}

function setSection(s) {
  const st = S.settings.settings;
  const body = s.id === 'conn' ? connSection() : s.id === 'about' ? aboutSection() : `
    ${s.master && s.master.k in st ? `<div class="set-group">${setRow(s.master, s.title, true)}</div>` : ''}
    ${(s.groups || []).map((g) => {
      const fields = g.fields.filter((f) => keysOf(f).every((k) => k in st));
      if (!fields.length) return '';
      return `<div class="set-group" data-search-group>
        ${g.title ? `<h3>${g.title}</h3>` : ''}
        ${fields.map((f) => setRow(f, `${s.title} ${g.title || ''}`)).join('')}
        ${g.live ? `<div class="set-live" data-live="${g.live}" aria-live="polite"></div>` : ''}
      </div>`;
    }).join('')}
    ${s.id === 'gpu' ? `<div class="set-group" data-search-group><h3>${t('settings.gpu.group.check')}</h3><div class="field" data-search="${esc(fold(`${t('settings.gpu.check.label')} ${t('settings.gpu.check.help')} ${t('settings.gpu.title')} gpu vulkan test`))}"><div class="f-text"><span class="f-label">${t('settings.gpu.check.label')}</span><small>${t('settings.gpu.check.help')}</small></div><div class="f-ctl"><button class="btn sm" data-act="gpucheck" ${needOk({ need: 'speech' }) ? '' : 'disabled'}>${icon('zap')}<span>${t('settings.gpu.check.button')}</span></button><span class="f-reset-space"></span></div></div><div class="set-live" data-live="gpu" aria-live="polite"></div></div>` : ''}
    ${s.id === 'notify' ? `<div class="set-group"><div class="field" data-search="${esc(fold(`${t('settings.notify.test.label')} test ${t('settings.notify.title')}`))}"><div class="f-text"><span class="f-label">${t('settings.notify.test.label')}</span><small>${t('settings.notify.test.help')}</small></div><div class="f-ctl"><button class="btn sm" data-act="testnotify" ${needOk({ need: 'notify' }) ? '' : 'disabled'}>${icon('bell')}<span>${t('settings.notify.test.button')}</span></button><span class="f-reset-space"></span></div></div></div>` : ''}`;
  // Co sekci chybí (qBittorrent, whisper, kanál notifikací) – jednou nahoře, s odkazem na Připojení
  const needs = s.id === 'conn' ? [] : [...new Set([s.master, ...(s.groups || []).flatMap((g) => g.fields)].filter((f) => f && f.need && !needOk(f)).map((f) => f.need))];
  const grp = SET_GROUPS.find(([g]) => g === s.grp)?.[1] || '';
  return `<section class="card set-sec" id="s-${s.id}" data-sec="${s.id}" aria-labelledby="h-${s.id}">
    <header class="set-head">
      <div class="set-ic">${icon(s.icon)}</div>
      <div><span class="set-crumb">${t('nav.settings')} · ${grp}</span><h2 id="h-${s.id}" tabindex="-1">${s.title}</h2><p>${esc(s.lead)}</p></div>
    </header>
    ${needs.length ? `<div class="set-needs" role="status">${icon('plug')}<span>${needs.map((n) => esc(SET_NEEDS[n][1])).join(' · ')}</span><button type="button" class="btn ghost sm" data-act="setjump" data-sec="conn">${t('settings.conn.title')}</button></div>` : ''}
    ${body}
  </section>`;
}

function renderSettings() {
  const el = $('#view-settings');
  if (!S.settings?.settings) { el.innerHTML = '<div class="skeleton" style="height:300px"></div>'; return; }
  const hadFocus = document.activeElement?.id === 'set-q';
  if (!SETTINGS_UI.some((x) => x.id === S.setSec)) S.setSec = 'lang';
  el.innerHTML = `
    <div class="page-head"><div><h1>${t('nav.settings')}</h1><p>${t('settings.lead', { file: '<span class="mono">.env</span>' })}</p></div></div>
    <div class="set-layout">
      <aside class="set-nav">
        <label class="set-q"><span class="sr-only">${t('settings.search')}</span>${icon('search')}<input class="input" id="set-q" type="search" placeholder="${t('settings.search')}" value="${esc(S.setQ)}" autocomplete="off"><kbd aria-hidden="true">/</kbd></label>
        <nav aria-label="${t('settings.navLabel')}">${SET_GROUPS.map(([g, title]) => `<div class="set-navgroup"><h3>${title}</h3>${SETTINGS_UI.filter((s) => s.grp === g).map((s) => `<button type="button" data-act="setjump" data-sec="${s.id}">${icon(s.icon)}<span>${s.nav || s.title}</span><i class="n-state"></i></button>`).join('')}</div>`).join('')}</nav>
      </aside>
      <div class="set-main">
        ${SETTINGS_UI.map(setSection).join('')}
        <div class="empty set-empty" hidden>${icon('search', 'xl')}<h3>${t('settings.noResults.title')}</h3><p>${t('settings.noResults.text')}</p></div>
      </div>
    </div>
    <div class="savebar" id="savebar" role="region" aria-label="${t('settings.unsavedLabel')}">
      <span id="savebar-text"></span>
      <button class="btn ghost sm" data-act="discard">${t('settings.discard')}</button>
      <button class="btn primary sm" data-act="save" title="${t('settings.saveTitle')}">${icon('check')}<span>${t('common.save')}</span></button>
    </div>`;
  if (hadFocus) { const q = $('#set-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  settingsSync();
  settingsFilter();
  settingsLive();
  // Požadavky indexerů na seedování – jednou, pak už jen z paměti (mění se zřídka)
  if (!S.seeding) {
    S.seeding = { loading: true };
    api('GET', 'seeding').then((r) => { S.seeding = r; }, () => { S.seeding = { indexers: [], holds: 0, failed: true }; }).finally(() => { if (S.tab === 'settings') settingsLive(); });
  }
}

// Stav polí podle rozpracovaných změn: změněno, chyba, závislosti, tlačítko „výchozí“, lišta s uložením
function settingsSync() {
  if (!$('.set-layout')) return;
  let errors = 0;
  const secChanged = {};
  for (const row of $$('.set-main .field[data-keys]')) {
    const f = SET_FIELDS.find((x) => x.k === row.dataset.keys.split(' ')[0]);
    if (!f) continue;
    const keys = keysOf(f);
    const changed = keys.some((k) => k in S.draft);
    const err = setError(f);
    const depOff = f.dep ? !setVal(f.dep) : false;
    row.classList.toggle('changed', changed);
    row.classList.toggle('invalid', !!err);
    row.classList.toggle('off', depOff);
    $('.f-err', row).textContent = err;
    // neplatnou hodnotu musí jít opravit i ve vypnuté části
    $$('input, select', row).forEach((i) => { i.disabled = (depOff && !err) || row.hasAttribute('data-need-off'); i.setAttribute('aria-invalid', !!err); });
    if (f.kind === 'mode') {
      // Volba odvozená z několika klíčů: zaškrtnout podle současných hodnot (i po „výchozí“ a „zahodit“)
      const cur = modeOf(f);
      $$('input[data-mode]', row).forEach((i) => { i.checked = i.value === cur; });
      $('.mode-custom', row).hidden = cur !== null;
    }
    const reset = $('.f-reset', row);
    const isDef = keys.every((k) => setVal(k) === setDef(k));
    reset.classList.toggle('gone', isDef || depOff);
    reset.tabIndex = isDef || depOff ? -1 : 0;
    if (f.kind === 'list') $('.tag-preview', row).innerHTML = String(setVal(f.k)).split(',').map((x) => x.trim()).filter(Boolean).map((x) => `<span class="chip">${esc(x)}</span>`).join('');
    if (changed) secChanged[f.sec] = (secChanged[f.sec] || 0) + keys.filter((k) => k in S.draft).length;
    if (err) errors++;
  }
  for (const s of SETTINGS_UI) {
    const off = s.master && !setVal(s.master.k);
    $(`#s-${s.id}`)?.classList.toggle('is-off', !!off);
    const st = $(`.set-nav [data-sec="${s.id}"] .n-state`);
    if (!st) continue;
    st.className = `n-state ${secChanged[s.id] ? 'dot' : off ? 'off' : ''}`;
    st.textContent = secChanged[s.id] ? '' : off ? t('settings.offShort') : s.meta?.() || '';
    st.title = secChanged[s.id] ? t('count.unsaved', { count: secChanged[s.id] }) : off ? t('settings.offTitle') : '';
  }
  const n = Object.keys(S.draft).length;
  $('#savebar').classList.toggle('show', n > 0);
  $('#savebar').classList.toggle('bad', errors > 0);
  $('#savebar-text').innerHTML = errors
    ? `${icon('alert')}${t('settings.fixErrors', { count: errors })}`
    : n ? t('count.unsaved', { count: n }) : '';
  $('[data-act="save"]', $('#savebar')).disabled = errors > 0;
  settingsLive();
}

// Odvozené údaje přímo u nastavení (počítají se i z neuložených hodnot)
function settingsLive() {
  const ov = S.ov || {};
  const tempo = $('[data-live="tempo"]');
  if (tempo) {
    const iv = setVal('searchIntervalSec');
    const lim = setVal('maxSearchesPerDay');
    if (!setVal('scannerEnabled') || !(iv > 0) || !(lim > 0)) tempo.hidden = true;
    else {
      tempo.hidden = false;
      const cap = Math.floor(86400 / iv);
      const perDay = Math.min(cap, lim);
      const today = ov.searchesToday || 0;
      const lines = [
        cap < lim
          ? `${icon('alert')}<span>${t('settings.live.cap', { iv, cap: `<b>~${cap}</b>`, lim })}</span>`
          : `${icon('clock')}<span>${t('settings.live.limit', { lim, dur: fmtDuration(lim * iv) })}</span>`,
        ov.queue ? `${icon('layers')}<span>${t('settings.live.queue', { items: t('count.items', { count: ov.queue }), dur: `<b>${fmtDuration((ov.queue / Math.max(1, perDay)) * 86400)}</b>` })}</span>` : '',
      ];
      setHtml(tempo, `
        <div class="meter-row"><span>${t('settings.live.today')}</span><div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${lim}" aria-valuenow="${today}" aria-label="${t('settings.live.todayLabel')}"><i style="width:${Math.min(100, (today / lim) * 100)}%"></i></div><b class="num">${today} / ${lim}</b></div>
        ${lines.filter(Boolean).map((l) => `<p>${l}</p>`).join('')}`);
    }
  }
  // Jazyky: kolik položek je na které úrovni – ať je vidět, co volba jazyků znamená pro knihovnu
  const ladder = $('[data-live="ladder"]');
  if (ladder) {
    const counts = [0, 0, 0, 0];
    for (const i of S.items || []) if (i.current && counts[i.current.tier] != null) counts[i.current.tier]++;
    const total = counts.reduce((a, b) => a + b, 0);
    ladder.hidden = !total;
    setHtml(ladder, `<p>${icon('layers')}<span>${t('settings.live.ladder')}</span></p>
      <ol class="ladder">${[3, 2, 1, 0].map((x, n) => `<li><span class="num">${n + 1}</span><i style="background:var(--t${x})"></i><span>${esc(TIER_LONG[x])}</span><b class="num">${counts[x]}</b></li>`).join('')}</ol>`);
  }
  // Ověření poslechem: kolik je ověřeno a kolik stop má špatnou značku
  const listen = $('[data-live="listen"]');
  if (listen) {
    const items = S.items || [];
    const done = items.filter(heard).length;
    const wrong = items.filter((i) => i.langFixable).length;
    listen.hidden = !items.length || !setVal('verifySpeech');
    setHtml(listen, `
      <div class="meter-row"><span>${t('settings.live.listenDone')}</span><div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${items.length}" aria-valuenow="${done}" aria-label="${t('settings.live.listenDone')}"><i style="width:${items.length ? (done / items.length) * 100 : 0}%"></i></div><b class="num">${done} / ${items.length}</b></div>
      ${wrong ? `<p>${icon('alert')}<span>${t('settings.live.listenWrong', { items: t('count.items', { count: wrong }) })}</span></p>` : ''}`);
  }
  // Torrenty po dokončení: co se stane s torrentem z kterého indexeru (podle rozpracované volby)
  const ix = $('[data-live="indexers"]');
  if (ix) {
    const f = SET_FIELDS.find((x) => x.kind === 'mode');
    const mode = modeOf(f);
    const sd = S.seeding || {};
    const byName = new Map();
    for (const i of sd.indexers || []) {
      const p = byName.get(i.name) || { name: i.name, ratio: null, minutes: null };
      p.ratio = Math.max(p.ratio || 0, i.ratio || 0) || null;
      p.minutes = Math.max(p.minutes || 0, i.minutes || 0) || null;
      byName.set(i.name, p);
    }
    const list = [...byName.values()].sort((a, b) => Number(Boolean(b.ratio || b.minutes)) - Number(Boolean(a.ratio || a.minutes)) || a.name.localeCompare(b.name, I18N.locale));
    const time = (m) => (m >= 120 ? `${Math.round(m / 6) / 10} h` : `${m} min`);
    const out = (i) => {
      const need = [i.ratio ? t('settings.live.ixRatio', { ratio: i.ratio }) : null, i.minutes ? time(i.minutes) : null].filter(Boolean).join(t('settings.live.ixOr'));
      if (mode === 'never') return [t('settings.live.ixKept'), false];
      if (mode === 'seed' && need) return [t('settings.live.ixHeld', { need }), true];
      return [t('settings.live.ixNow'), false];
    };
    ix.hidden = !needOk(f) || sd.loading || !list.length;
    setHtml(ix, `<p>${icon('layers')}<span>${t('settings.live.ixTitle')}</span></p>
      <div class="ix-wrap"><table class="ix-table"><thead><tr><th scope="col">${t('settings.live.ixIndexer')}</th><th scope="col">${t('settings.live.ixRatioHead')}</th><th scope="col">${t('settings.live.ixTimeHead')}</th><th scope="col">${t('settings.live.ixWhat')}</th></tr></thead>
      <tbody>${list.map((i) => { const [txt, held] = out(i); return `<tr><th scope="row">${esc(i.name)}</th><td class="num">${i.ratio ?? '–'}</td><td class="num">${i.minutes ? time(i.minutes) : '–'}</td><td class="${held ? 'held' : ''}">${esc(txt)}</td></tr>`; }).join('')}</tbody></table></div>
      ${sd.holds ? `<p>${icon('clock')}<span>${t('settings.live.ixHolds', { torrents: t('count.torrents', { count: sd.holds }) })}</span></p>` : ''}`);
  }
  const sync = $('[data-live="sync"]');
  if (sync) {
    const sc = ov.syncCheck;
    sync.hidden = !sc || !setVal('syncCheckEnabled');
    if (sc) {
      setHtml(sync, `<p>${icon(sc.checking ? 'activity' : 'check')}<span>${sc.checking ? t('library.measuringNow', { name: `<b>${esc(sc.checking)}</b>` }) : t('settings.live.syncIdle')}</span></p>
        <p>${icon('layers')}<span>${t('settings.live.syncQueue', { files: t('count.files', { count: sc.queue || 0 }) })}${sc.bad ? ` · <a href="#library" data-act="showdesync">${t('settings.live.syncBad', { items: t('count.items', { count: sc.bad }) })}</a>` : ''}</span></p>`);
    }
  }
  const gpuBox = $('[data-live="gpu"]');
  if (gpuBox) {
    const g = ov.gpu || {};
    const lc = g.lastCheck;
    const ms = (r) => (r ? `${r.encodeMs ?? r.ms} ms` : '?');
    const lines = [];
    if (g.checking) lines.push(`${icon('refresh', 'spin')}<span>${t('settings.live.gpuChecking')}</span>`);
    else if (!lc) lines.push(`${icon('clock')}<span>${t('settings.live.gpuUntested')}</span>`);
    else {
      lines.push(`${icon(lc.ok ? 'check' : 'alert')}<span>${lc.ok ? t('settings.live.gpuOk', { device: `<b>${esc(lc.device)}</b>` }) : t('settings.live.gpuBad', { what: `<b>${t('settings.live.gpuBadWhat')}</b>` })} · ${t('settings.live.testedAgo', { ago: ago(lc.at) })}</span>`);
      for (const st of lc.steps) lines.push(`${icon(st.ok ? 'check' : 'alert')}<span>${esc(st.label)} – ${esc(st.detail)}</span>`);
      if (lc.ok && lc.gpu && lc.cpu) {
        const a = lc.gpu.encodeMs ?? lc.gpu.ms;
        const b = lc.cpu.encodeMs ?? lc.cpu.ms;
        lines.push(`${icon('zap')}<span>${t('settings.live.bench', { model: esc(String(lc.model || '').replace(/^ggml-|\.bin$/g, '')), gpu: `<b>${ms(lc.gpu)}</b>`, cpu: ms(lc.cpu) })}${a > 0 && b > a ? ` – ${t('settings.live.faster', { x: `<b>${(b / a).toLocaleString(I18N.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×</b>` })}` : ''}</span>`);
      }
    }
    if (g.enabled && g.lastError && !g.checking) lines.push(`${icon('alert')}<span>${t('settings.live.gpuError', { err: esc(g.lastError) })}${g.cpuFallbacks ? ` (${t('settings.live.cpuFallbacks', { count: g.cpuFallbacks })})` : ''}</span>`);
    else if (g.lastUsedAt) lines.push(`${icon('activity')}<span>${t('settings.live.gpuLastUsed', { ago: ago(g.lastUsedAt) })}</span>`);
    setHtml(gpuBox, lines.map((l) => `<p>${l}</p>`).join(''));
  }
  const first = $('[data-live="first"]');
  if (first) {
    const f = ov.firstGrab;
    first.hidden = !setVal('firstGrab');
    setHtml(first, [
      f && (f.current || f.queue || f.downloading)
        ? `${icon('activity')}<span>${f.current ? t('settings.live.firstPicking', { title: `<b>${esc(f.current)}</b>` }) : t('settings.live.firstQueue', { items: t('count.items', { count: f.queue }) })}${f.downloading ? ` · ${t('settings.live.firstDownloading', { count: f.downloading })}` : ''}</span>`
        : `${icon('check')}<span>${t('settings.live.firstIdle')}</span>`,
    ].map((l) => `<p>${l}</p>`).join('') + jellyseerrHint(ov.jellyseerr));
  }
  const upd = $('[data-live="updates"]');
  if (upd) {
    const u = ov.update || {};
    const on = u.enabled && setVal('updateCheck');
    const html = `<p>${icon(on && u.available ? 'up' : 'check')}<span>${on && u.available
      ? t('updates.live.available', { version: `<b>${esc(u.latest)}</b>`, current: esc(u.current) })
      : t('updates.live.current', { current: `<b>${esc(u.current || ov.version)}</b>` })}${on && u.checkedAt ? ` · ${t('updates.checked', { ago: ago(u.checkedAt) })}` : ''}</span></p>
      ${on && u.error ? `<p>${icon('alert')}<span>${esc(t('updates.error', { error: u.error }))}</span></p>` : ''}
      <p><button type="button" class="btn ghost sm" data-act="whatsnew">${icon('sparkles')}<span>${t('updates.title')}</span></button></p>`;
    setHtml(upd, html);
  }
  const stalls = $('[data-live="stalls"]');
  if (stalls) {
    const q = ov.stalls;
    stalls.hidden = !q || !setVal('qbitStopStalled') || !(q.stopped || q.watching);
    if (q) {
      setHtml(stalls, `<p>${icon('layers')}<span>${t('settings.live.stopped', { count: q.stopped, tag: '<b>updaterr-stalled</b>' })}${q.watching ? ` · ${t('settings.live.stalledMore', { count: q.watching })}` : ''}</span></p>`);
    }
  }
}

// Jellyseerr (jen když je připojený): po přidání nesmí spouštět hledání v Radarru/Sonarru
function jellyseerrHint(js) {
  if (!js) return '';
  if (js.error) return `<p>${icon('alert')}<span>${esc(t('jellyseerr.error', { error: js.error }))}</span></p>`;
  const all = [...js.radarr.map((s) => ({ ...s, app: 'Radarr' })), ...js.sonarr.map((s) => ({ ...s, app: 'Sonarr' }))];
  const on = all.filter((s) => s.search);
  if (!all.length) return '';
  if (!on.length) return `<p>${icon('check')}<span>${t('jellyseerr.ok')}</span></p>`;
  const where = js.url ? `<a href="${esc(js.url)}/settings/services" target="_blank" rel="noopener">${t('jellyseerr.where')}</a>` : `<b>${t('jellyseerr.where')}</b>`;
  const names = on.map((s) => `<b>${esc(s.app)}</b>${s.name.toLowerCase() !== s.app.toLowerCase() ? ` (${esc(s.name)})` : ''}${s.is4k ? ' 4K' : ''}`).join(', ');
  return `<p>${icon('alert')}<span>${t('jellyseerr.on', { names })}</span></p>
    <ol class="steps-list">
      <li>${t('jellyseerr.step1', { where })}</li>
      <li>${t('jellyseerr.step2', { names })}</li>
      <li>${t('jellyseerr.step3')}</li>
      <li>${t(on.length > 1 ? 'jellyseerr.step4Each' : 'jellyseerr.step4')}</li>
    </ol>`;
}

function settingsFilter() {
  const q = fold(S.setQ.trim());
  let any = false;
  for (const sec of $$('.set-sec')) {
    let secHit = !q;
    for (const g of $$('[data-search-group]', sec)) {
      let gHit = false;
      for (const r of $$('[data-search]', g)) { const hit = !q || r.dataset.search.includes(q); r.hidden = !hit; gHit ||= hit; }
      g.hidden = !gHit;
      secHit ||= gHit;
    }
    for (const r of $$(':scope > .conn-grid > [data-search], :scope > .set-group:not([data-search-group]) > [data-search]', sec)) { const hit = !q || r.dataset.search.includes(q); r.hidden = !hit; secHit ||= hit; }
    // Bez hledání je vidět jen vybraná sekce; při hledání všechny, kde se něco našlo
    sec.hidden = q ? !secHit : sec.dataset.sec !== S.setSec;
    const nav = $(`.set-nav [data-sec="${sec.dataset.sec}"]`);
    nav.hidden = !secHit;
    nav.setAttribute('aria-current', !q && sec.dataset.sec === S.setSec);
    any ||= secHit;
  }
  $('.set-main').classList.toggle('searching', Boolean(q));
  $('.set-empty').hidden = any;
}

function onSettingInput(e) {
  const t = e.target;
  if (t.id === 'set-q') { S.setQ = t.value; settingsFilter(); return; }
  if (t.dataset?.mode && S.settings && t.checked) {
    // Složená volba: nastaví všechny své klíče najednou
    const f = SET_FIELDS.find((x) => x.kind === 'mode' && x.k === t.dataset.mode);
    const set = f?.options.find((o) => o[0] === t.value)?.[3] || {};
    for (const [k, v] of Object.entries(set)) { if (v === S.settings.settings[k]) delete S.draft[k]; else S.draft[k] = v; }
    settingsSync();
    return;
  }
  const k = t.dataset?.k;
  if (!k || !S.settings || (t.type === 'radio' && !t.checked)) return;
  const st = S.settings.settings;
  let v = t.type === 'checkbox' ? t.checked : t.value;
  if (typeof setDef(k) === 'number') v = String(v).trim() === '' ? NaN : Number(v);
  else if (typeof setDef(k) === 'boolean' && t.type === 'radio') v = v === 'true';
  if (v === st[k]) delete S.draft[k]; else S.draft[k] = v;
  settingsSync();
}
$('#view-settings').addEventListener('input', onSettingInput);
$('#view-settings').addEventListener('change', onSettingInput);

// Změna retence záloh v Nastavení maže hned – stejně jako v záložce Zálohy nejdřív ukázat, co se smaže
async function confirmRetention(draft) {
  const keys = ['keepBackupDays', 'maxBackupGB', 'backupDeleteVerified'];
  if (!keys.some((k) => k in draft)) return true;
  const cur = S.settings.settings;
  const val = (k) => (k in draft ? draft[k] : cur[k]);
  const body = { keepBackupDays: val('keepBackupDays'), maxBackupGB: val('maxBackupGB'), deleteVerified: val('backupDeleteVerified'), dryRun: true };
  const { removed } = await api('POST', 'backups/retention', body);
  if (!removed.length) return true;
  const free = removed.reduce((s, r) => s + r.exclusive, 0);
  return confirmDialog({
    title: t('confirm.retention.title', { count: removed.length }),
    text: t('confirm.retention.text', { list: removed.map((r) => `${r.label} (${{ age: t('confirm.retention.older'), verified: t('confirm.retention.verified'), size: t('confirm.retention.overLimit') }[r.why]})`).join(', '), size: free ? gb(free) : '0 GB' }),
    ok: t('confirm.retention.ok'), danger: true,
  });
}

async function saveSettings(btn) {
  if (!Object.keys(S.draft).length || $('#savebar')?.classList.contains('bad')) return;
  await busy(btn || $('[data-act="save"]'), async () => {
    if (!(await confirmRetention(S.draft))) return;
    const r = await api('PUT', 'settings', S.draft);
    S.settings.settings = r.settings;
    S.draft = {};
    toast(t('toast.settingsSaved'));
    renderSettings();
    await loadOverview(); // nové jazyky nebo jazyk UI → stránka se načte znovu
  });
}
document.addEventListener('keydown', (e) => {
  if (S.tab === 'settings' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveSettings(); }
});
window.addEventListener('beforeunload', (e) => { if (Object.keys(S.draft).length) e.preventDefault(); });

// ===================================================================================
// Akce
// ===================================================================================
async function act(btn, e) {
  const d = btn.dataset;
  switch (d.act) {
    case 'tab': return showTab(d.tab);
    case 'open': return openDrawer(d.key);
    case 'close': return closeDrawer();
    case 'pfilter': S.propFilter = d.f; lsSet('propFilter', d.f); return renderProposals();

    case 'grab': {
      const p = S.proposals.find((x) => x.id === d.p);
      const c = p?.candidates?.find((x) => x.cid === d.c);
      if (!c) return undefined;
      // Horší obraz kvůli lepšímu jazyku (starší záznamy mají jen text varování)
      const lower = c.lowerRes ?? c.warnings?.some((w) => w.includes('nižší'));
      if (c.kind === 'merge' && c.set) {
        const ok = await confirmDialog({
          title: t('confirm.mergeSet.title'),
          text: t('confirm.mergeSet.text', { torrents: t(hasUsenet(c) ? 'count.releases' : 'count.torrents', { count: c.parts.length }), size: gb(c.size), lang: langLabel(c.mergeLang) }),
          ok: t('option.addAudio'),
        });
        if (!ok) return undefined;
      } else if (lower || c.set || c.seasons?.length > 1) {
        const ok = await confirmDialog({
          title: c.set ? t('confirm.grab.setTitle') : c.seasons?.length > 1 ? t('confirm.grab.packTitle') : t('confirm.grab.lowerTitle'),
          text: [lower && t('confirm.grab.lowerRes', { from: p.current?.res ? `${p.current.res}p` : '?', to: c.res ? `${c.res}p` : '?' }), c.set && t('confirm.grab.set', { count: c.parts.length }), c.seasons?.length > 1 && (c.notes?.[0] || '')].filter(Boolean).join(' '),
          ok: t('common.download'),
        });
        if (!ok) return undefined;
      }
      S.grabbing[p.id] = c.guid;
      return busy(btn, async () => {
        try {
          const r = await api('POST', `proposals/${d.p}/grab/${encodeURIComponent(d.c)}`);
          toast(r.download?.type === 'merge' ? t('toast.grabMerge') : t('toast.grabSent'));
        } finally {
          delete S.grabbing[p.id];
          await refreshAll();
        }
      }, t('common.verifying'));
    }
    case 'skip': return busy(btn, async () => { await api('POST', `proposals/${d.p}/reject`, { guid: d.guid }); toast(t('toast.skipped')); await refreshAll(); });
    case 'reject': return busy(btn, async () => {
      await api('POST', `proposals/${d.p}/reject`, { days: Number(d.days) });
      toast(Number(d.days) > 365 ? t('toast.rejected') : t('toast.snoozed'));
      await refreshAll();
    });
    case 'recheck': e.stopPropagation(); return busy(btn, async () => { await api('POST', `items/${encodeURIComponent(d.key)}/check`); toast(t('toast.rechecking')); await refreshAll(); });
    case 'watch': {
      e.stopPropagation();
      const it = S.items.find((x) => x.key === d.key);
      return busy(btn, async () => {
        await api('POST', `items/${encodeURIComponent(d.key)}/watch`, { enabled: !it?.watch, auto: true });
        toast(it?.watch ? t('toast.watchOff') : it?.app === 'sonarr' ? t('toast.watchOnSeries') : t('toast.watchOn'));
        await refreshAll();
      });
    }
    case 'dwant': {
      if (btn.getAttribute('aria-pressed') === 'true') return;
      return busy(btn, async () => {
        const r = await api('POST', `items/${encodeURIComponent(d.key)}/languages`, { langs: d.langs.split(',') });
        toast(r.want ? `${t('toast.wantOnly', { langs: wantLabel(r.want) })}${r.app === 'sonarr' ? ` ${t('common.wholeSeries')}` : ''}` : t('toast.wantDefault', LP));
        await refreshAll();
      });
    }
    case 'daltaudio': {
      const on = btn.getAttribute('aria-pressed') !== 'true';
      return busy(btn, async () => {
        await api('POST', `items/${encodeURIComponent(d.key)}/altaudio`, { lang: d.lang, enabled: on });
        toast(t(on ? 'toast.altAudioOn' : 'toast.altAudioOff', { lang: langLabel(d.lang) }));
        await refreshAll();
      });
    }
    case 'dcodec': {
      if (btn.getAttribute('aria-pressed') === 'true') return;
      return busy(btn, async () => {
        const r = await api('POST', `items/${encodeURIComponent(d.key)}/codec`, { codec: d.codec || null });
        toast(r.codec ? `${t(r.codec === 'av1' ? 'toast.codecAv1' : 'toast.codecHevc')}${r.app === 'sonarr' ? ` ${t('common.wholeSeries')}` : ''}` : t('toast.codecOff'));
        await refreshAll();
      });
    }
    case 'retrymerge': return busy(btn, async () => {
      await api('POST', `bad-donors/${encodeURIComponent(d.id)}/retry`);
      toast(t('toast.retryMerge'));
      await refreshAll();
    });
    case 'unbaddonor': return busy(btn, async () => {
      await api('DELETE', `bad-donors/${encodeURIComponent(d.id)}`);
      toast(t('toast.unblocked'));
      await refreshAll();
    });
    case 'ignore':
    case 'unignore': return busy(btn, async () => {
      await api('POST', `items/${encodeURIComponent(d.key)}/ignore`, { days: d.act === 'ignore' ? 3650 : 0 });
      toast(d.act === 'ignore' ? t('toast.ignored') : t('toast.unignored'));
      await refreshAll();
    });
    case 'bulk': {
      const choice = await bulkDialog();
      if (!choice) return undefined;
      const app = S.lib.app || undefined;
      if (choice.startsWith('listen')) {
        return busy(btn, async () => {
          const r = await api('POST', 'verify-all', { app, force: choice === 'listen-all' });
          toast(r.queued ? t('toast.listenQueued', { count: r.queued }) : t('toast.listenNothing'));
          await refreshAll();
        });
      }
      const maxTier = Number(choice.split('-')[1]);
      return busy(btn, async () => { const r = await api('POST', 'check-all', { maxTier, app }); toast(t('toast.searchQueued', { count: r.reset })); await refreshAll(); });
    }
    case 'listencancel': {
      const q = S.ov?.langQueue || {};
      const ok = await confirmDialog({ title: t('confirm.listenStop.title'), text: t('confirm.listenStop.text', { n: q.queued }), ok: t('confirm.listenStop.ok'), danger: true });
      if (!ok) return undefined;
      return busy(btn, async () => { await api('DELETE', 'verify-all'); toast(t('toast.listenStopped')); await refreshAll(); });
    }
    case 'lunverified': S.lib.unverified = !S.lib.unverified; S.lib.limit = 200; return renderLibrary(false);
    case 'sync': return busy(btn, async () => { await api('POST', 'sync'); toast(t('toast.librarySynced')); await refreshAll(); }, '');
    case 'verifylang': return busy(btn, async () => {
      const r = await api('POST', `items/${encodeURIComponent(d.key)}/verify-language`);
      toast(r.langCheck?.corrected ? t('toast.langWrong', { tier: czOrig(r.current.tier, r.originalLanguage) ? PRI_ORIG_PAREN : TIER[r.current.tier] }) : t('toast.langOk'));
      await refreshAll();
    }, t('common.listening'));
    case 'ltier': S.lib.tier = S.lib.tier === d.t ? '' : d.t; S.lib.limit = 200; return renderLibrary(false);
    case 'lwrong': S.lib.wrong = !S.lib.wrong; S.lib.limit = 200; return renderLibrary(false);
    case 'lprop': {
      S.lib.status = S.lib.status === 'proposal' ? '' : 'proposal';
      S.lib.limit = 200;
      const sel = $('#lib-status');
      if (sel) sel.value = S.lib.status;
      return renderLibrary(false);
    }
    case 'needleave': {
      S.needLeft = [...new Set([...(S.needLeft || []), d.id])].slice(-200);
      lsSet('needLeft', S.needLeft);
      return renderActivity(false);
    }
    case 'whatsnew': return openWhatsNew();
    case 'updcheck': return busy(btn, async () => {
      S.upd = await api('POST', 'updates/check');
      renderWhatsNew();
      await loadOverview();
      toast(S.upd.error ? t('updates.error', { error: S.upd.error }) : S.upd.available ? t('updates.toast.available', { version: S.upd.latest }) : t('updates.toast.upToDate'), { error: Boolean(S.upd.error) });
    }, t('updates.checking'));
    case 'gosettings': {
      S.setSec = d.sec;
      lsSet('setSec', d.sec);
      S.setQ = '';
      showTab('settings');
      // S neuloženými změnami se Nastavení nepřekresluje – sekci přepnout v tom, co už je vykreslené
      if ($('.set-layout')) { $('#set-q').value = ''; settingsFilter(); }
      return undefined;
    }
    case 'gotoproposal': closeDrawer(); return openProposal(d.p);
    case 'lwatched': S.lib.watched = !S.lib.watched; return renderLibrary(false);
    case 'ldesync': S.lib.desync = !S.lib.desync; S.lib.limit = 200; return renderLibrary(false);
    case 'synccheck': return busy(btn, async () => {
      await api('POST', `items/${encodeURIComponent(d.key)}/synccheck`);
      toast(t('toast.measuring'));
      await refreshAll();
    });
    case 'syncfix': {
      const it = S.items.find((x) => x.key === d.key);
      const sy = it?.sync;
      if (!sy) return undefined;
      const ok = await confirmDialog({
        title: t('confirm.syncfix.title'),
        text: t('confirm.syncfix.text', { warn: syncWarnText(sy), lag: syncLag(sy.offsetMs), p: LANG.P, app: it.app === 'sonarr' ? 'Sonarr' : 'Radarr', days: S.settings?.settings?.keepBackupDays ?? 7 }),
        ok: t('confirm.syncfix.ok'),
      });
      if (!ok) return undefined;
      return busy(btn, async () => {
        await api('POST', `items/${encodeURIComponent(d.key)}/syncfix`);
        toast(t('toast.fixing'));
        await refreshAll();
      }, t('common.starting'));
    }
    case 'langfix': {
      const it = S.items.find((i) => i.key === d.key);
      if (!it?.langFixable) return undefined;
      const tag = (l) => LANG_NAME(l) || l || t('langcheck.noTag');
      const fixes = [...new Set((it.langCheck?.files || []).flatMap((f) => f.tracks.filter((tr) => tr.corrected && tr.used && tr.used !== tr.tag).map((tr) => `${tag(tr.tag)} → ${tag(tr.used)}`)))];
      const ok = await confirmDialog({
        title: t('confirm.langfix.title'),
        text: t('confirm.langfix.text', { fixes: fixes.join(', '), app: it.app === 'sonarr' ? 'Sonarr' : 'Radarr', days: S.settings?.settings?.keepBackupDays ?? 7 }),
        ok: t('confirm.langfix.ok'),
      });
      if (!ok) return undefined;
      return busy(btn, async () => {
        await api('POST', `items/${encodeURIComponent(d.key)}/langfix`);
        toast(t('toast.langfixStarted'));
        await refreshAll();
      }, t('common.starting'));
    }
    case 'syncfixall': {
      const keys = libFiltered().filter(syncFixable).map((i) => i.key);
      if (!keys.length) return undefined;
      const ok = await confirmDialog({
        title: t('confirm.syncfixAll.title'),
        text: t('confirm.syncfixAll.text', { count: keys.length, p: LANG.P, days: S.settings?.settings?.keepBackupDays ?? 7 }),
        ok: t('confirm.syncfixAll.ok'),
      });
      if (!ok) return undefined;
      return busy(btn, async () => {
        const r = await api('POST', 'syncfix-all', { keys });
        toast(t('toast.fixAll', { count: r.started, skipped: r.skipped ? t('toast.fixAllSkipped', { n: r.skipped }) : '' }));
        await refreshAll();
      }, t('common.starting'));
    }
    case 'lapp': S.lib.app = d.v; lsSet('lib.app', d.v); $$('[data-act="lapp"]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === d.v)); return renderLibrary(false);
    case 'lmore': S.lib.limit += 200; return renderLibrary(false);
    case 'jtoggle': if (!S.act.open.delete(d.id)) S.act.open.add(d.id); return renderActivity(false);
    case 'afilter': S.act.f = d.f; S.act.limit = 60; lsSet('act.f', d.f); return renderActivity(false);
    case 'amore': S.act.limit += 60; return renderActivity(false);
    case 'cancel': {
      const ok = await confirmDialog({ title: t('confirm.cancel.title'), text: t('confirm.cancel.text'), ok: t('confirm.cancel.ok'), danger: true });
      if (!ok) return undefined;
      return busy(btn, async () => { await api('POST', `downloads/${d.id}/cancel`); toast(t('toast.cancelled')); await refreshAll(); });
    }
    case 'loglevel': S.logLevel = d.v; $$('[data-act="loglevel"]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === d.v)); return renderLog(false);
    case 'save': return saveSettings(btn);
    case 'discard': S.draft = {}; return renderSettings();
    case 'setjump': {
      // Jedna sekce na obrazovku: přepnout, zrušit hledání a začít nahoře
      S.setSec = d.sec;
      lsSet('setSec', d.sec);
      S.setQ = '';
      const q = $('#set-q');
      if (q) q.value = '';
      settingsFilter();
      settingsLive();
      window.scrollTo({ top: 0, behavior: 'auto' });
      // Na telefonu je menu vodorovný pás – vybranou sekci v něm nechat vidět
      $(`.set-nav [data-sec="${d.sec}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
      $(`#h-${d.sec}`)?.focus?.({ preventScroll: true });
      return undefined;
    }
    case 'setdefault': {
      for (const k of d.keys.split(' ')) {
        const def = setDef(k);
        if (def === S.settings.settings[k]) delete S.draft[k]; else S.draft[k] = def;
        $$(`#view-settings input[data-k="${k}"], #view-settings select[data-k="${k}"]`).forEach((i) => {
          if (i.type === 'checkbox') i.checked = def; else if (i.type === 'radio') i.checked = i.value === String(def); else i.value = def;
        });
      }
      settingsSync();
      return $('input, select', btn.closest('.field'))?.focus();
    }
    case 'showdesync': S.lib.desync = true; S.lib.limit = 200; return showTab('library');
    case 'gpucheck': return busy(btn, async () => {
      const p = api('POST', 'gpu/check');
      setTimeout(() => loadOverview().catch(() => {}), 300);
      const r = await p;
      toast(r.ok ? t('toast.gpuOk', { device: r.device }) : t('toast.gpuBad'), { error: !r.ok });
      await loadOverview();
      renderSettings();
    }, t('common.testing'));
    case 'bkrefresh': return busy(btn, () => loadBackups(true), '');
    case 'bkverify': return busy(btn, async () => {
      const r = await api('POST', `backups/${encodeURIComponent(d.id)}/verify`);
      toast(r.removed?.some((x) => x.id === d.id) ? t('toast.verifyDeleted')
        : r.check?.status === 'ok' ? t('toast.verifyOk')
        : r.check?.status === 'review' ? t('toast.verifyReview') : t('toast.verified'), { error: r.check?.status === 'review' });
      await loadBackups(true);
    }, t('backups.verifying'));
    case 'bkdelete': {
      const b = S.backups?.backups.find((x) => x.id === d.id);
      if (!b) return undefined;
      const ok = await confirmDialog({
        title: t('confirm.bkdelete.title'),
        text: `${b.label}: ${t('count.files', { count: b.files.length })}. ${b.exclusive ? t('confirm.bkdelete.frees', { size: gb(b.exclusive) }) : t('confirm.bkdelete.hardlink')} ${t('confirm.bkdelete.final')}`,
        ok: t('common.delete'), danger: true,
      });
      if (!ok) return undefined;
      return busy(btn, async () => { await api('POST', `backups/${encodeURIComponent(b.id)}/delete`); toast(t('toast.backupDeleted')); await loadBackups(true); });
    }
    case 'testnotify': return busy(btn, async () => { await api('POST', 'notify/test'); toast(t('toast.testSent')); });
    case 'copy':
      if (await copyText(d.text)) toast(t('toast.copied')); else toast(t('toast.copyFailed'), { error: true });
      return undefined;
    default: return undefined;
  }
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (btn && !btn.matches('input')) {
    if (btn.tagName === 'A' && btn.dataset.act === 'close') { closeDrawer(); return; }
    e.preventDefault();
    act(btn, e);
    return;
  }
  const row = e.target.closest('#lib-table tbody tr[data-key]');
  if (row) openDrawer(row.dataset.key);
});
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.dataset.bkKeep) {
    const v = el.value;
    const body = v === 'auto' ? { reset: true } : v === 'forever' ? { forever: true } : v === 'custom' ? null : { days: Number(v) };
    if (!body) return;
    el.disabled = true;
    try {
      await api('POST', `backups/${encodeURIComponent(el.dataset.bkKeep)}/keep`, body);
      toast(v === 'auto' ? t('toast.keepAuto') : v === 'forever' ? t('toast.keepForever') : t('toast.keepDays', { count: Number(v) }));
      await loadBackups(true);
    } catch (err) { toast(err.message, { error: true }); el.disabled = false; }
    return;
  }
  if (el.dataset.act !== 'dwatch' && el.dataset.act !== 'dauto') return;
  const it = S.items.find((x) => x.key === S.drawer);
  if (!it) return;
  const enabled = el.dataset.act === 'dwatch' ? el.checked : true;
  const auto = el.dataset.act === 'dauto' ? el.checked : true;
  try {
    await api('POST', `items/${encodeURIComponent(it.key)}/watch`, { enabled, auto });
    toast(!enabled ? t('toast.watchOff') : auto ? t('toast.watchAuto') : t('toast.watchAsk'));
    await refreshAll();
  } catch (err) { toast(err.message, { error: true }); el.checked = !el.checked; }
});
$('#view-library').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  S.lib.sort = { key: th.dataset.sort, dir: S.lib.sort.key === th.dataset.sort ? -S.lib.sort.dir : 1 };
  lsSet('lib.sort', S.lib.sort);
  renderLibrary(false);
});
document.addEventListener('keydown', (e) => {
  // Esc v potvrzovacím dialogu (otevřeném z detailu) zavírá jen ten dialog, ne i detail pod ním
  if (e.key === 'Escape' && S.drawer && !$('dialog[open]')) closeDrawer();
  if (e.key === 'Enter' && e.target.matches?.('#lib-table tbody tr[data-key]')) openDrawer(e.target.dataset.key);
  if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName || '')) {
    const q = { library: '#lib-q', activity: '#act-q', log: '#log-q', settings: '#set-q' }[S.tab];
    if (q && $(q)) { e.preventDefault(); $(q).focus(); }
  }
});

// ===================================================================================
// Načítání dat
// ===================================================================================
function changed(key, data) {
  const json = JSON.stringify(data);
  if (S.last[key] === json) return false;
  S.last[key] = json;
  return true;
}

async function loadOverview() {
  S.ov = await api('GET', 'overview');
  // Jiné jazyky nebo jazyk UI (třeba po uložení nastavení jinde) → načíst stránku znovu s novými texty
  const boot = I18N.boot;
  if (boot && (S.ov.locale !== boot.locale || S.ov.languages?.primary?.code !== boot.languages?.primary?.code
    || S.ov.languages?.secondary?.code !== boot.languages?.secondary?.code)) { location.reload(); return; }
  renderPulse();
  if (S.tab === 'settings') settingsLive();
}

async function refreshTab() {
  try {
    if (!S.settings) S.settings = await api('GET', 'settings');
    if (!S.langs) S.langs = await api('GET', 'languages').catch(() => null); // zkratky jazyků (langLabel); bez nich se ukáže kód
    switch (S.tab) {
      case 'proposals': {
        const [p, items] = await Promise.all([api('GET', 'proposals'), S.items.length ? null : api('GET', 'items')]);
        if (items) S.items = items;
        S.proposals = p;
        if (changed('proposals', p) || S.highlight) renderProposals();
        break;
      }
      case 'library':
        S.items = await api('GET', 'items');
        if (changed('library', S.items)) renderLibrary(!$('#lib-table'));
        break;
      case 'activity': {
        // „Čeká na tebe“ potřebuje i položky a návrhy – při otevření přímo na Aktivitě ještě načtené nejsou
        const [jobs, items, props] = await Promise.all([api('GET', 'downloads'), S.items.length ? null : api('GET', 'items'), api('GET', 'proposals')]);
        S.jobs = jobs;
        if (items) S.items = items;
        S.proposals = props;
        if (changed('activity', [jobs, S.items.length, props.filter((x) => x.status === 'pending').map((x) => x.id)])) renderActivity(!$('#act-list'));
        break;
      }
      case 'backups':
        await loadBackups();
        break;
      case 'log':
        S.log = await api('GET', 'log');
        if (!S.items.length) S.items = await api('GET', 'items'); // odkazy z názvů položek
        if (changed('log', [S.log, S.items.length])) renderLog(!$('#log-list'));
        break;
      case 'settings':
        if (!S.langs) S.langs = await api('GET', 'languages');
        if (!Object.keys(S.draft).length) {
          S.settings = await api('GET', 'settings');
          if (changed('settings', [S.settings, S.ov?.versions, S.ov?.qbit, S.ov?.nzbget, S.ov?.notify, S.ov?.speech, S.ov?.gpu?.enabled, S.ov?.gpu?.lastCheck?.at, S.ov?.version])) renderSettings();
        }
        break;
      default:
    }
    if (S.drawer) {
      // Mimo Knihovnu stačí ta jedna položka, ne celý seznam každých pár sekund; zmizela-li, detail se zavře
      if (S.tab !== 'library') {
        const key = S.drawer;
        const it = await api('GET', `items/${encodeURIComponent(key)}`).catch((e) => { if (e.status !== 404) throw e; return null; });
        S.items = it ? S.items.map((x) => (x.key === key ? it : x)) : S.items.filter((x) => x.key !== key);
      }
      renderDrawer();
    }
  } catch (e) {
    $('#pulse').innerHTML = `<i class="dot err"></i><span>${t('pulse.offline', { msg: esc(e.message) })}</span>`;
  }
}

async function refreshAll() {
  await loadOverview().catch(() => {});
  S.last[S.tab] = null;
  if (S.tab !== 'library' || S.drawer) S.items = await api('GET', 'items').catch(() => S.items);
  await refreshTab();
}

// Pravidelné obnovování (jen když je stránka vidět a nic se zrovna nepotvrzuje)
let ticks = 0;
setInterval(async () => {
  if (document.hidden || $('#confirm').open || $('#bulk').open) return;
  ticks++;
  await loadOverview().catch((e) => { $('#pulse').innerHTML = `<i class="dot err"></i><span>${t('pulse.offline', { msg: esc(e.message) })}</span>`; });
  const every = { proposals: 2, library: 3, activity: 1, backups: 6, log: 2, settings: 6 }[S.tab] || 2;
  if (ticks % every === 0) refreshTab();
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });

// Start
loadOverview().catch(() => {}).finally(route);
