import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createScope } from '../public/floor-scope.js';

const pub = (n) => fs.readFileSync(new URL(`../public/${n}`, import.meta.url), 'utf8');

test('scope: dispose でタイマー・window系イベント・後片付けを全部捨てる', () => {
  // 実時間で待つと、負荷で「dispose 前に走らせたい timeout」が先に走るなど順序が崩れるため、時計を偽物にして進める
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const s = createScope();
    const target = new EventTarget();
    let hits = 0; let ticks = 0; let late = 0; let closed = 0;
    s.on(target, 'x', () => { hits++; });
    const w = s.wrap(target); // 代理経由の addEventListener も追跡される
    w.addEventListener('x', () => { hits++; });
    s.setInterval(() => { ticks++; }, 5);
    s.setTimeout(() => { late++; }, 30);
    s.onDispose(() => { closed++; });
    target.dispatchEvent(new Event('x'));
    assert.equal(hits, 2);
    mock.timers.tick(20);
    assert.ok(ticks > 0);
    assert.equal(late, 0, '30ms の timeout はまだ走らない');
    s.dispose();
    const t0 = ticks;
    target.dispatchEvent(new Event('x'));
    mock.timers.tick(200);
    assert.equal(hits, 2, 'dispose 後はイベントを受けない');
    assert.equal(ticks, t0, 'dispose 後は interval が止まる');
    assert.equal(late, 0, 'dispose 前に走らなかった timeout は走らない');
    assert.equal(closed, 1);
    assert.equal(s.setInterval(() => {}, 5), 0, 'dispose 後の登録は無視する');
    s.dispose(); // 2回呼んでも壊れない
    assert.equal(closed, 1);
  } finally { mock.timers.reset(); }
});

test('office.js は import しただけでは接続せず、startOffice の中で floor のストリームだけを張る', () => {
  const js = pub('office.js');
  assert.ok(js.includes('export function startOffice('));
  assert.ok(js.includes('/events?floor='), 'フロアのストリームを張る');
  assert.ok(!js.includes("new EventSource('/events')"), '全体のストリームを直接張らない');
  assert.ok(!js.includes("fetch('/projects'"), 'フォルダ名からの題づけをしない');
  assert.ok(js.includes('document.hidden'), 'タブが裏のときは描かない');
  assert.ok(js.includes('forceContextLoss') && js.includes('renderer.dispose()') && js.includes('S.dispose()'));
  // import 直後(関数の外)に動く接続・タイマーが無い: 最初の export より前は import とコメントだけ
  const head = js.slice(0, js.indexOf('export function startOffice('));
  assert.ok(head.split('\n').every((l) => !l.trim() || l.startsWith('import ') || l.startsWith('//')));
});

test('panels・approve・speech は自前で /events を張らず、フロアの1本のストリームを使う', () => {
  for (const n of ['panels.js', 'approve.js', 'speech.js', 'attention.js', 'mobile.js']) {
    const js = pub(n);
    assert.ok(!/new EventSource\(/.test(js), `${n} が EventSource を作っている`);
    assert.ok(!/\/events/.test(js.replace(/\/\/.*$/gm, '')), `${n} が /events を参照している`);
  }
  for (const n of ['panels.js', 'approve.js', 'speech.js']) assert.ok(pub(n).includes("'mimamori:snapshot'"), n);
});

test('mobile.js: 入力欄の ResizeObserver はフロアを出るとき disconnect し、--ib-lift を外す', () => {
  const js = pub('mobile.js');
  assert.ok(/ro\.disconnect\(\)/.test(js) && js.includes("removeProperty('--ib-lift')"));
  assert.ok(/scope\.onDispose\(/.test(js));
});

test('floor.js: mountFloor / unmountFloor・戻るボタン・Esc・フロア用の接続', () => {
  const js = pub('floor.js');
  assert.ok(/export function mountFloor\(/.test(js) && /export function unmountFloor\(/.test(js));
  assert.ok(js.includes('back-building') && js.includes("'Escape'"));
  assert.ok(js.includes('startOffice(container, { key'));
  // 日報カードのボタン(ビル側の担当)・フォルダ名を出す仕組みを持ち込まない
  assert.ok(!js.includes('rc-open') && !js.includes('folderName'));
});
