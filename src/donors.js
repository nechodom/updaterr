// Audio donors by protocol: torrents through qBittorrent, Usenet through NZBGet (usenet.js). Here are the rules for
// choosing them (which client is there, how they compare) and the torrent side of the common client interface:
//
//   prepare(staging)               make sure the client is reachable and ready, otherwise throw
//   add(x, { dir, tags })          start downloading source `x`; tags identify the download, the last one is unique
//   track(x, { tag, since, inSet, select, knownBad })
//                                  one look at the download. Fields the client needs later are stored in `x`.
//       → null                     nothing to do yet
//       → { fail: { reason, … } }  the donor can't be used: blame = the release itself is bad, code = kind of failure,
//                                  into = already known bad donor, keep = leave the download in the client
//       → { size, left, progress, speed, seeds, eta, waiting, step, complete, text }
//                                  waiting = in a queue or paused by hand (not "without progress"), step = changes with progress other than bytes
//   files(x)                       videos of a finished download: [{ name, path, size }]
//   stalled(x, hours, inSet)       text for "no progress"
const path = require('node:path');
const { t } = require('./i18n');

const isUsenet = (x) => x?.protocol === 'usenet';
const protocolOf = (x) => (isUsenet(x) ? 'usenet' : 'torrent');
const canDownload = (ctx, x) => Boolean(isUsenet(x) ? ctx.nzbget?.enabled : ctx.qbit?.enabled);
const anyClient = (ctx) => Boolean(ctx.qbit?.enabled || ctx.nzbget?.enabled);

// Usenet releases have no seeders: null, and in comparisons they count as a well seeded torrent (rank() in search.js
// uses the same number)
const WELL_SEEDED = 64;
const seedersOf = (r) => (isUsenet(r) ? null : Number(r.seeders) || 0);
// Seeders in "logarithmic" buckets, so that 400 vs 380 doesn't beat a better source
const seedRank = (r) => Math.floor(Math.log2((seedersOf(r) ?? WELL_SEEDED) + 1));
const isDead = (r, st) => !isUsenet(r) && seedersOf(r) < st.minSeeders;
const lowSeeds = (r, st) => !isUsenet(r) && seedersOf(r) < st.minSeeders * 3;
// The weakest torrent of a set; null = no torrent in it
function minSeeders(list) {
  const n = list.filter((x) => !isUsenet(x)).map((x) => Number(x.seeders) || 0);
  return n.length ? Math.min(...n) : null;
}
const ageDays = (r) => Math.round(r.ageHours != null ? r.ageHours / 24 : r.age || 0);

const ageText = (x) => (x.ageDays == null ? t('donor.usenet') : t('donor.usenetAge', { count: x.ageDays }));
// "12 seeders", for a Usenet donor its age instead
const aliveText = (x) => (x.seeders == null && isUsenet(x) ? ageText(x) : t('notify.seeders', { n: x.seeders ?? '?' }));
// A candidate with a Usenet donor and no torrent at all (usenetDonor() in the web): it shows its age instead of seeders
const usenetDonor = (c) => c.seeders == null && ((c.kind === 'merge' && isUsenet(c)) || isUsenet(c.donor));
// aliveText() for a candidate of a proposal. Whole-file replacements keep the text they always had.
const candidateAlive = (c) => (usenetDonor(c) ? ageText(c) : t('notify.seeders', { n: c.seeders ?? '?' }));
// Texts about a set speak of torrents; with Usenet in it they speak of releases ("….usenet" in the locales)
const setKey = (key, parts) => ((parts || []).some(isUsenet) ? `${key}.usenet` : key);

class TorrentDonors {
  constructor(ctx) { this.ctx = ctx; }

  get qbit() { return this.ctx.qbit; }

  prepare(staging) { return this.qbit.ensureCategory(this.ctx.store.settings.qbitCategory, staging); }

  add(x, { dir, tags }) {
    return this.qbit.add({
      downloadUrl: x.downloadUrl, magnetUrl: x.magnetUrl,
      savepath: dir, category: this.ctx.store.settings.qbitCategory, tags: ['updaterr', ...tags].join(','), noShareLimits: true,
    });
  }

  async track(x, { tag, since, inSet, select, knownBad }) {
    const { title } = x;
    const q = await this.qbit.byTag(tag);
    if (!q) {
      // Torrent tam už byl a zmizel – odebral ho někdo jiný (limit seedování, ručně); donor za to nemůže
      if (x.hash) return { fail: { reason: inSet ? t('merge.set.goneTorrent', { title }) : t('merge.goneTorrent') } };
      if (Date.now() - since > 15 * 60e3) return { fail: { reason: inSet ? t('merge.set.notInQbit', { title }) : t('merge.neverAppeared'), blame: true, code: 'torrent' } };
      return null;
    }
    x.hash = q.hash;
    x.savePath = q.save_path;
    if (!x.shareUnlimited) {
      await this.qbit.unlimitShare(q.hash).catch(() => {});
      x.shareUnlimited = true;
    }
    if (!x.hashChecked) {
      // Hash u části indexerů (1337x) známe až z qBittorrentu – stejný torrent pod jiným názvem / GUID
      x.hashChecked = true;
      const bad = knownBad({ guid: x.guid, infoHash: q.hash });
      if (bad) return { fail: { reason: t(inSet ? 'merge.set.sameBad' : 'merge.sameBad', { title, bad: bad.title, reason: bad.reason }), into: bad } };
    }
    if (!x.filesSelected) {
      const files = await this.qbit.files(q.hash);
      if (files?.length) {
        const wanted = select(files);
        if (!wanted.size) return { fail: { reason: inSet ? t('merge.set.noVideo', { title }) : t('merge.noVideo'), blame: true } };
        await this.qbit.setFilePriority(q.hash, files.filter((f) => !wanted.has(f.index)).map((f) => f.index), 0);
        x.filesSelected = true;
        return null; // průběh přečteme příště, až qBittorrent přepočítá vybrané soubory
      }
      if (inSet) return null; // metadata magnetu ještě nedorazila
    }
    if (/error|missingFiles/i.test(q.state)) {
      return { fail: { reason: t(inSet ? 'merge.set.qbitError' : 'merge.qbitError', { title, state: q.state }), blame: true, code: 'torrent' } };
    }
    const left = Number(q.amount_left) || 0;
    const progress = Number(q.progress) || 0;
    const paused = /^(stopped|paused)/i.test(q.state); // by hand: the user starts it again, or cancels the job
    return {
      size: Number(q.size) || 0, left, progress, speed: Number(q.dlspeed) || 0, seeds: Number(q.num_seeds) || 0,
      eta: q.eta > 0 && q.eta < 8640000 ? q.eta : null,
      waiting: paused || /^queued/i.test(q.state), paused, // fronta qBittorrentu není „bez pokroku“
      // moving = out of qBittorrent's folder for unfinished downloads: the files are not at save_path yet
      complete: Boolean(x.filesSelected) && (left === 0 || progress >= 1) && !/^(moving|checking)/i.test(q.state),
      text: paused ? t('merge.paused') : t('merge.progress', { seeds: q.num_seeds, speed: (q.dlspeed / 1024 ** 2).toFixed(1) }),
    };
  }

  async files(x) {
    const files = await this.qbit.files(x.hash);
    return files.filter((f) => f.priority > 0).map((f) => ({ name: f.name, path: path.join(x.savePath, f.name), size: f.size }));
  }

  stalled(x, hours, inSet) { return inSet ? t('merge.set.stalled', { hours, title: x.title }) : t('download.noProgress', { hours }); }
}

module.exports = {
  TorrentDonors, isUsenet, protocolOf, canDownload, anyClient, seedersOf, seedRank, isDead, lowSeeds, minSeeders, ageDays, aliveText, usenetDonor, candidateAlive, setKey,
};
