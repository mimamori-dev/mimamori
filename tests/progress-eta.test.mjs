import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createState, applyEvent, snapshot, etaMinOf } from '../lib/state.mjs';
import { toOfficeEvent, summarizeTaskTool } from '../lib/describe.mjs';
import { publicSnapshot } from '../lib/public-view.mjs';
import { sanitizeEvent } from '../lib/guard.mjs';

const roster = JSON.parse(fs.readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
const MIN = 60000;
const T0 = 1_700_000_000_000;
const item = (status, i = 0) => ({ content: `作業${i}`, status, activeForm: `作業${i}中` });
const write = (list, ts, extra = {}) => toOfficeEvent({ hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos: list }, ...extra }, ts);
const tool = (name, ti, ts, extra = {}) => toOfficeEvent({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: ti, ...extra }, ts);
const mem = (s, id, now, o = { local: true }) => snapshot(s, now, o).members.find((m) => m.seat === id);
const fresh = () => { const s = createState(roster); applyEvent(s, { ts: T0, kind: 'prompt', text: '依頼', title: '作業', agentId: null }); return s; };

test('TodoWrite 3/5 完了 → 60%、in_progress の文は自分用だけ', () => {
  const s = fresh();
  applyEvent(s, write(['completed', 'completed', 'completed', 'in_progress', 'pending'].map(item), T0 + 1000));
  const p = mem(s, 'bucho', T0 + 2000).progress;
  assert.equal(p.percent, 60); assert.equal(p.done, 3); assert.equal(p.total, 5);
  assert.equal(p.current, '作業3中');
  assert.equal(p.todos.length, 5);
});

test('一覧なし → progress は null(進行中)', () => {
  const s = fresh();
  assert.equal(mem(s, 'bucho', T0 + 1).progress, null);
});

test('TodoWrite は全置き換え。一覧が終わった後の新しい一覧は数え直す', () => {
  const s = fresh();
  applyEvent(s, write(['completed', 'completed'].map(item), T0));
  applyEvent(s, write(['pending', 'pending', 'pending', 'pending'].map(item), T0 + 5 * MIN));
  const p = mem(s, 'bucho', T0 + 5 * MIN).progress;
  assert.deepEqual([p.done, p.total, p.startedAt], [0, 4, T0 + 5 * MIN]);
});

test('タスクの道具: TaskCreate で増え、TaskUpdate(通し番号の id)で完了・削除', () => {
  const s = fresh();
  for (let i = 1; i <= 4; i++) applyEvent(s, tool('TaskCreate', { subject: `作業${i}`, description: 'x', activeForm: `作業${i}中` }, T0 + i));
  applyEvent(s, tool('TaskUpdate', { taskId: '1', status: 'completed' }, T0 + 10));
  applyEvent(s, tool('TaskUpdate', { taskId: 2, status: 'in_progress' }, T0 + 11));
  let p = mem(s, 'bucho', T0 + 12).progress;
  assert.deepEqual([p.done, p.total, p.percent, p.current], [1, 4, 25, '作業2中']);
  applyEvent(s, tool('TaskUpdate', { taskId: '4', status: 'deleted' }, T0 + 13));
  p = mem(s, 'bucho', T0 + 14).progress;
  assert.deepEqual([p.done, p.total], [1, 3]);
});

test('タスクの道具: 知らない id の更新が来たら誤った % を出さない(null)。TaskList などは何もしない', () => {
  const s = fresh();
  applyEvent(s, tool('TaskCreate', { subject: 'a' }, T0));
  applyEvent(s, tool('TaskUpdate', { taskId: 'abc-999', status: 'completed' }, T0 + 1));
  assert.equal(mem(s, 'bucho', T0 + 2).progress, null);
  assert.equal(tool('TaskList', {}, T0).kind, 'tool');
  assert.equal(tool('TodoRead', {}, T0).kind, 'tool');
  assert.equal(summarizeTaskTool('TaskCreate', {}), null);
  assert.equal(summarizeTaskTool('TaskUpdate', { taskId: '1', status: 'weird' }), null);
});

test('あと何分: 始めたて・done=0・完了済み・古い完了・極端な値では null、それ以外は経過×残り÷完了', () => {
  const p = (o) => ({ startedAt: T0, lastDoneAt: T0 + 10 * MIN, done: 2, total: 5, ...o });
  assert.equal(etaMinOf(p({}), T0 + 10 * MIN), 15); // 10分で2件 → 残り3件=15分
  assert.equal(etaMinOf(p({}), T0 + 30 * MIN), 45); // 最後の完了から20分(30分以内)
  assert.equal(etaMinOf(p({}), T0 + 41 * MIN), null); // 最後の完了から31分 = 古い
  assert.equal(etaMinOf(p({ lastDoneAt: T0 + 30 * 1000 }), T0 + 30 * 1000), null); // 経過1分未満 = 始めたて
  assert.equal(etaMinOf(p({ done: 0, lastDoneAt: null }), T0 + 10 * MIN), null);
  assert.equal(etaMinOf(p({ done: 5 }), T0 + 10 * MIN), null); // 完了済み
  assert.equal(etaMinOf(p({ done: 1, total: 400, lastDoneAt: T0 + 10 * MIN }), T0 + 10 * MIN), null); // 999分超
  assert.equal(etaMinOf(null, T0), null);
});

test('state 経由: 完了が進むと etaMin が数値で出て、完了数が増えたときだけ最後の完了時刻が更新される', () => {
  const s = fresh();
  applyEvent(s, write(['pending', 'pending', 'pending', 'pending'].map(item), T0));
  assert.equal(mem(s, 'bucho', T0 + 5 * MIN).progress.etaMin, 10); // done=0 は履歴の見積もり(履歴なし=既定15分 - 経過5分)
  applyEvent(s, write(['completed', 'in_progress', 'pending', 'pending'].map(item), T0 + 5 * MIN));
  assert.equal(mem(s, 'bucho', T0 + 5 * MIN).progress.etaMin, 15); // 5分で1件 → 残り3件
  applyEvent(s, write(['completed', 'in_progress', 'pending', 'pending'].map(item), T0 + 20 * MIN)); // 同じ完了数
  const p = mem(s, 'bucho', T0 + 20 * MIN).progress;
  assert.equal(p.lastDoneAt, T0 + 5 * MIN);
  assert.equal(mem(s, 'bucho', T0 + 36 * MIN).progress.etaMin, null); // 最後の完了から31分
});

const DUMMY = [{ content: 'C:/Users/example_user/secret/app.js を直す <task-notification>x</task-notification>', status: 'in_progress', activeForm: 'example_user の C:\\Users\\example_user\\x を見ています' }, { content: '終わった', status: 'completed', activeForm: '' }];

test('一覧の文は、標準・撮影・スマホの snapshot と SSE 用のイベントに出ない(数字だけ)', () => {
  const s = fresh();
  const e = write(DUMMY, T0 + 1000);
  applyEvent(s, e);
  const local = snapshot(s, T0 + 2000, { local: true });
  const own = local.members.find((m) => m.seat === 'bucho').progress;
  assert.ok(own.todos.length === 2 && !JSON.stringify(own).includes('example_user')); // 自分用でも伏せ字は通る
  for (const view of [snapshot(s, T0 + 2000, { local: false }), publicSnapshot(local), publicSnapshot(snapshot(s, T0 + 2000, { local: false }))]) {
    const j = JSON.stringify(view);
    for (const bad of ['example_user', 'secret', 'task-notification', '見ています', '終わった', 'todos']) assert.ok(!j.includes(bad), bad);
    const pr = view.members.find((m) => m.seat === 'bucho').progress;
    assert.equal(pr.percent ?? pr.pct, 50);
  }
});

test('hook→サーバーの入口: 一覧の文は各40字・伏せ字済みで、許可リストを通る', () => {
  const long = 'あ'.repeat(100);
  const ev = sanitizeEvent(write([{ content: long, status: 'pending', activeForm: long }], T0));
  assert.equal(ev.kind, 'todo');
  assert.equal(ev.todoItems[0].content.length, 40);
  const ev2 = sanitizeEvent(tool('TaskCreate', { subject: long }, T0));
  assert.equal(ev2.todoOp, 'create');
  assert.equal(ev2.todoItems[0].content.length, 40);
});

test('サブエージェントごとに別の一覧を持ち、部長の一覧とも混ざらない', () => {
  const s = fresh();
  applyEvent(s, { ts: T0, kind: 'delegate', text: 'd', title: '実装', targetType: 'implementer' });
  applyEvent(s, { ts: T0, kind: 'subagent_start', agentId: 'a1', agentType: 'implementer', text: '' });
  applyEvent(s, write(['completed', 'pending'].map(item), T0 + 1, { agent_id: 'a1', agent_type: 'implementer' }));
  applyEvent(s, write(['pending', 'pending', 'pending'].map(item), T0 + 2));
  applyEvent(s, tool('TaskCreate', { subject: 'x' }, T0 + 3, { agent_id: 'a1', agent_type: 'implementer' }));
  assert.deepEqual([mem(s, 'implementer', T0 + 4).progress.done, mem(s, 'implementer', T0 + 4).progress.total], [1, 1 + 2]);
  assert.deepEqual([mem(s, 'bucho', T0 + 4).progress.done, mem(s, 'bucho', T0 + 4).progress.total], [0, 3]);
  applyEvent(s, { ts: T0 + 5, kind: 'subagent_done', agentId: 'a1', agentType: 'implementer', text: 'できました' });
  assert.equal(mem(s, 'implementer', T0 + 6).progress, null);
  assert.equal(mem(s, 'bucho', T0 + 6).progress.total, 3);
});
