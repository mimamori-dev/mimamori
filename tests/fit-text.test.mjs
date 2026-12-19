import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { overflowOf, fits, findOverflows } from '../public/fit-check.js';
import { breakEta, boardShort, progressModel } from '../public/progress-view.js';

// 札・上の欄の文字が枠に収まる: 測りの純関数(画面では DOM の矩形をこの関数に渡して確かめた)と、2行に分ける表示の形
test('overflowOf / fits: 枠からはみ出した量を方向別に返す。丸めの許容内は収まっているとみなす', () => {
  const box = { x: 100, y: 100, w: 100, h: 40 };
  assert.ok(fits({ x: 100, y: 100, w: 100, h: 40 }, box));
  assert.ok(fits({ x: 105, y: 102, w: 90, h: 12 }, box));
  assert.deepEqual(overflowOf({ x: 95, y: 100, w: 120, h: 50 }, box), { left: 5, top: 0, right: 15, bottom: 10 });
  assert.ok(fits({ x: 100, y: 100, w: 100.4, h: 40 }, box)); // 0.5px 以内
  assert.deepEqual(findOverflows([{ id: 'a', text: { x: 0, y: 0, w: 50, h: 10 }, box: { x: 0, y: 0, w: 100, h: 20 } }, { id: 'b', text: { x: 0, y: 0, w: 194, h: 12 }, box: { x: 0, y: 0, w: 104, h: 20 } }]).map((o) => o.id), ['b']);
});
test('breakEta: 「作業中・経過12分・あと約8分(予想)」は予想の前で改行。% の文・予想なしの文は変えない', () => {
  assert.equal(breakEta('作業中・経過12分・あと約8分(予想)'), '作業中・経過12分\nあと約8分(予想)');
  assert.equal(breakEta('作業中・経過3分・もうすぐ(予想)'), '作業中・経過3分\nもうすぐ(予想)');
  assert.equal(breakEta('40%・約15分'), '40%・約15分');
  assert.equal(breakEta('作業中・経過12分'), '作業中・経過12分');
  assert.equal(breakEta(null), '');
  assert.equal(boardShort('作業中・経過12分'), '経過12分');
  assert.equal(boardShort('78%・約1分'), '78%・約1分');
  const pm = progressModel(null, { working: true, state: 'none', workedMin: 12, estimate: { min: 8 } });
  assert.equal(breakEta(pm.tagLine), '60%\nあと約8分(予想)'); // 目安の %(12÷(12+8))
});
test('CSS: 作業中の札・上の欄の文字は折り返し(縮めない)、名前は … で収める', () => {
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.tag \.pg-pct \{[^}]*white-space: pre-line[^}]*overflow-wrap: anywhere/);
  assert.match(css, /\.card\.nm \.card-pct \{[^}]*white-space: pre-line/);
  assert.match(css, /\.tag\.is-working \{ max-width: 140px; \}/);
});
