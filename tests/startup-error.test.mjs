import test from 'node:test';
import assert from 'node:assert/strict';
import { explainStartupError } from '../lib/startup-error.mjs';

const root = 'C:/Users/example/work/mimamori';
const sample = `file:///C:/Users/example/work/mimamori/lib/floor.mjs:20
const createFloor = 1;
      ^

SyntaxError: Identifier 'createFloor' has already been declared
    at compileSourceTextModule (node:internal/modules/esm/utils:355:16)

Node.js v26.0.0`;

test('起動失敗: どのファイルの何行目で何が悪いかを出し、ユーザー名入りのパスは出さない', () => {
  const out = explainStartupError(sample, root);
  assert.match(out, /lib\/floor\.mjs の 20 行目/);
  assert.match(out, /SyntaxError: Identifier 'createFloor' has already been declared/);
  assert.ok(!/Users|example|file:/.test(out));
});

test('作業フォルダの外のファイルは、フォルダを出さずファイル名だけ', () => {
  const out = explainStartupError("C:/Users/example/other/x.mjs:3\nError: bad", root);
  assert.ok(out.startsWith('x.mjs の 3 行目'));
  assert.ok(!/Users|other/.test(out));
});

test('形が読めないときは、最後の1行だけ(伏せ字を通す)', () => {
  const out = explainStartupError('listen failed at C:/Users/example/a/b\nNode.js v26', root);
  assert.ok(!/example/.test(out));
  assert.ok(out.length > 0);
});

test('空の出力は空文字', () => assert.equal(explainStartupError('', root), ''));
