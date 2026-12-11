import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { remoteState, svgDataUrl, WAIT_TAILSCALE, SHOW_MS } from '../public/remote-ui.js';

// 0.3.5 段2-C2: 遠隔(スマホで見る)のボタン。出し分けは snapshot の remote だけで決める
const SVG = '<svg viewBox="0 0 2 2"><rect/></svg>';

test('遠隔: 自分用(canToggle)だけボタンが出る。撮影・標準・スマホ・古いサーバーは何も出さない', () => {
  assert.equal(remoteState({ enabled: true }).mode, 'hidden', '標準は enabled の真偽だけ');
  assert.equal(remoteState({ enabled: false }).mode, 'hidden');
  assert.equal(remoteState(undefined).mode, 'hidden');
  assert.equal(remoteState(null).mode, 'hidden');
  assert.equal(remoteState({ enabled: true, canToggle: false, qrSvg: SVG }).mode, 'hidden', 'canToggle が true でなければ QR も出さない');
  assert.equal(remoteState('x').mode, 'hidden');
});

test('遠隔: オフ → ボタン。オン+QR → QR と注意の1行。オンで QR 無し → Tailscale の案内(エラーにしない)', () => {
  assert.equal(remoteState({ enabled: false, canToggle: true, qrSvg: null, notice: null }).mode, 'off');
  const on = remoteState({ enabled: true, canToggle: true, qrSvg: SVG, notice: '同じネットワークの人も URL を知れば見られます。URL を人に見せないでください' });
  assert.equal(on.mode, 'on'); assert.equal(on.qrSvg, SVG); assert.match(on.notice, /URL を人に見せないでください/);
  const w = remoteState({ enabled: true, canToggle: true, qrSvg: null, notice: 'x' });
  assert.equal(w.mode, 'waiting');
  assert.match(WAIT_TAILSCALE, /Tailscale/);
  assert.equal(remoteState({ enabled: true, canToggle: true, qrSvg: '<script>', notice: null }).mode, 'waiting', 'svg でない文字列は出さない');
});

test('遠隔: QR は img の data URL で出す(innerHTML にしない)。URL は snapshot でなく応答から。60秒で消す', () => {
  assert.ok(svgDataUrl(SVG).startsWith('data:image/svg+xml,%3Csvg'));
  const src = fs.readFileSync(new URL('../public/remote-ui.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML/.test(src));
  assert.match(src, /\/remote\/enable/); assert.match(src, /\/remote\/disable/); assert.match(src, /\/remote-info/);
  assert.equal(SHOW_MS, 60000);
  assert.match(fs.readFileSync(new URL('../public/floor.js', import.meta.url), 'utf8'), /mountRemote\(scope\)/);
});
