// 名札の重なり検査(checkTagOverhead・layoutTags)の「変化が無ければ再計測しない」門(public/tag-gate.js)の単体試験。ブラウザは使わない。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTagGate, tagSignature } from '../public/tag-gate.js';

// getBoundingClientRect の呼び出し回数を数える偽の要素
function mockEl(counter, o = {}) {
  return {
    offsetWidth: 80, offsetHeight: 20, offsetLeft: 0, offsetTop: 0, className: 'tag', textContent: 'x', style: {},
    getBoundingClientRect() { counter.n++; return { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 }; },
    ...o,
  };
}
function mockWorld(counter) {
  const tag = mockEl(counter);
  const bubble = mockEl(counter, { textContent: 'こんにちは' });
  const a = { tagWant: true, tagBlock: false, stand: 0.32, tagD: null, root: { position: { x: 1, y: 0, z: 2 }, rotation: { y: 0 } }, tagObj: { element: tag }, bubbleWrap: { style: { display: '' }, firstElementChild: bubble } };
  const walls = [mockEl(counter, { id: 'board' })];
  const stage = mockEl(counter, { offsetWidth: 1280, offsetHeight: 720 });
  const camera = { matrixWorld: { elements: new Array(16).fill(0).map((_, i) => i) } };
  const win = { innerWidth: 1280, innerHeight: 720, scrollX: 0, scrollY: 0 };
  return { a, tag, bubble, walls, stage, camera, win, avatars: new Map([['x', a]]) };
}
// office.js の checkTagOverhead と同じ形: 署名が同じなら再計測を飛ばす
function tick(w, gate, now) {
  if (!gate.changed(tagSignature(w), now)) return false;
  w.stage.getBoundingClientRect();
  for (const e of w.walls) e.getBoundingClientRect();
  w.bubble.getBoundingClientRect();
  return true;
}

test('変化の無い1秒間に10回呼んでも、再計測は最初の1回分から増えない', () => {
  const c = { n: 0 };
  const w = mockWorld(c);
  const gate = createTagGate();
  for (let i = 0; i < 10; i++) tick(w, gate, 1000 + i * 100);
  assert.equal(c.n, 3, `1回分(stage・欄・吹き出し)だけ。実際 ${c.n}`);
});

test('変化があれば従来どおり再計測される(取りこぼしなし)', () => {
  const c = { n: 0 };
  const w = mockWorld(c);
  const gate = createTagGate();
  assert.equal(tick(w, gate, 1000), true);
  assert.equal(tick(w, gate, 1300), false, '変化なしは飛ばす');
  const cases = [
    ['作業中の変化', () => { w.a.tagWant = false; }],
    ['立ち上がり量', () => { w.a.stand = 0.2; }],
    ['歩いて位置が動く', () => { w.a.root.position.x = 3; }],
    ['吹き出しの文', () => { w.bubble.textContent = '別の文'; }],
    ['吹き出しを隠す', () => { w.a.bubbleWrap.style.display = 'none'; }],
    ['欄の大きさ', () => { w.walls[0].offsetHeight = 300; }],
    ['窓の大きさ', () => { w.stage.offsetWidth = 900; }],
    ['カメラ', () => { w.camera.matrixWorld.elements[12] = 99; }],
    ['スクロール', () => { w.win.scrollY = 50; }],
    ['札の中身', () => { w.tag.textContent = '更新'; }],
  ];
  let now = 1600;
  for (const [name, mutate] of cases) {
    mutate();
    assert.equal(tick(w, gate, now), true, `${name}で再計測される`);
    now += 300;
    assert.equal(tick(w, gate, now), false, `${name}のあと落ち着けば飛ばす`);
    now += 300;
  }
});

test('変化が無くても、一定時間(安全網)ごとには再計測する', () => {
  const w = mockWorld({ n: 0 });
  const gate = createTagGate(2000);
  assert.equal(tick(w, gate, 0), true);
  assert.equal(tick(w, gate, 1900), false);
  assert.equal(tick(w, gate, 2100), true);
});
