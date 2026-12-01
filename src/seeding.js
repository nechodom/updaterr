// Co s torrentem, který Updaterr už nepotřebuje (donor po sloučení, nepovedený nebo zrušený donor, torrent po importu):
//  - qbitKeepTorrents: nikdy ho nemazat – v qBittorrentu zůstane i se soubory, o odebrání se stará uživatel
//  - seedRespectIndexer: dostažený torrent smazat až po splnění požadavků indexeru na seedování (poměr NEBO doba).
//    Požadavky se berou z indexerů Radarru/Sonarru (seedCriteria) – tam je Prowlarr synchronizuje.
//  - jinak smazat hned (dosavadní chování)
// Torrent, který zůstává, dostane zpět limity seedování: donory se přidávají bez limitů, aby je qBittorrent
// neodebral dřív, než se zpracují (qbit.js).
const fs = require('node:fs');
const path = require('node:path');
const { t: tr } = require('./i18n');

const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/**
 * Požadavky na seedování z indexeru Radarru/Sonarru: { ratio, minutes } nebo null, když žádné nemá.
 * pack = balík sezóny (Sonarr má pro něj vlastní dobu) – bere se ta delší.
 */
function criteriaOf(indexer, { pack = false } = {}) {
  const f = Object.fromEntries((indexer?.fields || []).map((x) => [x.name, x.value]));
  const ratio = pos(f['seedCriteria.seedRatio']);
  const time = pos(f['seedCriteria.seedTime']);
  const packTime = pos(f['seedCriteria.seasonPackSeedTime']);
  const minutes = pack ? Math.max(time || 0, packTime || 0) || null : time;
  return ratio || minutes ? { ratio, minutes } : null;
}

// Splněno, když je dosažen poměr NEBO doba (stejně jako u Radarru/Sonarru). `t` = torrent z torrents/info.
function satisfied(t, c) {
  if (!c) return true;
  if (c.ratio && Number(t.ratio) >= c.ratio) return true;
  if (c.minutes && Number(t.seeding_time) >= c.minutes * 60) return true;
  return false;
}

class Seeding {
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = {}; // { [app]: { at, list } }
  }

  get holds() { return (this.ctx.store.s.seedHolds ||= {}); }

  // Indexery aplikace (10 min v paměti). Když se nedají načíst, požadavky nejsou známé → null.
  async indexers(app) {
    const c = this.cache[app];
    if (c && Date.now() - c.at < 10 * 60e3) return c.list;
    const client = this.ctx[app];
    if (!client?.enabled) return null;
    try {
      const list = (await client.get('/indexer')) || [];
      this.cache[app] = { at: Date.now(), list };
      return list;
    } catch (e) {
      this.ctx.store.log('warn', tr('seeding.indexersFailed', { app: app === 'radarr' ? 'Radarr' : 'Sonarr', error: e.message }));
      return null;
    }
  }

  async criteria(app, indexerId, opts) {
    if (!this.ctx.store.settings.seedRespectIndexer || indexerId == null) return null;
    const list = await this.indexers(app);
    return criteriaOf(list?.find((i) => i.id === indexerId), opts);
  }

  /**
   * Torrent už není potřeba. remove = Updaterr by ho smazal (false = má zůstat, např. „donor po sloučení nemazat“).
   * Vrací 'deleted' | 'gone' (v qBittorrentu není) | 'kept' (zůstává napořád) | 'held' (smaže se po doseedování).
   * Soubory torrentu volající maže jen při 'deleted' / 'gone'.
   */
  async release({ app, indexerId, pack = false, hash, tag, dir, root, label, title, remove = true }) {
    const { store, qbit } = this.ctx;
    const st = store.settings;
    const keep = !remove || st.qbitKeepTorrents;
    const respect = !keep && st.seedRespectIndexer;
    let t = null;
    if (!hash || keep || respect) {
      t = tag ? await qbit.byTag(tag) : null;
      if (!t && hash && qbit.byHashes) t = (await qbit.byHashes([hash]))[0] || null;
      if (!t) return 'gone';
      hash = t.hash;
    }
    const crit = keep || respect ? await this.criteria(app, indexerId, { pack }) : null;
    if (keep) {
      // Zpět limity seedování: podle indexeru, jinak globální nastavení qBittorrentu (-2)
      await qbit.setShareLimits(hash, crit ? { ratio: crit.ratio ?? -1, minutes: crit.minutes ?? -1, inactive: -1 } : {});
      delete this.holds[String(hash).toLowerCase()];
      return 'kept';
    }
    if (crit && Number(t.progress) >= 1 && !satisfied(t, crit)) {
      const key = String(hash).toLowerCase();
      if (!this.holds[key]) {
        store.log('info', tr('seeding.held', { label, title: title || t.name || hash, need: needLabel(crit) }));
      }
      this.holds[key] = { since: Date.now(), ...this.holds[key], label, title: title || t.name || null, app, indexerId, ...crit, dir: dir || null, root: root || null };
      store.save();
      return 'held';
    }
    await qbit.delete(hash, true);
    return 'deleted';
  }

  // Podržené torrenty: po splnění požadavků smazat i se soubory. Zapnuté „nikdy nemazat“ je nechá být.
  async tick() {
    const { store, qbit } = this.ctx;
    const hashes = Object.keys(this.holds);
    if (!hashes.length || !qbit?.enabled) return;
    if (store.settings.qbitKeepTorrents) {
      await qbit.setShareLimits(hashes.join('|'), {}).catch(() => {});
      store.s.seedHolds = {};
      store.save();
      return;
    }
    const byHash = new Map((await qbit.byHashes(hashes)).map((t) => [String(t.hash).toLowerCase(), t]));
    for (const h of hashes) {
      const hold = this.holds[h];
      const t = byHash.get(h);
      // Vypnuté „respektovat požadavky“ = smazat hned; torrent, který zmizel, už jen uklidit
      if (t && store.settings.seedRespectIndexer && !satisfied(t, hold)) continue;
      if (t) {
        await qbit.delete(h, true);
        store.log('info', tr('seeding.released', { label: hold.label, title: hold.title || t.name || h }));
      }
      if (hold.dir) fs.rmSync(hold.dir, { recursive: true, force: true });
      // Složka úlohy: pryč, až když v ní po posledním torrentu nic nezbylo
      if (hold.root) removeEmptyDirs(hold.root, hold.dir);
      delete this.holds[h];
      store.save();
    }
  }
}

// Prázdné složky od `from` nahoru až po `root` (včetně) smazat
function removeEmptyDirs(root, from) {
  let d = from && from.startsWith(root + path.sep) ? path.dirname(from) : root;
  for (;;) {
    try { fs.rmdirSync(d); } catch { return; }
    if (d === root) return;
    d = path.dirname(d);
  }
}

function needLabel(c) {
  return [c.ratio ? tr('seeding.needRatio', { ratio: c.ratio }) : null, c.minutes ? tr('seeding.needTime', { hours: Math.round(c.minutes / 6) / 10 }) : null]
    .filter(Boolean).join(tr('seeding.or'));
}

module.exports = { Seeding, criteriaOf, satisfied };
