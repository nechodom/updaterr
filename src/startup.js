// Po restartu serveru startují Radarr, Sonarr a qBittorrent zároveň s Updaterrem a pár sekund ještě
// neodpovídají. Místo okamžité chyby se na ně chvíli čeká; chyba se hlásí až po uplynutí lhůty.

// Špatný klíč nebo adresa (HTTP 4xx) se čekáním nespraví – to se hlásí hned
const permanent = (e) => /\bHTTP 4\d\d\b/.test(String(e?.message || e));

/**
 * Zavolá fn; když selže, zkouší to znovu po delayMs, dokud neuplyne deadline (čas v ms).
 * Vrátí výsledek fn, nebo vyhodí poslední chybu. onWait se zavolá jednou, před prvním čekáním.
 */
async function connectWithWait(fn, { deadline = 0, delayMs = 3000, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onWait } = {}) {
  let waited = false;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      const left = deadline - now();
      if (permanent(e) || left <= 0) throw e;
      if (!waited) { waited = true; onWait?.(e, left); }
      await sleep(Math.min(delayMs, left));
    }
  }
}

// STARTUP_WAIT_SEC: jak dlouho po startu čekat na služby (výchozí 90 s, 0 = nečekat)
function startupWaitMs(env = process.env) {
  const n = Number(env.STARTUP_WAIT_SEC);
  return (env.STARTUP_WAIT_SEC != null && env.STARTUP_WAIT_SEC !== '' && Number.isFinite(n) ? Math.min(600, Math.max(0, n)) : 90) * 1000;
}

module.exports = { connectWithWait, startupWaitMs, permanent };
