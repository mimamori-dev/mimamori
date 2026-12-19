import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { salaryPoints, salaryLine, salaryLines, BASE_PAY, SALARY_NOTE } from '../public/salary.js';

// SL-: 評価の平均点から出す「架空の給与」。実在の金額に見せない
test('SL-01: 式は 基本給30万ポイント × 平均点/10(整数に丸める)', () => {
  assert.equal(BASE_PAY, 300000);
  assert.equal(salaryPoints(10), 300000);
  assert.equal(salaryPoints(7.5), 225000);
  assert.equal(salaryPoints(0), 0);
  assert.equal(salaryPoints(8.333), 249990);
});
test('SL-02: 範囲外・数でない値は出さない', () => {
  for (const v of [-1, 10.1, NaN, Infinity, '8', null, undefined]) assert.equal(salaryPoints(v), null, String(v));
  assert.equal(salaryLine(NaN), null);
});
test('SL-03: 表示は「架空 ○○ポイント」で、円・通貨記号を使わず、「架空・実際の支払いではありません」を必ず添える', () => {
  const l = salaryLine(8.5);
  assert.equal(l, '今月の給与(架空) 架空 255,000ポイント(架空・実際の支払いではありません)');
  assert.ok(l.includes(SALARY_NOTE));
  assert.ok(!/[円¥$￥]/.test(l));
});
test('SL-04: 通信簿の欄と席の詳細(撮影・標準も同じ関数)で使っている', () => {
  const src = fs.readFileSync(new URL('../public/exchange.js', import.meta.url), 'utf8');
  assert.equal((src.match(/payEl\('/g) ?? []).length, 3);
  assert.deepEqual(salaryLines(9), ['今月の給与(架空) 架空 270,000ポイント', `(${SALARY_NOTE})`], '金額と但し書きの2行に分ける');
});
