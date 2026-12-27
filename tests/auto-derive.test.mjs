import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, OWN } from './helpers.mjs';
import { buildHookEvent } from '../lib/hook-payload.mjs';
import { createAutoDerive, scoreOfRework, roleOfType } from '../lib/auto-derive.mjs';
import { toPublicView } from '../lib/meetings.mjs';
import { bossCard, staffScore } from '../public/exchange-view.js';
import { minutesRows } from '../public/meeting-view.js';

// 決まり書き(CLAUDE.md・スキル・手書きの評価/会議ファイル)が無い空のプロジェクトでも、hook の入力だけで
// ★・通信簿・会議・進み具合・作業見積もりが「自動(目安)」で出ること。値はすべて架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-autoderive-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T0 = Date.parse('2026-12-27T03:00:00.000Z');
const clock = { t: T0 };
let seq = 0;
const newRoot = () => { const root = path.join(dir, `proj${seq++}`); fs.mkdirSync(root, { recursive: true }); return root; };
const SID = 'sess-bbbb-2222';
const hookEv = (input, root) => {
  const raw = JSON.stringify({ session_id: SID, cwd: root, ...input });
  return buildHookEvent(JSON.parse(raw), { now: clock.t, raw, env: { CLAUDE_PROJECT_DIR: root } });
};
const J = { 'Content-Type': 'application/json' };
const postEv = (s, ev) => new Promise((resolve, reject) => {
  const body = JSON.stringify(ev);
  const r = http.request({ host: '127.0.0.1', port: s.port, path: '/event', method: 'POST', headers: { Host: `127.0.0.1:${s.port}`, ...J, 'Content-Length': Buffer.byteLength(body) } }, (x) => { x.resume(); x.on('end', () => resolve(x.statusCode)); });
  r.on('error', reject); r.end(body);
});
async function withServer(root, fn, extra = {}) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0, pcJobsCheckMs: 0, now: () => clock.t, ...extra });
  try { await fn(s); } finally { await s.close(); }
}
const snapOf = async (s, headers = OWN) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
const send = async (s, root, input) => { const ev = hookEv(input, root); assert.ok(ev, `hook event: ${input.hook_event_name}`); return postEv(s, ev); };
const prompt = (text) => ({ hook_event_name: 'UserPromptSubmit', prompt: text });
const start = (id, type) => ({ hook_event_name: 'SubagentStart', agent_id: id, agent_type: type });
const stop = (id, type, msg) => ({ hook_event_name: 'SubagentStop', agent_id: id, agent_type: type, ...(msg ? { last_assistant_message: msg } : {}) });
const SECRET = 'sk-ant-LEAKTOKEN0123456789abcdefABCDEF';

test('規則: 完了して手戻り無し=8、1回=7、2回以上=5。完了していない担当は評価しない', () => {
  assert.deepEqual([0, 1, 2, 5].map(scoreOfRework), [8, 7, 5, 5]);
  const d = createAutoDerive({ now: () => T0 });
  d.note({ kind: 'prompt', ts: T0, title: '依頼', body: '依頼' });
  d.note({ kind: 'subagent_start', ts: T0, agentType: 'implementer' }, 'a1');
  assert.equal(d.evaluations(), null, '完了前は評価しない');
  d.note({ kind: 'subagent_done', ts: T0 + 180_000, agentType: 'implementer' }, 'a1', 'implementer');
  let e = d.evaluations();
  assert.equal(e.auto, true); assert.equal(e.staff[0].latest.total, 8); assert.equal(e.staff[0].auto, true);
  assert.deepEqual(e.reviews, [], '動画などの採点は自動では作らない');
  // 同じ担当を同じ依頼の中でもう一度出す = 手戻り1回 → 7、さらにもう一度 → 5
  d.note({ kind: 'subagent_start', ts: T0 + 200_000, agentType: 'implementer' }, 'a2');
  d.note({ kind: 'subagent_done', ts: T0 + 260_000, agentType: 'implementer' }, 'a2');
  e = d.evaluations(); assert.equal(e.staff[0].latest.total, 7); assert.equal(e.staff[0].diff.total, -1);
  d.note({ kind: 'subagent_start', ts: T0 + 300_000, agentType: 'implementer' }, 'a3');
  d.note({ kind: 'subagent_done', ts: T0 + 360_000, agentType: 'implementer' }, 'a3');
  e = d.evaluations(); assert.equal(e.staff[0].latest.total, 5); assert.equal(e.staff[0].low, true);
  // 新しい依頼で数え直す
  d.note({ kind: 'prompt', ts: T0 + 400_000, title: '次の依頼', body: '次の依頼' });
  d.note({ kind: 'subagent_start', ts: T0 + 401_000, agentType: 'implementer' }, 'a4');
  d.note({ kind: 'subagent_done', ts: T0 + 402_000, agentType: 'implementer' }, 'a4');
  assert.equal(d.evaluations().staff[0].latest.total, 8);
  // 同時に2つ出した(まだ完了が無い)だけでは手戻りにならない
  const p = createAutoDerive({ now: () => T0 });
  p.note({ kind: 'subagent_start', ts: T0, agentType: 'x' }, 'p1'); p.note({ kind: 'subagent_start', ts: T0 + 1000, agentType: 'x' }, 'p2');
  p.note({ kind: 'subagent_done', ts: T0 + 5000, agentType: 'x' }, 'p1'); p.note({ kind: 'subagent_done', ts: T0 + 6000, agentType: 'x' }, 'p2');
  assert.equal(p.evaluations().staff[0].latest.total, 8);
});

test('規則: 会議は2人以上が60秒以内に重なって動いたときだけ。1人・順番に動いた・61秒以上離れたものは会議にしない', () => {
  const mk = () => createAutoDerive({ now: () => T0 });
  const one = mk();
  one.note({ kind: 'subagent_start', ts: T0, agentType: 'scout' }, 'a'); one.note({ kind: 'subagent_done', ts: T0 + 1000, agentType: 'scout', reply: '調べました', replySource: 'message' }, 'a');
  assert.deepEqual(one.meetings(), [], '1人だけは会議にしない');
  const seqn = mk();
  seqn.note({ kind: 'subagent_start', ts: T0, agentType: 'scout' }, 'a'); seqn.note({ kind: 'subagent_done', ts: T0 + 1000, agentType: 'scout' }, 'a');
  seqn.note({ kind: 'subagent_start', ts: T0 + 2000, agentType: 'auditor' }, 'b'); seqn.note({ kind: 'subagent_done', ts: T0 + 3000, agentType: 'auditor' }, 'b');
  assert.deepEqual(seqn.meetings(), [], '重ならずに順番に動いたら会議にしない');
  const far = mk();
  far.note({ kind: 'subagent_start', ts: T0, agentType: 'scout' }, 'a'); far.note({ kind: 'subagent_start', ts: T0 + 61_000, agentType: 'auditor' }, 'b');
  far.note({ kind: 'subagent_done', ts: T0 + 70_000, agentType: 'scout' }, 'a'); far.note({ kind: 'subagent_done', ts: T0 + 71_000, agentType: 'auditor' }, 'b');
  assert.deepEqual(far.meetings(), [], '61秒離れた出発は会議にしない');
  const two = mk();
  two.note({ kind: 'subagent_start', ts: T0, agentType: 'scout' }, 'a'); two.note({ kind: 'subagent_start', ts: T0 + 60_000, agentType: 'auditor' }, 'b');
  assert.deepEqual(two.meetings(), [], '全員が終わるまでは出さない');
  two.note({ kind: 'subagent_done', ts: T0 + 80_000, agentType: 'scout', reply: '調査の結果です', replySource: 'message' }, 'a');
  two.note({ kind: 'subagent_done', ts: T0 + 90_000, agentType: 'auditor', reply: '', replySource: 'fixed' }, 'b');
  const m = two.meetings();
  assert.equal(m.length, 1);
  assert.equal(m[0].auto, true); assert.equal(m[0].decision, null);
  assert.deepEqual(m[0].attendees.map((a) => a.role), ['調査担当', '監査役']);
  assert.ok(m[0].attendees.every((a) => a.stance === null && a.tag === null), '立場・決まった文は付けない');
  assert.equal(m[0].attendees[0].opinion, '調査の結果です');
  assert.equal(m[0].attendees[1].opinion, '', '返事が取れなかった人の意見は空(固定文に置き換える)');
  assert.equal(roleOfType('???'), '担当');
  // 公開用: 意見・種類名は出ず、固定の文だけ
  const pub = JSON.stringify(toPublicView(m));
  assert.ok(!pub.includes('調査の結果'), pub);
  // 画面の表示用の形: 自動の印が付く
  const rows = minutesRows(m);
  assert.equal(rows[0].auto, true); assert.match(rows[0].kindLabel, /自動\(目安\)/); assert.equal(rows[0].decisionLabel, '');
});

test('壊れた入力で落ちない・上限を守る', () => {
  const d = createAutoDerive({ now: () => T0 });
  for (const bad of [null, undefined, 1, 'x', [], {}, { kind: 'subagent_start' }, { kind: 'subagent_done' }, { kind: 'subagent_start', agentType: 5, ts: 'x' }, { kind: 'prompt', body: 5 }]) {
    assert.doesNotThrow(() => d.note(bad, 'k'));
    assert.doesNotThrow(() => d.note(bad));
  }
  assert.doesNotThrow(() => { d.evaluations(); d.meetings(); d.estimates(); d.endTurn(); d.beginTurn({ predictedMin: 'x' }); d.endTurn({ fiveHour: { pct: 'a' } }); });
  for (let i = 0; i < 500; i++) { d.note({ kind: 'subagent_start', ts: T0 + i, agentType: `t${i % 30}` }, `k${i}`); d.note({ kind: 'subagent_done', ts: T0 + i + 1, agentType: `t${i % 30}` }, `k${i}`); }
  assert.ok(d.evaluations().staff.length <= 20); assert.ok(d.meetings().length <= 20);
  for (let i = 0; i < 20; i++) d.beginTurn({ ts: T0 + i });
  assert.ok(d.estimates().length <= 5);
});

test('決まり書き無し: 2人が同時に動いて終わると、★(目安)・通信簿(目安)・会議・進み具合・見積もりが出る。利用者のフォルダには何も書かない', async () => {
  const root = newRoot();
  clock.t = T0;
  await withServer(root, async (s) => {
    const first = await snapOf(s);
    assert.ok(!first.evaluations && !first.meetings, '最初は何も出ない');
    await send(s, root, prompt(`画面を直して。鍵は ${SECRET} です`));
    clock.t = T0 + 1000; await send(s, root, start('a1', 'zzimpl-agent'));
    clock.t = T0 + 5000; await send(s, root, start('a2', 'zzscout-agent'));
    // 進み具合: TodoWrite が無いので、出した担当の数と終わった数(目安)
    let sn = await snapOf(s);
    const boss = sn.members.find((m) => m.seat === 'bucho');
    assert.equal(boss.progress.basis, 'agents'); assert.equal(boss.progress.done, 0); assert.equal(boss.progress.total, 2);
    clock.t = T0 + 120_000; await send(s, root, stop('a1', 'zzimpl-agent', `画面を直しました。C:\\Users\\leakuser\\a.txt と ${SECRET} は触っていません`));
    sn = await snapOf(s);
    const b2 = sn.members.find((m) => m.seat === 'bucho');
    assert.equal(b2.progress.pct, 50); assert.equal(b2.progress.basis, 'agents');
    // 標準の表示でも「担当数の目安」の印が付く(%の元が一覧ではないと分かるように)
    const stdMid = (await snapOf(s, {})).members.find((m) => m.seat === 'bucho');
    assert.equal(stdMid.progress.basis, 'agents'); assert.equal(stdMid.progress.pct, 50);
    assert.ok(!sn.meetings, '全員が終わるまで会議は出さない');
    clock.t = T0 + 180_000; await send(s, root, stop('a2', 'zzscout-agent', '調べた結果をまとめました'));
    clock.t = T0 + 200_000; await send(s, root, { hook_event_name: 'Stop', last_assistant_message: '終わりました' });
    sn = await snapOf(s);
    // ★(目安)・通信簿(目安)
    assert.equal(sn.evaluations.auto, true);
    assert.equal(sn.evaluations.staff.length, 2);
    assert.ok(sn.evaluations.staff.every((x) => x.auto === true && x.latest.total === 8));
    assert.equal(sn.evaluations.bossReport.auto, true); assert.equal(sn.evaluations.bossReport.total, 10);
    assert.deepEqual(sn.evaluations.reviews, [], '動画採点は自動で出さない');
    const bc = bossCard(sn.evaluations); assert.equal(bc.auto, true);
    const sc = staffScore(sn.evaluations, sn.evaluations.staff.find((x) => x.seat)?.seat ?? '__none__');
    if (sc) assert.equal(sc.auto, true);
    // 会議(自動(目安)): 立場・決定は無い。意見は伏せ字
    assert.equal(sn.meetings.list.length, 1);
    const m = sn.meetings.list[0];
    assert.equal(m.auto, true); assert.equal(m.decision, null); assert.equal(m.attendees.length, 2);
    assert.ok(m.attendees.every((a) => a.stance === null));
    const txt = JSON.stringify(sn);
    for (const w of ['LEAKTOKEN', 'leakuser', dir.replaceAll('\\', '\\\\')]) assert.ok(!txt.includes(w), `画面のデータに出た: ${w}`);
    assert.ok(m.attendees[0].opinion.startsWith('画面を直しました'), m.attendees[0].opinion);
    // 見積もり: 予想は履歴が足りないので出さず、実績の分を出す
    const est = sn.estimates.find((e) => e.auto);
    assert.ok(est && est.done === true && est.predictedMin === null && est.actualMin === 3, JSON.stringify(est));
    // 判断が要るもの(SNS・週報・成果物)は勝手に出ない
    assert.deepEqual(sn.snsCounts, { pending: 0, posted: 0 });
    assert.ok(!sn.reportFeed);
    assert.equal(sn.deliverables.filter((d) => d.sns).length, 0);
    // 標準の表示(許可リスト): 意見・担当の種類名は出ない。自動の印は出る
    const std = await snapOf(s, {});
    const stdTxt = JSON.stringify(std);
    for (const w of ['画面を直しました', 'zzimpl-agent', 'zzscout-agent', 'LEAKTOKEN', 'leakuser']) assert.ok(!stdTxt.includes(w), `標準の表示に出た: ${w}`);
    assert.equal(std.evaluations.staff.length, 2); assert.equal(std.evaluations.staff[0].auto, true); assert.equal(std.evaluations.boss.auto, true);
    assert.equal(std.meetings.list[0].auto, true); assert.equal(std.meetings.list[0].decision, null);
    assert.ok(std.meetings.list[0].attendees.every((a) => a.stance === null && a.text.includes('自動の目安')));
    assert.ok(std.estimates.find((e) => e.auto));
    // 利用者のフォルダに .mimamori などを作らない
    assert.deepEqual(fs.readdirSync(root), []);
  });
});

test('1人だけでは会議にならない。★は付く', async () => {
  const root = newRoot();
  clock.t = T0;
  await withServer(root, async (s) => {
    await send(s, root, prompt('調べて'));
    await send(s, root, start('s1', 'zzscout-agent'));
    clock.t = T0 + 30_000; await send(s, root, stop('s1', 'zzscout-agent', '調べました'));
    const sn = await snapOf(s);
    assert.ok(!sn.meetings);
    assert.equal(sn.evaluations.staff.length, 1);
  });
});

test('TodoWrite があるときは今のまま(一覧の進みを優先。担当数の目安に置き換えない)', async () => {
  const root = newRoot();
  clock.t = T0;
  await withServer(root, async (s) => {
    await send(s, root, prompt('作って'));
    await send(s, root, { hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'a', status: 'completed', activeForm: 'a' }, { content: 'b', status: 'in_progress', activeForm: 'b' }, { content: 'c', status: 'pending', activeForm: 'c' }, { content: 'd', status: 'pending', activeForm: 'd' }] } });
    await send(s, root, start('a1', 'zzimpl-agent'));
    const boss = (await snapOf(s)).members.find((m) => m.seat === 'bucho');
    assert.equal(boss.progress.total, 4); assert.equal(boss.progress.done, 1); assert.ok(boss.progress.basis !== 'agents');
  });
});

test('手書きの evaluations.jsonl / meetings.jsonl があるときは、そちらだけを出す(自動の分で上書きしない)', async () => {
  const root = newRoot();
  clock.t = T0;
  fs.mkdirSync(path.join(root, '.mimamori'));
  const line = (o) => `${JSON.stringify(o)}\n`;
  fs.writeFileSync(path.join(root, '.mimamori', 'evaluations.jsonl'), line({ time: new Date(T0).toISOString(), kind: 'boss', target: '部長', scores: { 目的への貢献: 9, 判断の質: 9, 報告の正確さ: 9, 利用枠の使い方: 9 }, total: 9 }));
  fs.writeFileSync(path.join(root, '.mimamori', 'meetings.jsonl'), line({ time: new Date(T0).toISOString(), id: 'm1', kind: 'board', why: 'feature', decision: 'do', minutes: '', attendees: [{ role: '部長', tag: 'do-value', stance: 'do', opinion: '手書きの意見' }] }));
  await withServer(root, async (s) => {
    await send(s, root, prompt('やって'));
    await send(s, root, start('a1', 'zzimpl-agent')); await send(s, root, start('a2', 'zzscout-agent'));
    clock.t = T0 + 20_000;
    await send(s, root, stop('a1', 'zzimpl-agent', '終わり')); await send(s, root, stop('a2', 'zzscout-agent', '終わり'));
    const sn = await snapOf(s);
    assert.ok(!sn.evaluations.auto && sn.evaluations.bossReport.total === 9 && !sn.evaluations.bossReport.auto, '手書きの評価が優先');
    assert.equal(sn.evaluations.staff.length, 0);
    assert.deepEqual(sn.meetings.list.map((m) => m.id), ['m1']);
    assert.ok(!sn.meetings.list[0].auto);
  });
});

test('壊れた hook の入力でも落ちない(担当の識別子が無い・種類が数・終わりだけ届く)', async () => {
  const root = newRoot();
  clock.t = T0;
  await withServer(root, async (s) => {
    for (const input of [
      { hook_event_name: 'SubagentStart' }, { hook_event_name: 'SubagentStart', agent_id: 'z', agent_type: 12345 }, { hook_event_name: 'SubagentStop', agent_id: 'never-started' },
      { hook_event_name: 'SubagentStop', agent_id: 'z', last_assistant_message: { weird: true } }, { hook_event_name: 'SubagentStop' }, { hook_event_name: 'Stop' },
    ]) {
      const ev = hookEv(input, root);
      if (ev) assert.ok([200, 204, 400].includes(await postEv(s, ev)), JSON.stringify(input));
    }
    const sn = await snapOf(s);
    assert.ok(sn && Array.isArray(sn.members));
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/health`)).status, 200);
  });
});

test('遠隔(スマホ)の絞り込みは変わらない: 会議・評価の自動分も、意見・担当名・実名は載らない', { timeout: 60_000 }, async () => {
  const root = newRoot();
  clock.t = T0;
  await withServer(root, async (s) => {
    const TOKEN = 'test-token-0123456789abcdef';
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    await send(s, root, prompt('ヒミツの依頼QQQ'));
    await send(s, root, start('a1', 'zzimpl-agent')); await send(s, root, start('a2', 'zzscout-agent'));
    clock.t = T0 + 30_000;
    await send(s, root, stop('a1', 'zzimpl-agent', 'ヒミツの返事ZZZ')); await send(s, root, stop('a2', 'zzscout-agent', 'ヒミツの返事YYY'));
    const rp = s.remotePort();
    const txt = await new Promise((resolve, reject) => {
      let buf = '';
      const req = http.get({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: `office_key=${TOKEN}` } }, (res) => { res.setEncoding('utf8'); res.on('data', (c) => { buf += c; }); res.on('error', () => {}); });
      req.on('error', reject);
      setTimeout(() => { req.destroy(); resolve(buf); }, 700);
    });
    const data = JSON.parse(/^data: (.*)$/m.exec(txt.slice(txt.indexOf('event: snapshot')))[1]);
    for (const w of ['ヒミツの依頼', 'ヒミツの返事', 'zzimpl-agent', 'zzscout-agent', dir.replaceAll('\\', '\\\\')]) assert.ok(!txt.includes(w), `遠隔に出た: ${w}`);
    assert.ok(!('estimates' in data), '遠隔に見積もりは載らない(従来どおり)');
    if (data.meetings) assert.ok(data.meetings.list.every((m) => m.attendees.every((a) => a.stance === null && !('opinion' in a))));
  }, { remoteAllowed: true });
});
