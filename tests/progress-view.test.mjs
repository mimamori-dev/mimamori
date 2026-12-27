import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { progressModel, etaText, boardProgressText, estimateText } from '../public/progress-view.js';

// 0.3.5 進み具合の表示の形(DOM なし)。値は架空
const todos = [
  { content: '調べる', activeForm: '調べています', status: 'completed' },
  { content: '作る', activeForm: '作っています', status: 'in_progress' },
  { content: '確かめる', activeForm: '確かめています', status: 'pending' },
];
const p = { pct: 60, percent: 60, done: 3, total: 5, etaMin: 12, current: '作っています', todos };

test('3/5 完了は「60%(3/5)」と「約12分(目安)」。バーの幅は 60', () => {
  const m = progressModel(p, { own: false });
  assert.deepEqual([m.kind, m.pct, m.label, m.eta], ['pct', 60, '60%(3/5)', '約12分(目安)']);
});

test('一覧が無い作業(null)は「作業中」。% も目安も作らない', () => {
  const m = progressModel(null);
  assert.deepEqual([m.kind, m.label, m.pct, m.eta], ['busy', '作業中', null, '']);
  assert.equal(progressModel(undefined).kind, 'busy');
  assert.equal(progressModel({}).kind, 'busy');
});

test('etaMin が null・0・999超・小数・文字のときは目安を出さない(約0分を出さない)', () => {
  for (const v of [null, undefined, 0, -1, 1000, 1.5, '5']) {
    assert.equal(etaText(v), '', String(v));
    assert.equal(progressModel({ ...p, etaMin: v }).eta, '');
  }
  assert.equal(etaText(1), '約1分(目安)');
  assert.equal(etaText(999), '約999分(目安)');
});

test('全部完了は 100%(5/5)で目安なし。done が無い形は % だけ', () => {
  const m = progressModel({ pct: 100, done: 5, total: 5, etaMin: null });
  assert.deepEqual([m.label, m.eta], ['100%(5/5)', '']);
  assert.equal(progressModel({ pct: 40 }).label, '40%');
  assert.equal(progressModel({ pct: 140 }).pct, 100);
});

test('標準・撮影・スマホ(own=false)は一覧の文も「いま」も出さない', () => {
  const m = progressModel(p, { own: false });
  assert.deepEqual([m.todos, m.current], [[], '']);
  assert.ok(!JSON.stringify(m).includes('調べ'));
});

test('自分用は一覧の項目と状態(完了・作業中・未着手)。作業中は activeForm、各40字まで', () => {
  const long = { content: 'あ'.repeat(60), status: 'pending' };
  const m = progressModel({ ...p, todos: [...todos, long] }, { own: true });
  assert.deepEqual(m.todos.slice(0, 3).map((t) => [t.text, t.state, t.mark]), [['調べる', '完了', '✓'], ['作っています', '作業中', '▶'], ['確かめる', '未着手', '○']]);
  assert.equal([...m.todos[3].text].length, 40);
  assert.equal(m.current, '作っています');
});

test('作業中でない席は出さない(none)', () => {
  assert.equal(progressModel(p, { working: false }).kind, 'none');
});

test('画面の配線: 名札・案件・スマホ・詳細パネルが progressModel を使い、スマホは own を渡さない', () => {
  const rd = (n) => fs.readFileSync(new URL(`../public/${n}`, import.meta.url), 'utf8');
  for (const n of ['office.js', 'mobile.js', 'exchange.js']) assert.match(rd(n), /progressModel\(/, n);
  assert.match(rd('mobile.js'), /progressModel\(m\.progress, \{ own: false, state: m\.progressState, workedMin: m\.workedMin, estimate: m\.etaEstimate \}\)/);
  assert.ok(!/todos/.test(rd('mobile.js')), 'スマホは一覧の文を扱わない');
});

test('一覧が無い作業中の席は「作業中・経過N分」(%は出さない)。1分未満・不明は「作業中」', () => {
  assert.equal(progressModel(null, { state: 'preparing', workedMin: 0 }).label, '作業中');
  assert.deepEqual([progressModel(null, { state: 'none', workedMin: 12 }).kind, progressModel(null, { state: 'none', workedMin: 12 }).label], ['nolist', '作業中・経過12分']);
  assert.equal(progressModel(null, { state: null }).label, '作業中');
  assert.equal(progressModel(null, { state: 'none', workedMin: 'x' }).label, '作業中');
  assert.equal(progressModel(p, { state: 'none' }).kind, 'pct'); // 一覧(%)があれば状態は見ない
  assert.equal(progressModel(null, { state: 'preparing', working: false }).kind, 'none');
});

test('札の1行: 「40%・あと約15分」。etaMin が無いときは分を出さない。担当数ベースは小さな添え', () => {
  assert.equal(progressModel({ pct: 40, etaMin: 15 }).tagLine, '40%・あと約15分');
  for (const v of [null, 0, 1000, 1.5, undefined]) assert.equal(progressModel({ pct: 40, etaMin: v }).tagLine, '40%', String(v));
  assert.equal(progressModel({ pct: 40, basis: 'agents', done: 2, total: 5 }).agentsNote, '(担当数・目安)');
  assert.equal(progressModel({ pct: 40 }).agentsNote, '');
  assert.equal(progressModel({ pct: 50, basis: 'agents', done: 1, total: 2, soon: true }).tagLine, '50%(目安)・もうすぐ'); // 担当数から出した%は札にも「目安」と出る
  assert.equal(progressModel({ pct: 50, basis: 'agents', done: 1, total: 2 }).label, '50%(1/2・目安)');
  assert.equal(progressModel(null, { state: 'preparing', workedMin: 3 }).tagLine, '作業中・経過3分');
});

test('上の欄の短い表記: 40%・約15分 / 作業中・経過N分(撮影モードでも同じ。一覧の文は含まない)', () => {
  assert.equal(boardProgressText(progressModel({ pct: 40, etaMin: 15, current: '秘密の作業' }, { own: false })), '40%・約15分');
  assert.equal(boardProgressText(progressModel({ pct: 40 })), '40%');
  assert.equal(boardProgressText(progressModel(null, { state: 'preparing', workedMin: 2 })), '作業中・経過2分');
  assert.equal(boardProgressText(progressModel(null, { state: 'none' })), '作業中');
  assert.equal(boardProgressText(progressModel(null)), '作業中');
  assert.equal(boardProgressText(undefined), '作業中');
});

test('いま何をしているか(doing): 自分用だけ1行(40字まで)。標準・スマホ(own なし)は文を出さない', () => {
  assert.equal(progressModel(null, { own: true, state: 'none', workedMin: 5, doing: '画面を直しています' }).current, '画面を直しています');
  assert.equal(progressModel(null, { own: false, state: 'none', workedMin: 5, doing: '画面を直しています' }).current, '');
  assert.equal(progressModel({ pct: 40 }, { own: true, doing: '依頼の要約' }).current, '依頼の要約');
  assert.equal(progressModel({ pct: 40 }, { own: false, doing: '依頼の要約' }).current, '');
  assert.ok([...progressModel(null, { own: true, doing: 'あ'.repeat(80) }).current].length <= 40);
});

test('一覧が無い席の予想: 「あと約N分(予想)」を付け、目安の % とゲージを出す', () => {
  assert.equal(estimateText({ min: 8, basis: 'history' }), 'あと約8分(予想)');
  assert.equal(estimateText({ min: 0, basis: 'default' }), 'もうすぐ(予想)');
  assert.equal(estimateText(null), '');
  const m = progressModel(null, { state: 'none', workedMin: 2, estimate: { min: 8, basis: 'default' } });
  assert.equal(m.tagLine, '20%・あと約8分(予想)'); // 2÷(2+8)
  assert.equal(m.kind, 'pct');
  assert.equal(m.pct, 20);
  assert.equal(m.agentsNote, '(目安)');
  assert.equal(m.eta, 'あと約8分(予想)');
  // 予想が無い・経過1分未満・準備中は、% を作らず従来どおり
  assert.equal(progressModel(null, { state: 'none', workedMin: 2 }).tagLine, '作業中・経過2分');
  assert.equal(progressModel(null, { state: 'none', workedMin: 0, estimate: { min: 8 } }).pct, null);
  assert.equal(progressModel(null, { state: 'preparing', workedMin: 2, estimate: { min: 8 } }).kind, 'prep');
  // もうすぐ(残り0)でも 95% で止める
  assert.equal(progressModel(null, { state: 'none', workedMin: 60, estimate: { min: 0 } }).pct, 95);
});
