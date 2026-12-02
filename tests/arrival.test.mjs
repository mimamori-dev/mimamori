import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArrivalTracker, counterText, closingText } from '../public/arrival.js';

const W = (id, extra = {}) => ({ id, state: 'working', ...extra });
const I = (id, extra = {}) => ({ id, state: 'idle', ...extra });
const ids = ['a', 'b', 'c', 'd'];
const allIdle = () => ids.map((i) => I(i));

test('最初に待機以外になった席だけが出社になり、同じ席は二度数えない', () => {
  const t = createArrivalTracker({ rosterSize: 4 });
  assert.deepEqual(t.onSnapshot(allIdle(), 0).arrived, []);
  const r = t.onSnapshot([W('a'), I('b'), I('c'), I('d')], 1000);
  assert.deepEqual(r.arrived, ['a']);
  assert.equal(r.arrivedCount, 1);
  assert.equal(r.total, 4);
  const r2 = t.onSnapshot([{ id: 'a', state: 'done' }, W('b'), I('c'), I('d')], 2000);
  assert.deepEqual(r2.arrived, ['b']);
  assert.equal(r2.arrivalsTotal, 2);
  assert.deepEqual(t.onSnapshot([W('a'), W('b'), I('c'), I('d')], 3000).arrived, []);
});

test('rush: 10秒以内に3人なら true、2人なら false(境界は10秒ちょうどを含む)', () => {
  const mk = () => createArrivalTracker({ rosterSize: 6 });
  const t = mk();
  t.onSnapshot([W('a')], 0);
  t.onSnapshot([W('a'), W('b')], 5000);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 10000).rush, true);
  const u = mk();
  u.onSnapshot([W('a')], 0);
  assert.equal(u.onSnapshot([W('a'), W('b')], 9000).rush, false);
  const v = mk();
  v.onSnapshot([W('a')], 0);
  v.onSnapshot([W('a'), W('b')], 5000);
  assert.equal(v.onSnapshot([W('a'), W('b'), W('c')], 10001).rush, false, '最初の1人が10秒の窓から外れる');
});

test('rush: 同じ帯は10秒のあいだ再発火しない', () => {
  const t = createArrivalTracker({ rosterSize: 8 });
  t.onSnapshot([W('a')], 0);
  t.onSnapshot([W('a'), W('b')], 1000);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 2000).rush, true);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c'), W('d')], 3000).rush, false);
  t.onSnapshot([W('a'), W('b'), W('c'), W('d'), W('e')], 4000);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c'), W('d'), W('e'), W('f')], 14000).rush, false, '窓の中の出社が2人になった');
});

test('full: 名簿の全席が出社済みになった1回だけ true', () => {
  const t = createArrivalTracker({ rosterSize: 3 });
  assert.equal(t.onSnapshot([W('a'), W('b'), I('c')], 0).full, false);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 100).full, true);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 200).full, false);
  assert.equal(t.onSnapshot([I('a'), I('b'), I('c')], 300).full, false);
});

test('名簿が空なら full にならない', () => {
  const t = createArrivalTracker({ rosterSize: 0 });
  assert.equal(t.onSnapshot([], 0).full, false);
});

test('退勤: 完了後 leaveAfterMs たつと left。会議中・レビュー中・保留中は退勤しない', () => {
  const t = createArrivalTracker({ rosterSize: 4, leaveAfterMs: 20000 });
  t.onSnapshot([W('a'), W('b'), W('c'), W('d')], 0);
  const done = (extra = {}) => [{ id: 'a', state: 'done' }, { id: 'b', state: 'done', meeting: true }, { id: 'c', state: 'done', reviewing: true }, { id: 'd', state: 'done', hold: true }];
  assert.deepEqual(t.onSnapshot(done(), 1000).left, []);
  assert.deepEqual(t.onSnapshot(done(), 20999).left, [], '19.999秒ではまだ');
  const r = t.onSnapshot(done(), 21000);
  assert.deepEqual(r.left, ['a'], '会議中(b)・レビュー中(c)・保留中(d)は残る');
  assert.equal(t.isPresent('a'), false);
  assert.equal(t.isPresent('b'), true);
  assert.equal(r.present, 3);
  assert.deepEqual(t.onSnapshot(done(), 99999).left.sort(), [], '会議中などのあいだは何時間でも退勤しない');
});

test('退勤: 会議が終わった時点から20秒数える。呼び直されたら再出社(のべ人数は増えない)', () => {
  const t = createArrivalTracker({ rosterSize: 2, leaveAfterMs: 20000 });
  t.onSnapshot([W('a'), I('b')], 0);
  t.onSnapshot([{ id: 'a', state: 'done', meeting: true }, I('b')], 5000);
  assert.deepEqual(t.onSnapshot([{ id: 'a', state: 'done' }, I('b')], 30000).left, [], '会議が終わった30秒から数え直す');
  assert.deepEqual(t.onSnapshot([{ id: 'a', state: 'done' }, I('b')], 50000).left, ['a']);
  const r = t.onSnapshot([W('a'), I('b')], 51000);
  assert.deepEqual(r.returned, ['a']);
  assert.deepEqual(r.arrived, []);
  assert.equal(r.arrivalsTotal, 1);
  assert.equal(t.isPresent('a'), true);
});

test('silent: 画面を開いた時点で出社済みの席は演出なしで記録する(rush・full を鳴らさない)', () => {
  const t = createArrivalTracker({ rosterSize: 3 });
  const r = t.onSnapshot([W('a'), W('b'), I('c', { arrived: true })], 0, { silent: true });
  assert.deepEqual(r.arrived, []);
  assert.equal(r.rush, false);
  assert.equal(r.full, false);
  assert.equal(r.arrivedCount, 3);
  assert.equal(r.arrivalsTotal, 3);
  assert.equal(t.onSnapshot([W('a'), W('b'), W('c')], 1000).full, false, 'もう full は済んだ扱い');
});

test('固定文言は数字だけを差し込む', () => {
  assert.equal(counterText(2, 6), '今日出社した人 2/6人(今いる人数とは別)');
  assert.equal(closingText(7), '本日の業務終了 ― 出社のべ7人');
});
