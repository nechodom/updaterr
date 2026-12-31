'use strict';

const { voiceTypes } = require('./lang');
const { t } = require('./i18n');

// Only trust the language of the audio row. A tracker can append RUS to every title.
function parseTracks(html) {
  const lines = html.replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').split(/\r?\n/);
  const credit = lines.find(s => /^\s*Перевод:/i.test(s)) || '';
  const tracks = [];
  for (const line of lines) {
    if (!/^\s*Аудио\s*\d*\s*:/i.test(line) || !/русский/i.test(line) || line.length > 512) continue;
    const codec = line.match(/\b(E-?AC-?3|AC-?3|MP3|AAC|FLAC|DTS(?:-HD)?|TrueHD)\b/i)?.[1];
    const channels = line.match(/\b(\d{1,2})\s*ch\b/i)?.[1];
    const rate = line.match(/\b(\d{2,4})\s*(?:kbps|кбит\/с)/i)?.[1];
    const studio = line.split('|')[3]?.trim();
    tracks.push({
      voice: voiceTypes(line)[0],
      studio: studio && studio.length <= 48 ? studio : undefined,
      quality: [codec?.toUpperCase().replace(/^AC3$/, 'AC-3'), channels && channels + ' ch', rate && rate + ' kbps'].filter(Boolean).join(' · '),
    });
  }
  if (tracks.length === 1) {
    tracks[0].studio ||= credit.match(/\s[-–—]\s+([\p{L}\d ._-]{1,48})\s*$/u)?.[1].trim();
    tracks[0].voice ||= voiceTypes(credit)[0];
  }
  return tracks.filter(x => x.voice || x.studio || x.quality);
}

async function lookup(id) {
  const res = await fetch('https://nnmclub.to/forum/viewtopic.php?t=' + id, {
    redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'Updaterr' },
  });
  if (!res.ok) { await res.body?.cancel(); return []; }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 512 * 1024) return [];
    chunks.push(chunk);
  }
  const encoding = /utf-8/i.test(res.headers.get('content-type')) ? 'utf-8' : 'windows-1251';
  return parseTracks(new TextDecoder(encoding).decode(Buffer.concat(chunks)));
}

// The dashboard polls. Never block a response, persist scraped data or fetch arbitrary indexer URLs.
const cache = new Map();
let active = 0;
function audioBadges(c) {
  if (c.kind !== 'merge' || c.set) return undefined;
  const id = process.env.NNM_AUDIO_BADGES === '1' && c.mergeLang === 'ru' &&
    /^https:\/\/nnmclub\.to\/forum\/viewtopic\.php\?t=(\d{1,10})$/.exec(c.infoUrl)?.[1];
  if (id) {
    if (cache.size >= 256) {
      for (const [key, value] of cache) if (value.until < Date.now()) cache.delete(key);
    }
    let entry = cache.get(id);
    if ((!entry || entry.until < Date.now()) && active < 2 && cache.size < 256) {
      entry = { until: Date.now() + 300000 };
      cache.set(id, entry);
      active++;
      lookup(id).then(rows => {
        entry.rows = rows;
        if (rows.length) entry.until = Date.now() + 86400000;
      }).catch(() => {}).finally(() => { active--; });
    }
    if (entry?.rows?.length) return entry.rows.map(({ voice, studio, quality }) =>
      [voice && t('merge.voice.' + voice), studio, quality].filter(Boolean));
  }
  const voices = voiceTypes(c.title).map(v => t('merge.voice.' + v));
  return voices.length ? [voices] : undefined;
}

module.exports = { audioBadges, parseTracks };
