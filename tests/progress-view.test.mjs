import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { progressModel, etaText } from '../public/progress-view.js';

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

test('一覧が無い作業(null)は「進行中」。% も目安も作らない', () => {
  const m = progressModel(null);
  assert.deepEqual([m.kind, m.label, m.pct, m.eta], ['busy', '進行中', null, '']);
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
  assert.match(rd('mobile.js'), /progressModel\(m\.progress, \{ own: false \}\)/);
  assert.ok(!/todos/.test(rd('mobile.js')), 'スマホは一覧の文を扱わない');
});
