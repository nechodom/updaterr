// Nové verze a seznam změn: jednou za čas se zeptá GitHubu na vydání (releases) projektu, porovná je
// s nainstalovanou verzí a novou verzi ohlásí (zvonek ve webu, Telegram/ntfy). Poznámky k vydáním se
// ukládají do state.json (store.s.updates), takže seznam změn jde přečíst i bez připojení.
// Ven jde jediný dotaz bez jakýchkoli údajů o instalaci; vypíná se nastavením updateCheck.
const I18N = require('./i18n');

const REPO = 'nechodom/updaterr';
const RELEASES_URL = `https://api.github.com/repos/${REPO}/releases?per_page=15`;
const CHECK_MS = 12 * 3600e3;   // jak často se ptát
const FORCE_MIN_MS = 30e3;      // „Zkontrolovat teď“ nejvýš jednou za půl minuty
const MAX_RELEASES = 15;
const MAX_BODY = 12_000;

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

// "v1.4.0" / "1.4.0" → [1, 4, 0]; cokoli jiného (předběžná verze, vlastní značka) → null
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// > 0: a je novější než b. Nečitelná verze je vždy „starší“.
function cmpVersion(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const plain = (s) => String(s).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Stručný výtah z poznámek k vydání: [{ section, items }]. Bere nadpisy (## New, ## Fixes…) a pod nimi
 * tučné titulky odstavců nebo odrážky první úrovně – to, co se vejde do notifikace.
 */
function highlights(body, max = 8) {
  const out = [];
  let cur = null;
  let left = max;
  const sectionOf = (title) => { cur = { section: title, items: [] }; out.push(cur); };
  for (const raw of String(body || '').split(/\r?\n/)) {
    if (left <= 0) break;
    const h = /^#{1,4}\s+(.+?)\s*#*$/.exec(raw);
    if (h) { sectionOf(plain(h[1])); continue; }
    const bold = /^\*\*(.+?)\*\*/.exec(raw);
    const bullet = /^[-*]\s+(.+)$/.exec(raw);
    const text = bold ? plain(bold[1]) : bullet ? plain(bullet[1]) : '';
    if (!text) continue;
    if (!cur) sectionOf('');
    cur.items.push(text.length > 140 ? `${text.slice(0, 137).trimEnd()}…` : text);
    left--;
  }
  return out.filter((s) => s.items.length);
}

// Jedno vydání z odpovědi GitHubu → jen to, co se ukládá a ukazuje. Koncepty a předběžné verze se neberou.
function toRelease(r) {
  if (!r || r.draft || r.prerelease) return null;
  const v = parseVersion(r.tag_name);
  if (!v) return null;
  const version = v.join('.');
  const url = typeof r.html_url === 'string' && r.html_url.startsWith(`https://github.com/${REPO}/`)
    ? r.html_url : `https://github.com/${REPO}/releases/tag/v${version}`;
  return { version, publishedAt: typeof r.published_at === 'string' ? r.published_at : null, url, body: String(r.body || '').slice(0, MAX_BODY) };
}

class Updates {
  // quiet: neposílat do Telegramu/ntfy (náhled jen pro čtení) – zvonek ve webu dostane oznámení vždy
  constructor(ctx, { current = require('../package.json').version, fetchImpl = (...a) => fetch(...a), quiet = false, now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.current = current;
    this.fetch = fetchImpl;
    this.quiet = quiet;
    this.now = now;
    this.checking = null;
    const s = ctx.store.s;
    if (!s.updates || typeof s.updates !== 'object') s.updates = {};
    if (!Array.isArray(s.updates.releases)) s.updates.releases = [];
  }

  get st() { return this.ctx.store.s.updates; }
  get enabled() { return this.ctx.store.settings.updateCheck !== false; }

  // Vydání novější než nainstalovaná verze, nejnovější první
  newer() { return this.st.releases.filter((r) => cmpVersion(r.version, this.current) > 0); }

  summary() {
    const latest = this.enabled ? this.newer()[0] : null;
    return {
      current: this.current, enabled: this.enabled, latest: latest?.version || null, available: Boolean(latest),
      url: latest?.url || null, checkedAt: this.st.checkedAt || null, error: this.enabled ? this.st.error || null : null,
    };
  }

  // Pro web: přehled + poznámky k vydáním (novější, nainstalované i starší)
  view() {
    return {
      ...this.summary(),
      repoUrl: `https://github.com/${REPO}/releases`,
      releases: this.st.releases.map((r) => ({ ...r, newer: cmpVersion(r.version, this.current) > 0, installed: cmpVersion(r.version, this.current) === 0 })),
    };
  }

  async check({ force = false } = {}) {
    if (!this.enabled && !force) return this.summary();
    if (force && this.st.checkedAt && this.now() - Date.parse(this.st.checkedAt) < FORCE_MIN_MS) return this.summary();
    if (!this.checking) this.checking = this.run().finally(() => { this.checking = null; });
    await this.checking;
    return this.summary();
  }

  async run() {
    const { store } = this.ctx;
    try {
      const res = await this.fetch(RELEASES_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'updaterr' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error(I18N.t('updates.err.badAnswer'));
      const releases = data.map(toRelease).filter(Boolean)
        .sort((a, b) => cmpVersion(b.version, a.version)).slice(0, MAX_RELEASES);
      // Prázdná odpověď (např. dočasně skrytá vydání) nesmí smazat poznámky, které už máme
      if (releases.length) this.st.releases = releases;
      this.st.error = null;
    } catch (e) {
      this.st.error = String(e?.message || e).slice(0, 300);
      store.log('warn', I18N.t('updates.checkFailed', { error: this.st.error }));
    }
    this.st.checkedAt = new Date(this.now()).toISOString();
    store.save();
    if (!this.st.error) await this.announce();
  }

  // Novou verzi ohlásit jednou (zvonek + kanály). Další ohlášení až u ještě novější verze.
  async announce() {
    const latest = this.newer()[0];
    if (!latest || !this.enabled || this.st.notified === latest.version) return;
    this.st.notified = latest.version;
    this.ctx.store.save();
    const hl = highlights(latest.body);
    this.ctx.store.log('info', I18N.t('updates.available', { version: latest.version, current: this.current }));
    this.ctx.inbox?.add({
      kind: 'update', level: 'info', key: `u:new:${latest.version}`,
      title: I18N.t('updates.inbox.newTitle', { version: latest.version }),
      text: I18N.t('updates.inbox.newText', { current: this.current, changes: hl.flatMap((s) => s.items).slice(0, 3).join(' · ') }).trim(),
      link: { whatsnew: true, tab: 'settings' }, // původní web „Co je nového“ nemá, otevře aspoň Nastavení
    });
    const { notify, store } = this.ctx;
    if (this.quiet || !notify?.enabled || store.settings.notifyUpdates === false) return;
    const lines = hl.flatMap((s) => [s.section ? `<b>${esc(s.section)}</b>` : null, ...s.items.map((i) => `• ${esc(i)}`)].filter(Boolean));
    const html = `${I18N.t('updates.notify.new', { version: esc(latest.version), current: esc(this.current) })}` +
      (lines.length ? `\n\n${lines.join('\n')}` : '') + `\n\n${latest.url}`;
    await notify.send(html).catch((e) => store.log('warn', I18N.t('updates.notifyFailed', { error: e.message })));
  }

  // Po aktualizaci (běží novější verze než minule) dát do zvonku, co je nového. První spuštění jen zapíše verzi.
  noteUpgrade() {
    const { store } = this.ctx;
    const prev = this.st.ran;
    if (prev === this.current) return;
    this.st.ran = this.current;
    store.save();
    if (!prev || cmpVersion(this.current, prev) <= 0) return;
    const mine = this.st.releases.find((r) => cmpVersion(r.version, this.current) === 0);
    this.ctx.inbox?.add({
      kind: 'update', level: 'ok', key: `u:ran:${this.current}`,
      title: I18N.t('updates.inbox.updatedTitle', { version: this.current }),
      text: highlights(mine?.body).flatMap((s) => s.items).slice(0, 3).join(' · ') || I18N.t('updates.inbox.updatedText', { prev }),
      link: { whatsnew: true, tab: 'settings' }, // původní web „Co je nového“ nemá, otevře aspoň Nastavení
    });
  }

  // Volá se po startu a pak každou hodinu; na GitHub jde dotaz nejvýš jednou za CHECK_MS
  async tick() {
    if (this.enabled && !(this.st.checkedAt && this.now() - Date.parse(this.st.checkedAt) < CHECK_MS)) await this.check();
    this.noteUpgrade();
  }
}

module.exports = { Updates, parseVersion, cmpVersion, highlights, toRelease, REPO };
