'use strict';
/* ==========================================================================
   Pomocné funkce bez DOM – používá je app.js a dají se otestovat v Node (test/web.test.js)
   ========================================================================== */

// Bez diakritiky a malými písmeny: "Pelíšky" najde i "pelisky"
const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// Řazení: texty podle jazyka rozhraní (česky ch za h, Č za C…), čísla a data podle hodnoty
const uiLocale = () => globalThis.I18N?.locale || undefined;
const textCompare = (a, b, locale = uiLocale()) => String(a).localeCompare(String(b), locale, { sensitivity: 'base', numeric: true });
function compareValues(x, y, locale = uiLocale()) {
  if (typeof x === 'string' || typeof y === 'string') return textCompare(x ?? '', y ?? '', locale);
  return x > y ? 1 : x < y ? -1 : 0;
}

// Zkopírovat text: Clipboard API funguje jen na https/localhost – po http se použije skrytá textarea
async function copyText(text, { nav = globalThis.navigator, doc = globalThis.document } = {}) {
  if (nav?.clipboard?.writeText && globalThis.isSecureContext !== false) {
    try { await nav.clipboard.writeText(text); return true; } catch { /* zkusit náhradní cestu */ }
  }
  if (!doc?.body) return false;
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-1000px';
  ta.style.opacity = '0';
  // Otevřený modální dialog dělá zbytek stránky netečným (nejde tam označit text) – textarea patří do něj
  (doc.querySelector?.('dialog[open]') || doc.body).appendChild(ta);
  try {
    ta.select();
    return Boolean(doc.execCommand?.('copy'));
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

// Kolik kalendářních dní zbývá do `tm` (0 = dnes, 1 = zítra, záporné = minulost) – podle místní půlnoci,
// ne po 24 hodinách: co vyprší dnes večer, není „zítra“
function calendarDays(tm, now = Date.now()) {
  const day = (x) => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d; };
  return Math.round((day(tm) - day(now)) / 86400e3);
}

// „Název položky: zpráva“ v logu – kde název končí. Názvy samy dvojtečku mívají („Avatar: The Way of Water
// (2022): …“), proto se zkouší každé „: “ zleva, dokud úvod není známý název. -1 = žádný známý název.
function labelCut(msg, known) {
  for (let cut = msg.indexOf(': '); cut > 0; cut = msg.indexOf(': ', cut + 1)) if (known(msg.slice(0, cut))) return cut;
  return -1;
}

// Poznámky k vydání (Markdown z GitHubu) → bezpečné HTML. Umí jen to, co poznámky používají: nadpisy,
// odrážky ve dvou úrovních, tučné písmo a kurzívu, `kód` a odkazy na http(s). Vstup se nejdřív celý escapuje,
// takže cokoli jiného (včetně HTML v poznámkách) zůstane obyčejným textem.
function mdLite(src) {
  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const inline = (s) => escHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(„“"])\*([^*\s][^*]*)\*(?=[\s).,;:!?”“]|$)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const out = [];
  let para = [];
  let depth = 0;
  const flush = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
  const lists = (d) => { while (depth > d) { out.push('</li></ul>'); depth--; } };
  for (const raw of String(src ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { flush(); lists(0); continue; }
    const h = /^(#{1,4})\s+(.*?)\s*#*$/.exec(line);
    if (h) { flush(); lists(0); out.push(`<h${h[1].length <= 2 ? 3 : 4}>${inline(h[2])}</h${h[1].length <= 2 ? 3 : 4}>`); continue; }
    const b = /^(\s*)[-*]\s+(.*)$/.exec(raw);
    if (b) {
      flush();
      const d = Math.min(b[1].length >= 2 ? 2 : 1, depth + 1);
      if (d > depth) { out.push('<ul><li>'); depth = d; } else { lists(d); out.push('</li><li>'); }
      out.push(inline(b[2].trim()));
      continue;
    }
    if (depth && /^\s/.test(raw)) { out.push(` ${inline(line)}`); continue; } // pokračování odrážky
    lists(0);
    para.push(inline(line));
  }
  flush();
  lists(0);
  return out.join('');
}

if (typeof module !== 'undefined') module.exports = { fold, textCompare, compareValues, copyText, calendarDays, labelCut, mdLite };
