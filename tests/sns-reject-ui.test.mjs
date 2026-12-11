import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isOutsideClick, escAction, rejectedLabel } from '../public/sns-ui.js';

// 0.3.5 段3a: SNS の欄の却下ボタン・欄の外のクリックで閉じる・差し戻し入力中の Esc
const src = (n) => fs.readFileSync(new URL(`../public/${n}`, import.meta.url), 'utf8');
const node = (children = []) => ({ contains: (t) => children.includes(t) });

test('欄の外のクリック: 欄の中・開くボタンの中は閉じず、外だけ閉じる', () => {
  const inner = {}; const btnInner = {}; const outside = {};
  const sn = node([inner]); const btn = node([btnInner]);
  assert.equal(isOutsideClick(inner, [sn, btn]), false);
  assert.equal(isOutsideClick(btnInner, [sn, btn]), false);
  assert.equal(isOutsideClick(outside, [sn, btn]), true);
  assert.equal(isOutsideClick(null, [sn, btn]), false);
  assert.equal(isOutsideClick(outside, [null, {}]), true, 'contains の無いものは中とみなさない');
});

test('Esc: 差し戻しの入力欄の中なら入力欄だけ。それ以外で欄が開いていれば欄ごと閉じる', () => {
  assert.equal(escAction({ drawerOpen: true, inRejectForm: true }), 'form');
  assert.equal(escAction({ drawerOpen: true, inRejectForm: false }), 'drawer');
  assert.equal(escAction({ drawerOpen: false, inRejectForm: false }), 'none');
  assert.equal(escAction({ drawerOpen: false, inRejectForm: true }), 'form');
});

test('却下済みの表示: SNS でコメント無しは「却下済み」。コメントありは差し戻し。成果物は従来どおり', () => {
  assert.equal(rejectedLabel({ sns: true, rejectedHasComment: false }), '却下済み');
  assert.equal(rejectedLabel({ sns: true, rejectedHasComment: true }), '差し戻し済み(コメントあり)');
  assert.equal(rejectedLabel({ sns: false, rejectedHasComment: false }), '差し戻し済み');
});

test('画面の配線: 却下ボタンは SNS の確認待ちだけ。コメント無しで /deliverable-reject へ。外クリックと Esc を処理する', () => {
  const p = src('panels.js');
  assert.match(p, /if \(d\.sns\) \{[\s\S]{0,400}'却下'/);
  assert.match(p, /post\('\/deliverable-reject', \{ id: d\.id \}, d\.id\)/);
  assert.match(p, /pointerdown[\s\S]{0,120}isOutsideClick\(e\.target, \[sn, snBtn\]\)/);
  assert.match(p, /escAction\(/);
  assert.match(p, /rjCloseByEsc/);
  assert.match(src('panels.css'), /\.pn-btn\.reject/);
});
