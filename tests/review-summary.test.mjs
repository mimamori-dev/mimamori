import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEvaluations, reviewSummary, reviewTargets, matchDeliverable, reviewerLabel, latestByTarget } from '../lib/evaluations.mjs';
import { startTestServer, openSse, OWN } from './helpers.mjs';
import { publicSnapshot, createViewPolicy } from '../lib/public-view.mjs';

const T = 'YouTube動画';
const rv = (by, round, total, over = {}) => ({ time: `2026-12-1${round}T00:00:00Z`, kind: 'review', target: T, total, good: 'g', improve: 'i', reason: 'r', by, round, task: '動画', ...over });
function root(lines) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  if (lines) { fs.mkdirSync(path.join(d, '.mimamori')); fs.writeFileSync(path.join(d, '.mimamori', 'evaluations.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')); }
  return d;
}
const FIVE = ['video-scriptwriter', 'video-youtuber', 'video-viewer-a', 'video-viewer-b', 'video-viewer-c'];

test('周ごとの平均・1人ずつ・差・最新の周', () => {
  const es = readEvaluations(root([...FIVE.map((b, i) => rv(b, 1, 6 + i % 2)), ...FIVE.map((b, i) => rv(b, 2, 8))]));
  const r = reviewSummary(es, T);
  assert.equal(r.latestRound, 2);
  assert.equal(r.byReviewer.length, 5);
  assert.deepEqual(r.byReviewer.map((x) => x.by), FIVE); // 決まった並び
  assert.equal(r.average, 8);
  assert.equal(r.averageDiff, 1.6); // 周1の平均 6.4 -> 8
  assert.deepEqual(r.rounds.map((o) => [o.round, o.average]), [[1, 6.4], [2, 8]]);
  assert.equal(r.byReviewer[0].diff, 2);
  assert.equal(r.byReviewer[1].diff, 1);
  assert.equal(r.rounds[0].byReviewer.length, 5);
});

test('total だけ(scores なし)でも読める。1周だけなら差は null', () => {
  const es = readEvaluations(root([rv('video-youtuber', 1, 7)]));
  assert.equal(es.length, 1);
  const r = reviewSummary(es, T);
  assert.equal(r.averageDiff, null);
  assert.equal(r.byReviewer[0].diff, null);
});

test('ファイル無し・壊れた行・対象違いは空かスキップ。staff の関数は review を混ぜても壊れない', () => {
  assert.equal(reviewSummary(readEvaluations(root(null)), T), null);
  const es = readEvaluations(root(['{bad', rv('video-youtuber', 1, 11), rv('video-youtuber', 1, 7), rv('video-youtuber', 1, 5, { target: '別' }), { time: 'x', kind: 'review', target: T, total: 3 }, { time: '2026-12-10T00:00:00Z', kind: 'staff', target: 'impl', scores: { 正確さ: 8 }, total: 8 }]));
  assert.equal(reviewSummary(es, T).byReviewer[0].total, 7);
  assert.deepEqual(reviewTargets(es).sort(), ['YouTube動画', '別'].sort());
  assert.equal(latestByTarget(es).filter((s) => s.kind === 'staff').length, 1);
});

test('公開用: 文・対象名・担当名の実名が JSON 全体に出ない。担当は固定ラベル', () => {
  const U = 'taro_secret';
  const leak = `C:\\Users\\${U}\\x.mp4 ${U}`;
  const es = readEvaluations(root(FIVE.map((b) => rv(b, 1, 7, { good: leak, improve: leak, reason: leak, task: leak, target: `${T}${U}`, by: b }))));
  const r = reviewSummary(es, `${T}${U}`);
  const rev = (x) => ({ by: x.by, role: reviewerLabel(x.by) });
  const own = { staff: [], bossReport: { latest: null }, reviews: [{ target: r.target, deliverableId: 'd1', latestRound: r.latestRound, average: r.average, averageDiff: r.averageDiff,
    byReviewer: r.byReviewer.map((x) => ({ ...rev(x), total: x.total, diff: x.diff, round: x.round, time: x.time, scores: x.scores, good: x.good, improve: x.improve, reason: x.reason, task: x.task })),
    rounds: r.rounds.map((o) => ({ round: o.round, average: o.average, byReviewer: o.byReviewer.map((x) => ({ ...rev(x), total: x.total })) })) }] };
  const out = publicSnapshot({ evaluations: own }, createViewPolicy()).evaluations;
  const json = JSON.stringify(out);
  assert.ok(!json.includes(U));
  for (const k of ['good', 'improve', 'reason', 'task', 'target', '"by"']) assert.ok(!json.includes(k), k);
  assert.deepEqual(out.reviews[0].reviewers.map((x) => x.role), ['脚本家・構成作家', 'YouTuber', '視聴者A', '視聴者B', '視聴者C']);
  assert.equal(out.reviews[0].deliverableId, 'd1');
  assert.equal(out.reviews[0].average, 7);
  assert.equal(typeof out.reviews[0].reviewers[0].t, 'number');
  // 知らない担当名はラベル「採点者」。入力に role を偽装しても決まったラベルだけ
  const odd = publicSnapshot({ evaluations: { staff: [], reviews: [{ latestRound: 1, byReviewer: [{ role: `${U}の人`, total: 5 }], rounds: [] }] } }).evaluations;
  assert.equal(odd.reviews[0].reviewers[0].role, '採点者');
  assert.ok(!JSON.stringify(odd).includes(U));
});

test('成果物との結び付け: 一致・部分一致・無し・最新を選ぶ', () => {
  const ds = [{ id: 'a', fileName: '台本.md', createdAt: 1 }, { id: 'b', fileName: 'youtube動画.mp4', createdAt: 2 }, { id: 'c', fileName: 'x.mp4', note: 'YouTube動画', createdAt: 5 }];
  assert.equal(matchDeliverable(ds, 'YouTube動画'), 'c'); // 完全一致が2件なら新しい方
  assert.equal(matchDeliverable([ds[0], ds[1]], 'YouTube動画'), 'b');
  assert.equal(matchDeliverable([{ id: 'z', fileName: 'YouTube動画_v3.mp4' }], 'YouTube動画'), 'z'); // 部分一致
  assert.equal(matchDeliverable(ds, '全然ちがう名前'), null);
  assert.equal(matchDeliverable([], 'YouTube動画'), null);
  assert.equal(matchDeliverable(ds, 'a'), null); // 短すぎる名前は部分一致しない
});

test('サーバー経由: 自分用は全文、標準は点数だけ。成果物が無ければ deliverableId は null', async () => {
  const rt = root(FIVE.map((b, i) => rv(b, 1, 6 + i, { reason: '理由の文' })));
  const s = await startTestServer({ port: 0, allowedRoot: rt, treeRoot: rt, evalCheckMs: 0 });
  const snapOf = async (headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
  try {
    const own = (await snapOf(OWN)).evaluations.reviews[0];
    assert.equal(own.byReviewer[0].reason, '理由の文');
    assert.equal(own.byReviewer[0].role, '脚本家・構成作家');
    assert.equal(own.deliverableId, null);
    const std = (await snapOf()).evaluations;
    assert.ok(!JSON.stringify(std).includes('理由の文'));
    assert.equal(std.reviews[0].average, 8);
    assert.equal(std.reviews[0].reviewers.length, 5);
  } finally { await s.close(); fs.rmSync(rt, { recursive: true, force: true }); }
});

test('採点の対象は新しい順。同時刻なら周の大きい順(まとめて登録した v48→v49 が逆さにならない)', () => {
  const at = '2026-12-13T17:00:43.000Z';
  const e = (target, round) => ({ time: at, t: Date.parse(at), kind: 'review', target, by: 'video-youtuber', total: 9, round, scores: {} });
  assert.deepEqual(reviewTargets([e('v48 1回目', 48), e('v48 2回目', 48), e('v49', 49), e('v50', 50)]), ['v50', 'v49', 'v48 2回目', 'v48 1回目']);
});
