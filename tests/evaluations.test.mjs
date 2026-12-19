import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEvaluations, latestByTarget, bossReport, historyOf, toPublicView, BOSS_ITEMS } from '../lib/evaluations.mjs';

const mk = (over) => ({ time: '2026-12-10T10:00:00Z', kind: 'staff', target: 'impl-1', scores: { 正確さ: 8, 速さ: 7 }, total: 7.5, good: 'g', improve: 'i', by: 'boss', task: 't', ...over });
const boss = (time, v, over = {}) => mk({ time, kind: 'boss', target: 'boss', scores: Object.fromEntries(BOSS_ITEMS.map((k, i) => [k, v + i * 0])), total: v, ...over });
function root(lines) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-'));
  if (lines) { fs.mkdirSync(path.join(d, '.mimamori')); fs.writeFileSync(path.join(d, '.mimamori', 'evaluations.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')); }
  return d;
}

test('読み込み: 時刻の古い順で返る', () => {
  const r = readEvaluations(root([mk({ time: '2026-12-11T00:00:00Z' }), mk()]));
  assert.equal(r.length, 2);
  assert.equal(r[0].time, '2026-12-10T10:00:00Z');
});

test('ファイルが無ければ空(エラーにしない)', () => {
  assert.deepEqual(readEvaluations(root(null)), []);
  assert.deepEqual(readEvaluations('Z:\\no\\such\\dir'), []);
});

test('壊れた行を飛ばす', () => {
  const r = readEvaluations(root([
    '{not json', mk({ target: 'ok' }), mk({ time: 'x' }), mk({ kind: 'other' }), mk({ target: '' }),
    mk({ scores: { a: 'x' } }), mk({ scores: { a: 11 } }), mk({ scores: {} }), mk({ total: -1 }), '[]', 'null', '',
  ]));
  assert.deepEqual(r.map((e) => e.target), ['ok']);
});

test('行数の上限は最新を残す', () => {
  const lines = Array.from({ length: 5 }, (_, i) => mk({ target: `t${i}`, time: `2026-12-1${i}T00:00:00Z` }));
  const r = readEvaluations(root(lines), { maxLines: 2 });
  assert.deepEqual(r.map((e) => e.target), ['t3', 't4']);
});

test('サイズの上限は末尾だけ読み、途中の行は捨てる', () => {
  const lines = Array.from({ length: 50 }, (_, i) => mk({ target: `t${i}`, time: `2026-12-10T00:00:${String(i).padStart(2, '0')}Z` }));
  const r = readEvaluations(root(lines), { maxBytes: 600 });
  assert.ok(r.length > 0 && r.length < 50);
  assert.equal(r.at(-1).target, 't49');
});

test('最新と前回(差分つき)', () => {
  const es = readEvaluations(root([
    mk({ time: '2026-12-09T00:00:00Z', scores: { 正確さ: 6, 速さ: 7 }, total: 6.5 }),
    mk({ time: '2026-12-10T00:00:00Z', scores: { 正確さ: 8, 速さ: 7 }, total: 7.5 }),
    mk({ target: 'impl-2', total: 5, scores: { 正確さ: 5 } }),
  ]));
  const s = latestByTarget(es);
  const a = s.find((x) => x.target === 'impl-1');
  assert.equal(a.latest.total, 7.5);
  assert.equal(a.previous.total, 6.5);
  assert.equal(a.diff.total, 1);
  assert.deepEqual(a.diff.scores, { 正確さ: 2, 速さ: 0 });
  assert.equal(a.low, false);
  const b = s.find((x) => x.target === 'impl-2');
  assert.equal(b.previous, null);
  assert.equal(b.diff.total, null);
  assert.equal(b.low, true);
});

test('部長の通信簿: 差と6点未満の印と履歴', () => {
  const es = readEvaluations(root([
    mk({ time: '2026-12-09T00:00:00Z', kind: 'boss', target: 'boss', scores: { 目的への貢献: 8, 判断の質: 7, 報告の正確さ: 5, 利用枠の使い方: 9 }, total: 7.25 }),
    mk({ time: '2026-12-10T00:00:00Z', kind: 'boss', target: 'boss', scores: { 目的への貢献: 9, 判断の質: 5, 報告の正確さ: 6, 利用枠の使い方: 9 }, total: 7.25 }),
    mk(),
  ]));
  const r = bossReport(es);
  assert.deepEqual(r.items.map((i) => i.name), BOSS_ITEMS);
  const by = Object.fromEntries(r.items.map((i) => [i.name, i]));
  assert.equal(by['目的への貢献'].diff, 1);
  assert.equal(by['判断の質'].low, true);
  assert.equal(by['判断の質'].diff, -2);
  assert.equal(by['報告の正確さ'].low, false);
  assert.equal(r.history.length, 2);
  assert.equal(bossReport([]).latest, null);
});

test('履歴: 作業・点数・良かった点・直す点と total の列', () => {
  const es = readEvaluations(root([
    mk({ time: '2026-12-09T00:00:00Z', total: 6, task: 'A' }),
    mk({ time: '2026-12-10T00:00:00Z', total: 8, task: 'B' }),
    mk({ target: 'other', total: 1 }),
  ]));
  const h = historyOf(es, 'impl-1');
  assert.deepEqual(h.totals, [6, 8]);
  assert.deepEqual(h.rows.map((r) => r.task), ['A', 'B']);
  assert.equal(h.rows[0].good, 'g');
  assert.equal(h.rows[0].improve, 'i');
});

test('公開用: 文章・名前・パスが出ない。名前はフックで結ぶ', () => {
  const NAME = 'C:\\Users\\user\\secret\\proj';
  const es = readEvaluations(root([
    mk({ good: `良い ${NAME}`, improve: 'staff-a さんの件', task: `作業 ${NAME}`, by: 'staff-a-boss', target: 'staff-a-impl', scores: { [NAME]: 8, 速さ: 4 }, total: 6 }),
  ]));
  const pub = toPublicView(latestByTarget(es));
  const json = JSON.stringify(pub);
  for (const bad of ['staff-a', 'secret', 'Users', '良い', '作業', '件']) assert.ok(!json.includes(bad), bad);
  assert.equal(pub[0].index, 0);
  assert.equal(pub[0].total, 6);
  assert.equal(pub[0].low, true); // 速さ 4 点が 6 点未満
  assert.equal(pub[0].scores['速さ'], 4);
  assert.equal(pub[0].ref, undefined);
  const hooked = toPublicView(latestByTarget(es), { labelOf: (t, i) => `担当${i + 1}` });
  assert.equal(hooked[0].ref, '担当1');
  assert.ok(!JSON.stringify(hooked).includes('staff-a'));
});

test('BUG-01: 先頭に BOM があっても、CRLF・末尾改行なしでも、全行を読む', () => {
  const r = readEvaluations(root(['﻿' + JSON.stringify(mk({ time: '2026-12-10T00:00:00Z', total: 6 })) + '\r', JSON.stringify(mk({ time: '2026-12-11T00:00:00Z', total: 7.5 }))]));
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((x) => x.total), [6, 7.5]);
});

import { scoreFromAdjust, BASE_SCORE } from '../lib/evaluations.mjs';
import { publicEvaluations } from '../lib/public-view.mjs';
import { adjustModel, bossCard } from '../public/exchange-view.js';

test('加点・減点: 総合点が無ければ 7+加点-減点 で計算する', () => {
  assert.equal(BASE_SCORE, 7);
  const [e] = readEvaluations(root([mk({ total: undefined, bonus: [{ pts: 1, why: 'a' }, { pts: 0.5, why: 'b' }], penalty: [{ pts: -2, why: 'c' }] })]));
  assert.equal(e.total, 6.5);
  assert.deepEqual(e.bonus.map((x) => x.pts), [1, 0.5]);
  assert.equal(e.penalty[0].pts, -2);
});
test('加点・減点: 0〜10 にクランプ', () => {
  assert.equal(scoreFromAdjust([{ pts: 9 }], []), 10);
  assert.equal(scoreFromAdjust([], [{ pts: -9 }, { pts: -3 }]), 0);
  assert.equal(scoreFromAdjust([], [{ pts: 2 }]), 5); // 減点は符号がどちらでも減る
});
test('加点・減点: total があればそれを優先。既存の形式(加点なし)も読める', () => {
  const r = readEvaluations(root([mk({ total: 8, bonus: [{ pts: 1, why: 'x' }] }), mk({ time: '2026-12-11T00:00:00Z' })]));
  assert.equal(r[0].total, 8); assert.equal(r[1].total, 7.5); assert.deepEqual(r[1].bonus, []);
  assert.deepEqual(readEvaluations(root([mk({ total: undefined })])), []); // 加点も total も無ければ従来どおり捨てる
});
test('加点・減点: 壊れた項目は捨てる。BOM付きでも読める', () => {
  const r = readEvaluations(root(['﻿' + JSON.stringify(mk({ bonus: [{ pts: 'x' }, null, { pts: 1, why: 5 }], penalty: 'z' }))]));
  assert.equal(r.length, 1); assert.deepEqual(r[0].bonus, [{ pts: 1, why: '' }]); assert.deepEqual(r[0].penalty, []);
});
test('加点・減点: 公開側は件数と点だけで理由の文を出さない', () => {
  const [e] = readEvaluations(root([mk({ bonus: [{ pts: 1, why: '秘密の理由ABC' }], penalty: [{ pts: -2, why: '別の理由XYZ' }] })]));
  const [b] = readEvaluations(root([boss('2026-12-10T10:00:00Z', 7, { bonus: [{ pts: 1, why: '部長理由QQQ' }] })]));
  const pub = publicEvaluations({ staff: [{ seat: 's', latest: e, diff: { total: null, scores: {} } }], bossReport: { latest: b, total: 7, items: [], history: [] } });
  const txt = JSON.stringify(pub);
  assert.ok(!/ABC|XYZ|QQQ|why/.test(txt));
  assert.deepEqual(pub.staff[0].bonus, { count: 1, pts: 1 }); assert.deepEqual(pub.staff[0].penalty, { count: 1, pts: -2 });
  assert.deepEqual(pub.boss.bonus, { count: 1, pts: 1 });
  assert.equal(adjustModel(pub.staff[0].penalty).items.length, 0);
  assert.equal(bossCard({ boss: pub.boss }).bonus.count, 1);
});
