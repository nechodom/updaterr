const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTracks, audioBadges } = require('../src/proposalAudio');

test('only the Russian track supplies audio quality', () => {
  const page = '<b>Перевод:</b> Многоголосый профессиональный - <b>Example</b><br />' +
    'Видео: AVC 5000 kbps<br><b>Аудио 1:</b> AC-3, 48 kHz, 2 ch, 384 kbps — русский, многоголосый<br>' +
    'Аудио 2: AC3, 6 ch, 640 kbps — английский';
  assert.deepEqual(parseTracks(page), [{ voice: 'mvo', studio: 'Example', quality: 'AC-3 · 2 ch · 384 kbps' }]);
  assert.deepEqual(parseTracks('Аудио: MP3, 2 ch, 128 kbps — английский'), []);
});

test('studios and quality stay paired, missing fields are omitted', () => {
  assert.deepEqual(parseTracks('Аудио 1: MP3, 2 ch, 128 kbps | русский | двухголосый | First<br>' +
    'Аудио 2: AC3 | русский | дубляж | Second'), [
    { voice: 'dvo', studio: 'First', quality: 'MP3 · 2 ch · 128 kbps' },
    { voice: 'dub', studio: 'Second', quality: 'AC-3' },
  ]);
  assert.equal(audioBadges({ kind: 'merge', title: 'Film.1080p.RUS' }), undefined);
  assert.equal(audioBadges({ kind: 'quality', title: 'Film.MVO' }), undefined);
});

test('lookup is opt-in, limited to NNM topics and cached across polls', async t => {
  const before = process.env.NNM_AUDIO_BADGES;
  t.after(() => {
    if (before == null) delete process.env.NNM_AUDIO_BADGES;
    else process.env.NNM_AUDIO_BADGES = before;
  });
  const request = t.mock.method(globalThis, 'fetch', async () =>
    new Response('Аудио: AAC, 2 ch — русский', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  const c = { kind: 'merge', mergeLang: 'ru', infoUrl: 'https://nnmclub.to/forum/viewtopic.php?t=42' };
  delete process.env.NNM_AUDIO_BADGES;
  audioBadges(c);
  process.env.NNM_AUDIO_BADGES = '1';
  audioBadges({ ...c, infoUrl: c.infoUrl + '&key=test' });
  audioBadges({ ...c, mergeLang: 'en' });
  assert.equal(request.mock.callCount(), 0);
  audioBadges(c);
  audioBadges(c);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(audioBadges(c), [['AAC · 2 ch']]);
  assert.equal(request.mock.callCount(), 1);
});
