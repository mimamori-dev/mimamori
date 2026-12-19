// NT-12・SH-11: 撮影モード(自分用でない表示)では、重い承認カードに承認・拒否などの操作ボタンを描かない。
// 画面の組み立てはブラウザ側のコードなので、ここでは build() の「自分用でない」の分岐が、ボタンを作らずに戻ることを固定する(実画面の確認は別に画像で行う)。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../public/approve.js', import.meta.url), 'utf8');

test('NT-12・SH-11: 自分用でない表示は、ボタンを作る前に return する(どの段でも)', () => {
  const i = src.indexOf('if (!ownView()) {');
  assert.ok(i > 0, '自分用でないときの分岐がある');
  const branch = src.slice(i, src.indexOf('} else if', i));
  assert.match(branch, /OWN_HINT/);
  assert.match(branch, /return;/);
  assert.ok(!/mk\(/.test(branch), '分岐の中でボタン(mk)を作らない');
  // 分岐は、段ごとのボタン(mk)を作る処理より前にある
  assert.ok(i < src.indexOf("mk('go'"), 'ボタンを作る前');
  assert.ok(i < src.indexOf("mk('deny"), 'ボタンを作る前');
});

test('NT-12: 成果物の欄は撮影モード(Cookie std)で件数だけにする', () => {
  const p = fs.readFileSync(new URL('../public/panels.js', import.meta.url), 'utf8');
  assert.match(p, /mimamori_view=std'\)\) \{/);
});
