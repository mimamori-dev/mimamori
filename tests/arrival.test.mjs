import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArrivalTracker, counterText, closingText, ARRIVAL_TEXT } from '../public/arrival.js';

const W = (id, extra = {}) => ({ id, state: 'working', ...extra });
const I = (id, extra = {}) => ({ id, state: 'idle', ...extra });
const D = (id, extra = {}) => ({ id, state: 'done', ...extra });

test('待機→作業に変わった席だけが started。working は今働いている人数(完了・待機は数えない)', () => {
  const t = createArrivalTracker({ rosterSize: 4 });
  let r = t.onSnapshot([I('a'), I('b'), I('c'), I('d')], 0);
  assert.deepEqual([r.started, r.working, r.total], [[], 0, 4]);
  r = t.onSnapshot([W('a'), I('b'), I('c'), I('d')], 1000);
  assert.deepEqual([r.started, r.working], [['a'], 1]);
  r = t.onSnapshot([W('a'), W('b'), { id: 'c', state: 'waiting' }, I('d')], 2000);
  assert.deepEqual([r.started, r.working], [['b', 'c'], 3]);
  r = t.onSnapshot([D('a'), W('b'), I('c'), I('d')], 3000);
  assert.deepEqual([r.started, r.working, r.workedTotal], [[], 1, 3]);
  assert.equal(t.isWorking('a'), false);
  r = t.onSnapshot([W('a'), W('b'), I('c'), I('d')], 4000);
  assert.deepEqual(r.started, ['a'], '一度手が止まった席が、また振られたら作業開始');
  assert.equal(r.workedTotal, 3, 'のべ人数は同じ席を二度数えない');
});

test('出社ラッシュ: サーバーが「その日の最初の動き」と言っている間に、最初に誰かが働き始めた1回だけ', () => {
  const t = createArrivalTracker({ rosterSize: 4 });
  assert.equal(t.onSnapshot([W('a')], 0).rush, false, 'その日の最初の動きでなければ鳴らない');
  const u = createArrivalTracker({ rosterSize: 4 });
  assert.equal(u.onSnapshot([I('a')], 0, { rushDay: true }).rush, false, '誰も働き始めていない');
  assert.equal(u.onSnapshot([W('a')], 100, { rushDay: true }).rush, true);
  assert.equal(u.onSnapshot([W('a'), W('b')], 200, { rushDay: true }).rush, false, '同じ窓の2人目では鳴らし直さない');
  assert.equal(u.onSnapshot([I('a'), I('b')], 300, { rushDay: true }).rush, false);
  assert.equal(u.onSnapshot([W('a')], 400, { rushDay: true }).rush, false);
});

test('満員御礼: 名簿の全員が同時に働いた1回だけ。1人だけの名簿・空の名簿では鳴らない', () => {
  const t = createArrivalTracker({ rosterSize: 3 });
  assert.equal(t.onSnapshot([W('a'), W('b'), I('c')], 0).full, false);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 100).full, true);
  assert.equal(t.onSnapshot([I('a'), I('b'), I('c')], 200).full, false);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 300).full, false);
  assert.equal(createArrivalTracker({ rosterSize: 1 }).onSnapshot([W('a')], 0).full, false);
  assert.equal(createArrivalTracker({ rosterSize: 0 }).onSnapshot([], 0).full, false);
});

test('業務終了: 誰かが働いたあと、全員の手が quietMs 止まると closing。会議中・レビュー中・保留中は出さない', () => {
  const t = createArrivalTracker({ rosterSize: 2, quietMs: 20000 });
  assert.equal(t.onSnapshot([I('a'), I('b')], 0).closing, false, 'まだ誰も働いていない');
  t.onSnapshot([W('a'), I('b')], 1000);
  assert.equal(t.onSnapshot([D('a'), I('b')], 2000).closing, false);
  assert.equal(t.onSnapshot([D('a', { meeting: true }), I('b')], 30000).closing, false, '会議中');
  assert.equal(t.onSnapshot([I('a'), I('b')], 31000).closing, false, '会議が終わった時点から数え直す');
  assert.equal(t.onSnapshot([I('a'), I('b')], 50999).closing, false);
  assert.equal(t.onSnapshot([I('a'), I('b')], 51000).closing, true);
  assert.equal(t.onSnapshot([I('a'), W('b')], 52000).closing, false, 'また働き始めたら消える');
});

test('silent: 画面を開いた時点の状態は演出なしで記録する(started・rush・full を出さない)', () => {
  const t = createArrivalTracker({ rosterSize: 3 });
  const r = t.onSnapshot([W('a'), W('b'), I('c', { arrived: true })], 0, { silent: true, rushDay: true });
  assert.deepEqual([r.started, r.rush, r.full, r.working, r.workedTotal], [[], false, false, 2, 3]);
  const r2 = t.onSnapshot([W('a'), W('b'), W('c')], 1000, { rushDay: true });
  assert.deepEqual(r2.started, ['c'], '開いた時点で働いていた席は作業開始に数えない');
  assert.equal(r2.full, true);
});

test('固定文言は数字だけを差し込む。未出社・退勤の札は無い', () => {
  assert.equal(counterText(2, 6), '今働いている人 2/6人');
  assert.equal(closingText(7), '本日の業務終了 ― のべ7人が働きました');
  assert.ok(!JSON.stringify(ARRIVAL_TEXT).includes('未出社'));
  assert.ok(!('absent' in ARRIVAL_TEXT) && !('left' in ARRIVAL_TEXT));
});
