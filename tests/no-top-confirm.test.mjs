// 赤い「社長の回答待ち」帯(#attn)は出さない。確認はオフィスの中(判断カード・ビルの確認待ちボタン)にだけ出す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pub = (n) => readFileSync(new URL(`../public/${n}`, import.meta.url), 'utf8');

test('階の画面の骨組みに、赤い帯(#attn)が無い。通知音・通知の許可の操作は残る', () => {
  const js = pub('floor.js');
  const tpl = js.slice(js.indexOf('FLOOR_HTML'));
  assert.ok(!/id="attn"/.test(tpl), '赤い帯の要素が残っている');
  assert.ok(!/社長の回答待ち/.test(tpl.replace(/title="[^"]*"/g, '')), '赤い帯の文言が残っている');
  assert.ok(/id="attn-sound"/.test(js) && /id="attn-notify"/.test(js), '通知音・通知の操作は残す');
});

test('オフィスの中の確認(判断カード)とビル全体の「確認待ち」の移動ボタンは残る', () => {
  assert.ok(pub('office.js').includes("$('#dc-confirm')"), '階の中の判断カードがある');
  assert.ok(pub('building.js').includes('bb-wait-btn') && pub('building.js').includes('waitingFloors'), 'ビルの確認待ちから階へ移るボタン');
});

test('#attn の要素が無くても attention.js は動き、タブ題・通知・音は出る', () => {
  const els = { 'attn-sound': { addEventListener() {}, setAttribute() {}, classList: { toggle() {} }, querySelector: () => ({}) } };
  const link = { href: 'data:,' };
  const document = { documentElement: { classList: { toggle() {} } }, title: 'Mimamori', getElementById: (i) => els[i] ?? null, querySelector: () => link, addEventListener() {} };
  const shown = []; let beeps = 0;
  class N { constructor(t, o) { shown.push([t, o]); } static permission = 'granted'; static requestPermission = async () => 'granted'; }
  class AC { constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; } createOscillator() { beeps++; return { frequency: {}, connect() {}, start() {}, stop() {} }; } createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; } }
  const lst = {};
  const g = { addEventListener: (t, f) => { lst[t] = f; }, document, EventSource: class { addEventListener() {} close() {} }, AudioContext: AC, Notification: N, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false }), focus() {}, setTimeout, setInterval: () => 1, clearInterval() {}, encodeURIComponent, navigator: { userActivation: { hasBeenActive: true } } };
  g.window = g;
  g.scope = { on: (t, e, f) => t.addEventListener(e, f), onDispose() {}, globals: { window: g, document, setInterval: g.setInterval, setTimeout: g.setTimeout, requestAnimationFrame() {} } };
  vm.runInNewContext(`${pub('attention.js').replace(/^export function/gm, 'function')}\nmountAttention(scope);`, g);
  const push = (decisions) => lst['mimamori:snapshot']({ detail: { decisions } });
  const dec = (id) => ({ id, header: id, status: 'pending' });
  push([dec('d1')]);
  assert.equal(document.title, '(1)社長の回答待ち - Mimamori');
  push([dec('d1'), dec('d2')]);
  assert.equal(shown.length, 1, '新着で通知が出る');
  assert.ok(beeps > 0, '新着で音が鳴る');
  push([]);
  assert.equal(document.title, 'Mimamori');
});
