import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 0.3.5: 60秒で snapshot から QR が消えても、「QR と URL を表示」で /remote-info から取り直して出せる
const src = fs.readFileSync(new URL('../public/remote-ui.js', import.meta.url), 'utf8');
test('表示ボタンは押すたびに /remote-info の qrSvg を取り、取れなければ Tailscale の注意', () => {
  assert.match(src, /hideBtn\.addEventListener\('click', \(\) => \{ void showQr\(\); \}\)/);
  assert.match(src, /async function showQr\(\) \{[\s\S]*fetch\('\/remote-info'[\s\S]*showOutcome\(j\)/);
  assert.match(src, /tsMsg = true;[\s\S]*showReason\(o\.reason\)/);
});
test('QR が無い状態(waiting)でもボタンは出し、60秒で消す性質は維持', () => {
  assert.match(src, /st\.mode === 'waiting'\) \{ const keep = reasonRow\.textContent; if \(!keep\) clearSecret\(\); msg\.textContent = tsMsg \? WAIT_TAILSCALE : ''; hideBtn\.hidden = false/);
  assert.match(src, /SHOW_MS = 60_000/);
});
