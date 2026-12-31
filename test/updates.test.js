const test = require('node:test');
const assert = require('node:assert');
require('../src/i18n').setLocale('cs'); // testy ověřují české texty
const { Updates, parseVersion, cmpVersion, highlights, toRelease } = require('../src/updates');
const { Inbox } = require('../src/inbox');
const { DEFAULT_SETTINGS, validateSettings } = require('../src/store');
const { mdLite } = require('../public/lib');

const NOTES = `## New

**More dub languages** (#11)
Any number of extra dubs per instance.

**Update notification**
- shown in the header
- sent to Telegram

## Fixes

- Manual search always asks the indexers
- \`maxSearchesPerDay\` counts real searches only
`;
const gh = (tag, extra = {}) => ({ tag_name: tag, html_url: `https://github.com/nechodom/updaterr/releases/tag/${tag}`, published_at: '2026-12-05T10:00:00Z', body: NOTES, ...extra });

// Falešné prostředí: store, zvonek, kanály a GitHub (fetch)
function setup({ current = '1.3.1', releases = [gh('v1.4.0'), gh('v1.3.1'), gh('v1.3.0')], settings = {}, state, quiet = false, channels = true, status = 200 } = {}) {
  const logs = [];
  const store = {
    s: { settings: { updateCheck: true, notifyUpdates: true, ...settings }, ...(state ? { updates: state } : {}) },
    get settings() { return this.s.settings; }, save() {}, log(level, msg) { logs.push([level, msg]); },
  };
  const sent = [];
  const calls = [];
  const ctx = { store, inbox: new Inbox(store), notify: { enabled: channels, send: async (html) => { sent.push(html); } } };
  let t = Date.parse('2026-12-05T12:00:00Z');
  const env = { fail: null, releases };
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (env.fail) throw new Error(env.fail);
    return { ok: status === 200, status, json: async () => env.releases };
  };
  const up = new Updates(ctx, { current, fetchImpl, quiet, now: () => t });
  return { up, ctx, store, sent, calls, logs, env, advance: (ms) => { t += ms; } };
}

test('verze: čtení a porovnání', () => {
  assert.deepStrictEqual(parseVersion('v1.4.0'), [1, 4, 0]);
  assert.deepStrictEqual(parseVersion('1.10.2'), [1, 10, 2]);
  assert.strictEqual(parseVersion('v1.4.0-rc1'), null);
  assert.strictEqual(parseVersion('nightly'), null);
  assert.ok(cmpVersion('1.10.0', '1.9.9') > 0, 'čísla, ne text');
  assert.ok(cmpVersion('v1.3.1', '1.4.0') < 0);
  assert.strictEqual(cmpVersion('v1.3.1', '1.3.1'), 0);
  assert.ok(cmpVersion('nesmysl', '1.0.0') < 0, 'nečitelná verze není nikdy novější');
});

test('vydání z GitHubu: koncepty, předběžné verze a cizí odkazy se neberou', () => {
  assert.strictEqual(toRelease(gh('v1.4.0', { draft: true })), null);
  assert.strictEqual(toRelease(gh('v1.4.0', { prerelease: true })), null);
  assert.strictEqual(toRelease(gh('v1.4.0-beta')), null);
  const r = toRelease(gh('v1.4.0', { html_url: 'https://evil.example/x', body: 'x'.repeat(50_000) }));
  assert.strictEqual(r.url, 'https://github.com/nechodom/updaterr/releases/tag/v1.4.0');
  assert.strictEqual(r.body.length, 12_000);
});

test('výtah z poznámek: sekce, tučné titulky a odrážky první úrovně', () => {
  assert.deepStrictEqual(highlights(NOTES), [
    { section: 'New', items: ['More dub languages', 'Update notification', 'shown in the header', 'sent to Telegram'] },
    { section: 'Fixes', items: ['Manual search always asks the indexers', 'maxSearchesPerDay counts real searches only'] },
  ]);
  assert.strictEqual(highlights(NOTES, 2).flatMap((s) => s.items).length, 2);
  assert.deepStrictEqual(highlights(''), []);
  assert.deepStrictEqual(highlights(undefined), []);
});

test('nová verze: ohlásí se jednou – zvonek, kanály, přehled pro web', async () => {
  const { up, ctx, sent, calls, advance } = setup();
  const s = await up.check();
  assert.deepStrictEqual([s.current, s.latest, s.available], ['1.3.1', '1.4.0', true]);
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.github\.com\/repos\/nechodom\/updaterr\/releases/);
  assert.deepStrictEqual(Object.keys(calls[0].opts.headers).sort(), ['Accept', 'User-Agent'], 'ven nejde nic o instalaci');
  assert.strictEqual(calls[0].opts.headers['User-Agent'], 'updaterr');

  const n = ctx.inbox.list;
  assert.strictEqual(n.length, 1);
  assert.strictEqual(n[0].kind, 'update');
  assert.strictEqual(n[0].title, 'Je dostupný Updaterr 1.4.0');
  assert.match(n[0].text, /^Máš 1\.3\.1\. More dub languages · Update notification/);
  assert.deepStrictEqual(n[0].link, { whatsnew: true, tab: 'settings' });

  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], /Vyšel <b>Updaterr 1\.4\.0<\/b> \(máš 1\.3\.1\)/);
  assert.match(sent[0], /<b>New<\/b>\n• More dub languages/);
  assert.match(sent[0], /<b>Fixes<\/b>\n• Manual search/);
  assert.ok(sent[0].endsWith('https://github.com/nechodom/updaterr/releases/tag/v1.4.0'));

  // další kontrola téže verze už nic neposílá
  advance(13 * 3600e3);
  await up.tick();
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(ctx.inbox.list.length, 1);

  const v = up.view();
  assert.deepStrictEqual(v.releases.map((r) => [r.version, r.newer, r.installed]), [['1.4.0', true, false], ['1.3.1', false, true], ['1.3.0', false, false]]);
});

test('ještě novější verze se ohlásí znovu', async () => {
  const { up, sent, env, advance } = setup();
  await up.check();
  env.releases = [gh('v1.4.1'), ...env.releases];
  advance(13 * 3600e3);
  await up.tick();
  assert.strictEqual(sent.length, 2);
  assert.match(sent[1], /Updaterr 1\.4\.1/);
});

test('aktuální verze: nic se neohlašuje', async () => {
  const { up, ctx, sent } = setup({ current: '1.4.0' });
  const s = await up.check();
  assert.deepStrictEqual([s.latest, s.available], [null, false]);
  assert.strictEqual(ctx.inbox.list.length, 0);
  assert.strictEqual(sent.length, 0);
});

test('kanály: vypnuté notifyUpdates nebo náhled jen pro čtení → jen zvonek', async () => {
  for (const opts of [{ settings: { notifyUpdates: false } }, { quiet: true }, { channels: false }]) {
    const { up, ctx, sent } = setup(opts);
    await up.check();
    assert.strictEqual(sent.length, 0);
    assert.strictEqual(ctx.inbox.list.length, 1);
  }
});

test('chyba kanálu nezabrání ohlášení a neopakuje se', async () => {
  const { up, ctx, logs } = setup();
  ctx.notify.send = async () => { throw new Error('Telegram HTTP 502'); };
  await up.check();
  assert.strictEqual(ctx.inbox.list.length, 1);
  assert.ok(logs.some(([l, m]) => l === 'warn' && /Telegram HTTP 502/.test(m)));
});

test('vypnutá kontrola: na GitHub se nejde a nic se nenabízí', async () => {
  const { up, calls, store } = setup({ settings: { updateCheck: false } });
  await up.tick();
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(up.summary().available, false);
  // i s poznámkami z dřívějška se vypnutá kontrola tváří jako „nic nového“
  store.s.updates.releases = [toRelease(gh('v1.4.0'))];
  assert.deepStrictEqual([up.summary().available, up.summary().enabled], [false, false]);
});

test('kontrola nejvýš jednou za 12 hodin; ruční hned, ale ne dvakrát za sebou', async () => {
  const { up, calls, advance } = setup();
  await up.tick();
  advance(3600e3);
  await up.tick();
  assert.strictEqual(calls.length, 1);
  await up.check({ force: true });
  assert.strictEqual(calls.length, 2);
  await up.check({ force: true });
  assert.strictEqual(calls.length, 2, 'druhé kliknutí do 30 s se neposílá');
  advance(12 * 3600e3);
  await up.tick();
  assert.strictEqual(calls.length, 3);
});

test('nedostupný GitHub: chyba v přehledu, uložené poznámky zůstanou', async () => {
  const { up, env, logs, advance, ctx } = setup({ current: '1.4.0' });
  await up.check();
  env.fail = 'fetch failed';
  advance(13 * 3600e3);
  await up.tick();
  assert.strictEqual(up.summary().error, 'fetch failed');
  assert.strictEqual(up.view().releases.length, 3);
  assert.ok(logs.some(([l, m]) => l === 'warn' && /Kontrola nové verze se nepovedla: fetch failed/.test(m)));
  assert.strictEqual(ctx.inbox.list.length, 0, 'výpadek není důvod k oznámení');
  env.fail = null;
  advance(13 * 3600e3);
  await up.tick();
  assert.strictEqual(up.summary().error, null);
});

test('odpověď s chybou (limit GitHubu) ani prázdný seznam nesmažou, co už máme', async () => {
  const a = setup({ status: 403 });
  await a.up.check();
  assert.strictEqual(a.up.summary().error, 'GitHub HTTP 403');
  const b = setup();
  await b.up.check();
  b.env.releases = [];
  b.advance(13 * 3600e3);
  await b.up.tick();
  assert.strictEqual(b.up.view().releases.length, 3);
  b.env.releases = { message: 'rate limited' };
  b.advance(13 * 3600e3);
  await b.up.tick();
  assert.match(b.up.summary().error, /nečekaná odpověď/);
});

test('po aktualizaci: do zvonku přijde, co je nového; první spuštění a stejná verze nic', async () => {
  // první spuštění: jen si zapamatuje verzi
  const first = setup({ current: '1.4.0' });
  await first.up.tick();
  assert.strictEqual(first.ctx.inbox.list.length, 0);
  assert.strictEqual(first.store.s.updates.ran, '1.4.0');

  // minule běžela 1.3.1, teď 1.4.0 a poznámky jsou z dřívější kontroly
  const state = { ran: '1.3.1', notified: '1.4.0', checkedAt: '2026-12-05T11:00:00Z', releases: [toRelease(gh('v1.4.0')), toRelease(gh('v1.3.1'))] };
  const { up, ctx, calls, sent } = setup({ current: '1.4.0', state });
  await up.tick();
  assert.strictEqual(calls.length, 0, 'kontrola před hodinou stačí');
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(ctx.inbox.list.length, 1);
  assert.strictEqual(ctx.inbox.list[0].title, 'Aktualizováno na Updaterr 1.4.0');
  assert.strictEqual(ctx.inbox.list[0].level, 'ok');
  assert.match(ctx.inbox.list[0].text, /^More dub languages · Update notification/);
  await up.tick();
  assert.strictEqual(ctx.inbox.list.length, 1, 'jen jednou');

  // bez poznámek (GitHub nedostupný, kontrola vypnutá) aspoň obecný text; návrat ke starší verzi nic
  const blind = setup({ current: '1.4.0', state: { ran: '1.3.1' }, settings: { updateCheck: false } });
  await blind.up.tick();
  assert.strictEqual(blind.ctx.inbox.list[0].text, 'Předtím 1.3.1. Otevři a podívej se, co se změnilo.');
  const down = setup({ current: '1.3.0', state: { ran: '1.3.1' }, settings: { updateCheck: false } });
  await down.up.tick();
  assert.strictEqual(down.ctx.inbox.list.length, 0);
});

test('nastavení: kontrola je zapnutá, jde vypnout a hodnoty se ověřují', () => {
  assert.strictEqual(DEFAULT_SETTINGS.updateCheck, true);
  assert.strictEqual(DEFAULT_SETTINGS.notifyUpdates, true);
  assert.deepStrictEqual(validateSettings({ updateCheck: false, notifyUpdates: false }, DEFAULT_SETTINGS).values, { updateCheck: false, notifyUpdates: false });
  assert.strictEqual(validateSettings({ updateCheck: 'ne' }, DEFAULT_SETTINGS).errors.length, 1);
});

test('web: poznámky k vydání se vykreslí bezpečně', () => {
  const html = mdLite(NOTES);
  assert.match(html, /^<h3>New<\/h3><p><b>More dub languages<\/b> \(#11\)<br>Any number of extra dubs per instance\.<\/p>/);
  assert.match(html, /<ul><li>shown in the header<\/li><li>sent to Telegram<\/li><\/ul>/);
  assert.match(html, /<code>maxSearchesPerDay<\/code>/);
  // HTML z poznámek je text, odkazy jen na http(s), uvozovky nevyskočí z atributu
  const bad = mdLite('<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://x.y/"onmouseover="z) <script>x</script>');
  assert.ok(!/<img|<script|javascript:alert\(1\)"|"onmouseover="/.test(bad));
  assert.match(bad, /&lt;img src=x/);
  assert.match(mdLite('[ok](https://github.com/nechodom/updaterr)'), /^<p><a href="https:\/\/github\.com\/nechodom\/updaterr" target="_blank" rel="noopener noreferrer">ok<\/a><\/p>$/);
  // vnořené odrážky a pokračování řádku
  assert.strictEqual(mdLite('- a\n  - b\n  pokračování\n- c'), '<ul><li>a<ul><li>b pokračování</li></ul></li><li>c</li></ul>');
  // kurzíva jen kolem slov – hvězdička v textu (2 * 3, *.mkv) zůstane
  assert.strictEqual(mdLite('Settings → *More dub languages* (2 * 3 * 4, *.mkv)'), '<p>Settings → <i>More dub languages</i> (2 * 3 * 4, *.mkv)</p>');
  assert.strictEqual(mdLite(''), '');
  assert.strictEqual(mdLite(null), '');
});
