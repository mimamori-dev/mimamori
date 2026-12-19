import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createState, applyEvent, estimateOf, snapshot } from '../lib/state.mjs';
import { openEtaStore, forgetEtaStores, accuracyOf, lenClassOf, priorStats, priorMinutes, PRIOR_SEC, PRIOR_MAX_SEC } from '../lib/eta-history.mjs';
import { estimateText, progressModel, breakEta } from '../public/progress-view.js';
import { publicMessage } from '../lib/public-view.mjs';

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eta-'));
const roster = JSON.parse(fs.readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
const bucho = { seat: 'bucho' };
const fileOf = (n) => path.join(tmp, n, 'eta-history.json');
const put = (st, key, mins) => { for (const m of mins) st.byKey.set(key, [...(st.byKey.get(key) ?? []), m]); };

test('長さの区分: 200字未満=短・1000字超=長・その間=中・不明=null', () => {
  assert.deepEqual([lenClassOf(0), lenClassOf(199), lenClassOf(200), lenClassOf(1000), lenClassOf(1001), lenClassOf(null)], ['s', 's', 'm', 'm', 'l', null]);
});

test('保存と復元: 完了のたびに追記され、開き直しても残る。1キー最大50件', () => {
  forgetEtaStores();
  const f = fileOf('a');
  const st = openEtaStore(f);
  for (let i = 1; i <= 55; i++) st.record({ coarse: 'x', fine: 'x|s', actualMin: i });
  assert.equal(st.samples('x').length, 50);
  assert.equal(st.samples('x')[0], 6);
  forgetEtaStores();
  const again = openEtaStore(f);
  assert.deepEqual(again.samples('x|s').slice(-2), [54, 55]);
  assert.equal(again.samples('*').length, 50);
  assert.ok(!fs.readFileSync(f, 'utf8').includes(tmp)); // パスは保存しない
});

test('壊れたファイルは無視して空から始める。変な値は捨てる', () => {
  forgetEtaStores();
  const f = fileOf('b'); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{こわれた');
  assert.equal(openEtaStore(f).samples('x').length, 0);
  forgetEtaStores();
  fs.writeFileSync(f, JSON.stringify({ byKey: { x: [5, 'a', -3, 99999, 7], '': [1] }, accuracy: [{ p: 5, a: 4 }, { p: 'z', a: 1 }] }));
  const st = openEtaStore(f);
  assert.deepEqual(st.samples('x'), [5, 7]);
  assert.equal(st.accuracy.length, 1);
});

test('縮退: 種類+長さが3件以上ならそれ、足りなければ種類、さらに足りなければ全体、無ければ既定15分', () => {
  const state = createState(roster);
  const seat = { seat: 'bucho', type: 'implementer', reqLen: 50 };
  put(state.etaStore, 'implementer|s', [4, 4, 4]);
  put(state.etaStore, 'implementer', [10, 10, 10, 4, 4, 4]);
  assert.equal(estimateOf(state, seat, T0, T0 + MIN).min, 3); // 細かい: 4 - 1
  assert.equal(estimateOf(state, { ...seat, reqLen: 500 }, T0, T0 + MIN).min, 6); // 中は細かい履歴が無い→種類の中央値7(4,4,4,10,10,10)-1
});

test('縮退の続き(値の確認)', () => {
  const state = createState(roster);
  put(state.etaStore, 'implementer', [10, 10, 10]);
  assert.deepEqual(estimateOf(state, { seat: 's1', type: 'implementer', reqLen: 500 }, T0, T0 + MIN), { min: 9, basis: 'history' });
  const s2 = createState(roster);
  put(s2.etaStore, '*', [20]);
  assert.deepEqual(estimateOf(s2, { seat: 's1', type: 'qa-tester' }, T0, T0 + 5 * MIN), { min: 15, basis: 'history' });
  const s3 = createState(roster);
  assert.deepEqual(estimateOf(s3, { seat: 's1', type: 'qa-tester' }, T0, T0 + 5 * MIN), { min: 10, basis: 'default' });
});

test('残り3分以下は再予想(もうすぐ は出さない)。残り3分ちょうどが境界。既定15分でも再予想', () => {
  const state = createState(roster);
  put(state.etaStore, 'k', [10, 10, 10]);
  const at = (m) => estimateOf(state, { seat: 'a', type: 'k' }, T0, T0 + m * MIN);
  assert.deepEqual(at(6.5), { min: 4, basis: 'history' }); // 残り3.5分: まだ通常の予想
  assert.deepEqual(at(7), { min: 3, basis: 'history', re: true }); // 残り3分ちょうど: 経過(7)より長い上位(10)から再予想
  assert.equal(at(7).re, true);
  assert.ok(at(8.5).re && at(8.5).min >= 1); // 「もうすぐ(0)」にはならない
  const none = createState(roster);
  assert.equal(estimateOf(none, { seat: 'a', type: 'k' }, T0, T0 + 14.5 * MIN).min, 8); // 既定15分で履歴が無い: 残り3分以下は経過の半分(目安)
});

test('経過が中央値を超えたら再予想: 75→90→最大の順に経過より長い履歴の値−経過。履歴を超えたら経過の半分(最低3分)の目安', () => {
  const state = createState(roster);
  put(state.etaStore, 'k', [5, 6, 10, 20, 30]); // 中央値10・p75=20・p90=26・最大30
  const at = (m) => estimateOf(state, { seat: 'a', type: 'k' }, T0, T0 + m * MIN);
  assert.deepEqual(at(12), { min: 8, basis: 'history', re: true }); // p75=20 > 12 → 20-12
  assert.deepEqual(at(22), { min: 4, basis: 'history', re: true }); // p75=20 は経過以下 → p90=26 → 26-22
  assert.deepEqual(at(28), { min: 2, basis: 'history', re: true }); // p90=26 も以下 → 最大30-28
  const over = at(40); // 履歴より長引いた: 40/2=20分
  assert.deepEqual(over, { min: 20, basis: 'history', re: true, guess: true });
  assert.equal(estimateText(over), 'あと約20分(再予想・目安)');
  assert.equal(estimateText(at(12)), 'あと約8分(再予想)');
  assert.doesNotMatch(estimateText(over), /もうすぐ/);
  assert.equal(estimateOf(state, { seat: 'a', type: 'k' }, T0, T0 + 3 * 1 * MIN).re, undefined); // 通常の予想には re が付かない
  const small = estimateOf(createState(roster), { seat: 'a', type: 'k' }, T0, T0 + 4 * MIN); // 既定15分: 残り11分
  assert.deepEqual(small, { min: 11, basis: 'default' });
  assert.equal(estimateOf(createState(roster), { seat: 'a', type: 'k' }, T0, T0 + 20 * MIN).min, 10); // 既定を超えた: 経過20の半分
  assert.equal(estimateOf(createState(roster), { seat: 'a', type: 'k' }, T0, T0 + 20 * MIN).guess, true);
  assert.equal(estimateOf(createState(roster), { seat: 'a', type: 'k' }, T0, T0 + 13 * MIN).min, 7); // 履歴なし・残り2分: 経過13の半分=6.5→7
  const pm = progressModel(null, { state: 'none', workedMin: 40, estimate: over });
  assert.equal(pm.tagLine, '67%・あと約20分(再予想・目安)'); // 目安の %: 40÷(40+20)
  assert.equal(breakEta(pm.tagLine), '67%\nあと約20分(再予想・目安)');
});

test('再予想の回数と、最後の再予想と実際の終了とのずれが accuracy に入る', () => {
  forgetEtaStores();
  const f = fileOf('re');
  const state = createState(roster, { etaFile: f });
  put(openEtaStore(f), 'bucho', [10, 10, 10]);
  applyEvent(state, { ts: T0, kind: 'prompt', title: '架空', body: '架空', text: '架空' });
  const seat = state.seats.get('bucho');
  estimateOf(state, seat, T0, T0 + 8 * MIN); // 再予想1回目: 残り2分 → 終了予想10分
  estimateOf(state, seat, T0, T0 + 8 * MIN); // 同じ分は数え直さない
  estimateOf(state, seat, T0, T0 + 9 * MIN); // 残り1分 → 回数2
  assert.equal(seat.reN, 2);
  applyEvent(state, { ts: T0 + 12 * MIN, kind: 'stop' });
  const own = snapshot(state, T0 + 13 * MIN, { local: true }).accuracy;
  assert.equal(own.reRuns, 1);
  assert.equal(own.reCount, 2);
  assert.equal(own.reMeanAbsErrMin, 2); // 最後の再予想は経過9分+残り1分=10分、実際12分
  assert.equal(seat.reN, 0);
});

test('一覧がある席の「もうすぐ」は done が total-1 のときだけ(soon)', () => {
  assert.equal(progressModel({ pct: 75, done: 3, total: 4, soon: true }).tagLine, '75%・もうすぐ');
  assert.equal(progressModel({ pct: 50, done: 2, total: 4 }).tagLine, '50%');
  const out = publicMessage('snapshot', { members: [{ seat: 'bucho', status: 'working', progress: { pct: 75, percent: 75, done: 3, total: 4, soon: true } }] }).members[0].progress;
  assert.equal(out.soon, true);
  const bad = publicMessage('snapshot', { members: [{ seat: 'bucho', status: 'working', progress: { pct: 75, done: 3, total: 4, soon: '秘密' } }] }).members[0].progress;
  assert.equal('soon' in bad, false);
});

test('実際の流れ: 作業の終わりで実測が保存され、開始時の予想と実際が accuracy に出る(自分用だけ)', () => {
  forgetEtaStores();
  const f = fileOf('c');
  const state = createState(roster, { etaFile: f });
  applyEvent(state, { ts: T0, kind: 'prompt', title: '架空の指示', body: '架空の指示', text: '架空の指示' });
  applyEvent(state, { ts: T0 + 20 * MIN, kind: 'stop' });
  const st = openEtaStore(f);
  assert.deepEqual(st.samples('bucho'), [20]);
  assert.deepEqual(st.accuracy, [{ p: 15, a: 20 }]); // 開始時は履歴なし=既定15分
  const own = snapshot(state, T0 + 21 * MIN, { local: true });
  assert.deepEqual(own.accuracy, { n: 1, meanAbsErrMin: 5, within30Pct: 1, reRuns: 0, reCount: 0, reMeanAbsErrMin: null }); // |15-20|=5、20の30%=6以内
  assert.equal('accuracy' in snapshot(state, T0 + 21 * MIN, { local: false }), false);
  assert.equal('accuracy' in publicMessage('snapshot', own), false);
});

test('誤差の計算: 平均の絶対誤差と、±30%に収まった割合', () => {
  assert.deepEqual(accuracyOf([]), { n: 0, meanAbsErrMin: null, within30Pct: null });
  const r = accuracyOf([{ p: 10, a: 10 }, { p: 10, a: 20 }, { p: 13, a: 10 }, { p: 14, a: 10 }]);
  assert.deepEqual(r, { n: 4, meanAbsErrMin: 4.3 /* (0+10+3+4)/4=4.25 */, within30Pct: 0.5 });
});

test('標準の表示には数字と固定の記号だけ(re と guess のみ追加。ほかは捨てる)', () => {
  const m = { seat: 'bucho', status: 'working', etaEstimate: { min: 5, basis: 'history', re: true, guess: true, note: '秘密', elapsed: 40 } };
  const out = publicMessage('snapshot', { members: [m] }).members?.[0]?.etaEstimate;
  assert.deepEqual(out, { min: 5, basis: 'history', re: true, guess: true });
  const m2 = { seat: 'bucho', status: 'working', etaEstimate: { min: 5, basis: 'x', re: '秘密', guess: true } };
  assert.deepEqual(publicMessage('snapshot', { members: [m2] }).members?.[0]?.etaEstimate, { min: 5, basis: 'default' });
});

test('初期値: 実測が無い種類は2026-12-12の実測の中央値(implementer=837秒)を使い、無い種類は既定15分のまま', () => {
  const state = createState(roster);
  const e = estimateOf(state, { seat: 'a', type: 'implementer' }, T0, T0);
  assert.deepEqual(e, { min: 14, basis: 'history' }); // 837秒 = 13.95分 → 切り上げ14
  assert.equal(estimateOf(state, { seat: 'a', type: 'unknown-kind' }, T0, T0).basis, 'default');
  assert.equal(estimateOf(state, { seat: 'a', type: 'toString' }, T0, T0).basis, 'default'); // 継承プロパティを種類と取り違えない
});

test('初期値: 中央値と75パーセンタイル。10000秒超の外れ値は入らない', () => {
  assert.ok(Math.abs(priorStats('implementer').medianMin - 837 / 60) < 1e-9);
  assert.ok(priorStats('implementer').p75Min > priorStats('implementer').medianMin);
  assert.equal(priorStats('verify-operator').n, 10);
  assert.ok(priorMinutes('verify-operator').every((m) => m * 60 <= PRIOR_MAX_SEC));
  assert.deepEqual(priorStats('nothing'), null);
  assert.equal(PRIOR_SEC['verify-operator'].every((x) => x <= PRIOR_MAX_SEC), true);
});

test('初期値: 実測が3件になったら実測に切り替わる(2件ではまだ初期値)', () => {
  const state = createState(roster);
  put(state.etaStore, 'implementer', [2, 2]);
  assert.equal(estimateOf(state, { seat: 'a', type: 'implementer' }, T0, T0).min, 14);
  put(state.etaStore, 'implementer', [2]);
  assert.deepEqual(estimateOf(state, { seat: 'a', type: 'implementer' }, T0, T0), { min: 2, basis: 'history', re: true }); // 残り3分以下なので再予想
});
