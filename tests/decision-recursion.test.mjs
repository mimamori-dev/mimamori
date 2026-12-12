import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// office.js はブラウザ専用(DOM と3D を直に使う)ので、呼び出しの形を読んで確かめる。
// NT-06: 連続回答で RangeError(renderDecision と tickDecision が呼び合っていた)
const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'office.js'), 'utf8');
const body = (name) => {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  const m = /\n\}/.exec(src.slice(i));
  return src.slice(i, i + m.index);
};

test('NT-06: renderDecision の中から tickDecision を呼ばない(呼び合いで止まらなくなる)', () => {
  assert.ok(!/\btickDecision\(/.test(body('renderDecision').replace(/\/\/.*$/gm, '')));
  assert.match(body('renderDecision'), /updateCancelLabel\(\)/);
});

test('NT-06: 取り消しの文字の更新(updateCancelLabel)は再描画を呼ばない', () => {
  assert.ok(!/renderDecision\(/.test(body('updateCancelLabel')));
});

test('CM-08: 「このフォルダにする」の後で、定義の無い関数を呼ばない(呼ぶと ReferenceError で「サーバーに繋がっていません」と出る)', () => {
  assert.ok(!/\bsetOfficeTitle\b/.test(src));
  const at = src.indexOf("$('#ex-pk-ok').addEventListener('click'");
  assert.ok(at > 0);
  const block = src.slice(at, at + 1500);
  for (const [, name] of block.matchAll(/(?<![.\w$])([a-zA-Z_]\w*)\(/g)) {
    if (['if', 'catch', 'fetch', 'JSON', 'Boolean', 'async', 'function', 'String', 'Number', 'encodeURIComponent'].includes(name)) continue;
    assert.ok(new RegExp(`(function\\s+${name}\\b|(const|let|var)\\s+${name}\\b|import[^;]*\\b${name}\\b)`).test(src), `${name} が定義されていない`);
  }
});
