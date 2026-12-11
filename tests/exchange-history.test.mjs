import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createState, applyEvent, snapshot as snapshotAny } from '../lib/state.mjs';
import { toOfficeEvent } from '../lib/describe.mjs';
import { sanitizeEvent } from '../lib/guard.mjs';

const roster = JSON.parse(readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
const base = { session_id: 's', transcript_path: 'T', cwd: 'C' };
const hookEv = (o, now = 1) => toOfficeEvent({ ...base, ...o }, now);
const snap = (s, o = {}) => snapshotAny(s, 1000, { local: true, ...o });
const hist = (s, id = 'implementer') => snap(s).members.find((m) => m.seat === id).history;

const delegateHook = (tool_input) => hookEv({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input });
const stopHook = (o = {}) => hookEv({ hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'implementer', ...o });
// hook -> 許可リスト -> state と同じ経路で流す
const feed = (s, ev) => applyEvent(s, sanitizeEvent(ev));

function run({ desc, prompt, stop }) {
  const s = createState(roster);
  feed(s, delegateHook({ subagent_type: 'implementer', description: desc, prompt }));
  feed(s, hookEv({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'implementer' }, 2));
  feed(s, stop ?? stopHook());
  return s;
}

test('部長→担当: description 優先で先頭40字が履歴に残る', () => {
  const s = createState(roster);
  feed(s, delegateHook({ subagent_type: 'implementer', description: 'あ'.repeat(60), prompt: 'プロンプト本文' }));
  const h = hist(s);
  assert.equal(h.length, 1);
  assert.equal(h[0].dir, 'to');
  assert.equal([...h[0].text].length, 40);
  assert.ok(h[0].text.startsWith('ああ'));
  assert.equal(typeof h[0].t, 'number');
});

test('description が無ければ prompt から要約する', () => {
  const s = createState(roster);
  feed(s, delegateHook({ subagent_type: 'implementer', prompt: 'サーバーの\n不具合を直してください' }));
  assert.equal(hist(s)[0].text, 'サーバーの 不具合を直してください');
});

test('担当→部長: last_assistant_message が優先され source=message', () => {
  const s = run({ desc: '依頼', stop: stopHook({ last_assistant_message: '直しました。テストも通っています。' + 'い'.repeat(60), agent_transcript_path: 'x.jsonl' }) });
  const h = hist(s);
  assert.deepEqual(h.map((x) => x.dir), ['to', 'back']);
  assert.equal(h[1].source, 'message');
  assert.equal([...h[1].text].length, 40);
  assert.ok(h[1].text.startsWith('直しました。'));
});

test('返事が message に無ければ transcript の最後のアシスタントの文(source=transcript)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchg-'));
  try {
    const p = path.join(dir, 'agent.jsonl');
    const line = (type, content) => JSON.stringify({ type, message: { content } });
    fs.writeFileSync(p, [
      line('assistant', [{ type: 'text', text: '最初の文' }]),
      line('user', [{ type: 'text', text: '無関係' }]),
      line('assistant', [{ type: 'tool_use', name: 'Read' }, { type: 'text', text: '最後の報告です' }]),
      line('assistant', [{ type: 'tool_use', name: 'Bash' }]),
    ].join('\n'));
    const s = run({ desc: '依頼', stop: stopHook({ agent_transcript_path: p }) });
    const from = hist(s)[1];
    assert.equal(from.text, '最後の報告です');
    assert.equal(from.source, 'transcript');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('返事が取れないとき(パス無し・存在しない・壊れた行)は固定文 source=fixed で例外にしない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchg-'));
  try {
    const broken = path.join(dir, 'broken.jsonl');
    fs.writeFileSync(broken, '{"type":"assistant", 壊れた\nnot json "assistant"\n');
    for (const agent_transcript_path of [undefined, path.join(dir, 'none.jsonl'), broken, 'notjsonl.txt']) {
      const s = run({ desc: '依頼', stop: stopHook({ agent_transcript_path }) });
      const from = hist(s)[1];
      assert.equal(from.text, 'できました');
      assert.equal(from.source, 'fixed');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('履歴は担当ごとに最大30件で、古いものから消える', () => {
  const s = createState(roster);
  for (let i = 1; i <= 35; i++) feed(s, delegateHook({ subagent_type: 'implementer', description: `依頼${i}` }));
  const h = hist(s);
  assert.equal(h.length, 30);
  assert.equal(h[0].text, '依頼6');
  assert.equal(h[29].text, '依頼35');
});

test('履歴の text に、実名パス・ユーザー名・XML・トークンが出ない', () => {
  const dirty = 'C:\\Users\\tanaka_taro\\secret\\plan.txt を <task-notification>中身</task-notification> ghp_abcdefghijklmnopqrstuvwxyz0123 見て';
  const s = run({ desc: dirty, prompt: dirty, stop: stopHook({ last_assistant_message: dirty }) });
  const h = hist(s);
  assert.equal(h.length, 2);
  for (const x of h) {
    assert.ok(!/tanaka_taro/.test(x.text), x.text);
    assert.ok(!/<\/?task-notification/.test(x.text), x.text);
    assert.ok(!/ghp_/.test(x.text), x.text);
    assert.ok(!/C:\\Users/i.test(x.text), x.text);
    assert.ok([...x.text].length <= 41, x.text); // 40字+切れ目の伏せ字の余裕
  }
  assert.ok(!JSON.stringify(snap(s)).includes('tanaka_taro'));
});

test('state 側でも、伏せていない生の返事を受けたら伏せる(直接イベント)', () => {
  const s = createState(roster);
  applyEvent(s, { ts: 1, kind: 'delegate', agentId: null, agentType: null, text: 'x', title: 'C:\\Users\\tanaka_taro\\a.txt を見て', targetType: 'implementer' });
  applyEvent(s, { ts: 2, kind: 'subagent_start', agentId: 'a1', agentType: 'implementer', text: 's' });
  applyEvent(s, { ts: 3, kind: 'subagent_done', agentId: 'a1', agentType: 'implementer', text: 'できました', reply: '/home/tanaka_taro/x と <system-reminder>y</system-reminder>', replySource: 'message' });
  for (const x of hist(s)) assert.ok(!/tanaka_taro|system-reminder/.test(x.text), x.text);
});

test('遠隔(スマホ)の snapshot には履歴を出さない', () => {
  const s = run({ desc: '依頼', stop: stopHook({ last_assistant_message: '終わりました' }) });
  for (const m of snapshotAny(s, 1000).members) assert.equal('history' in m, false);
});

test('SubagentStop のイベントに reply と replySource が付き、guard を通る', () => {
  const e = stopHook({ last_assistant_message: '完了です' });
  assert.equal(e.reply, '完了です');
  assert.equal(e.replySource, 'message');
  const out = sanitizeEvent(e);
  assert.equal(out.reply, '完了です');
  assert.equal(out.replySource, 'message');
});
