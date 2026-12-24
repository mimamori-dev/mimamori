// NT-12・SH-11: 撮影モード(自分用でない表示)では、重い承認カードに承認・拒否などの操作ボタンを描かない。
// 画面の組み立てはブラウザ側のコードなので、ここでは build() の「自分用でない」の分岐が、ボタンを作らずに戻ることを固定する(実画面の確認は別に画像で行う)。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../public/approve.js', import.meta.url), 'utf8');

test('NT-12・SH-11: 自分用でない表示は、ボタンを作る前に return する(どの段でも)', () => {
  const i = src.indexOf('if (!ownView()');
  assert.ok(i > 0, '自分用でないときの分岐がある');
  const branch = src.slice(i, src.indexOf('} else if', i));
  assert.match(branch, /OWN_HINT/);
  assert.match(branch, /return;/);
  assert.ok(!/mk\(/.test(branch), '分岐の中でボタン(mk)を作らない');
  // 分岐は、段ごとのボタン(mk)を作る処理より前にある
  assert.ok(i < src.indexOf("mk('go'"), 'ボタンを作る前');
  assert.ok(i < src.indexOf("mk('deny"), 'ボタンを作る前');
});

// CR2-9: 許可を与えるボタンだけ隠す。取り消す・許可を取り消すは、標準/撮影表示でも残す(押し間違いで困るのは許可のほう)
test('CR2-9: 自分用でない表示でも、grace(取り消す)と approved(許可を取り消す)の段は取り消しボタンを作る', () => {
  const i = src.indexOf('if (!ownView()');
  const cond = src.slice(i, src.indexOf('{', i));
  assert.match(cond, /grace/, 'grace は隠す分岐から外す');
  assert.match(cond, /approved/, 'approved は隠す分岐から外す');
  assert.ok(/step === 'grace'[\s\S]*?mk\('deny big', '取り消す'/.test(src));
  assert.ok(/step === 'approved'[\s\S]*?mk\('deny', '許可を取り消す'/.test(src));
});

test('NT-12: 成果物の欄は撮影モード(Cookie std)で件数だけにする', () => {
  const p = fs.readFileSync(new URL('../public/panels.js', import.meta.url), 'utf8');
  assert.match(p, /mimamori_view=std'\)\) \{/);
});

// CR2-9: 標準・撮影表示の card・confirm の段は、承認する側のボタンは無く「取り消す」だけを1つ出す(grace の「取り消す」と同じ approve-cancel)
test('CR2-9: 自分用でない表示の card・confirm の段に「取り消す」だけがある', () => {
  const i = src.indexOf('if (!ownView()');
  const branch = src.slice(i, src.indexOf('} else if', i));
  assert.match(branch, /step === 'card' \|\| step === 'confirm'/, 'card・confirm の段だけ');
  assert.match(branch, /cancelBtn\(\)/, '取り消すボタンを出す');
  assert.ok(!/approve-step|approve-confirm|mk\(/.test(branch), '承認する側の操作は分岐に無い');
  const f = src.slice(src.indexOf('function cancelBtn'));
  const def = f.slice(0, f.indexOf('\n'));
  assert.match(def, /'取り消す'/);
  assert.match(def, /approve-cancel/);
  assert.ok(!/拒否|承認へ進む|実行を許可/.test(def), '承認系の文言が無い');
});
