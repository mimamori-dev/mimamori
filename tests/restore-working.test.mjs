// 入れ替え前の確認(12/19・ライブで立ち上げ直しのたびに全階が「見守り」に戻った件の再発防止)。
// 本物の office-hook.mjs を node で起動して合図を流し、(1)作業中の社員が正しい階に出る (2)サーバーを立ち上げ直しても戻る (3)古い・壊れた記録は無視して起動する、を確かめる。
// 実行: node --max-old-space-size=2048 --test tests/restore-working.test.mjs
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';
import { claudeDirName } from '../lib/projects.mjs';

const hookPath = fileURLToPath(new URL('../office-hook.mjs', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-working-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const OWN = { Cookie: 'mimamori_view=own' };

const mkWork = (dir, name) => {
  const cwd = path.join(dir, 'work', name);
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const seg = path.join(dir, 'claude', claudeDirName(cwd));
  fs.mkdirSync(seg, { recursive: true });
  const transcript = path.join(seg, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  return { cwd, transcript, name };
};
const boot = (dir) => {
  const projectsDir = path.join(dir, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  return startTestServer({ port: 0, strictFloors: true, allowedRoot: path.join(dir, 'claude'), projectsDir, dataDir: path.join(dir, 'data'), openMinIntervalMs: 0 });
};
// 本物の hook(標準入力に JSON)。送信が取りこぼされたら、効果が見えるまで呼び直す側(sendUntil)で再送する
const runHook = (input, port) => new Promise((resolve) => {
  const p = spawn(process.execPath, [hookPath], { env: { ...process.env, OFFICE_PORT: String(port), OFFICE_NO_BROWSER: '1' }, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  p.on('close', (code) => resolve(code));
  p.stdin.end(JSON.stringify(input));
});
const floorsOf = async (s) => JSON.parse((await raw(s.port, '/building', { headers: OWN })).text).floors;
const floorByName = async (s, name) => (await floorsOf(s)).find((f) => f.name === name || f.folderName === name);
async function until(fn, tries = 8) { let r; for (let i = 0; i < tries; i++) { r = await fn(); if (r) return r; await new Promise((x) => setTimeout(x, 300)); } return r; }

// 席ごとの状態を、自分用の SSE の最初の1通(snapshot)から読む
async function seatsOf(s, floorKey) {
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${s.port}/events?floor=${encodeURIComponent(floorKey)}`, { signal: ac.signal, headers: OWN });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (!buf.includes('\n\n')) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); }
  ac.abort();
  const data = /^data: (.*)$/m.exec(buf)?.[1];
  const snap = data ? JSON.parse(data) : {};
  return snap.members ?? [];
}
const working = (seats) => seats.filter((x) => x.status === 'working').map((x) => x.seat ?? x.type).sort();

test('本物の hook の合図で、作業中の社員が正しい階に出て、立ち上げ直しのあとも(合図なしで)戻る', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'a-'));
  const A = mkWork(dir, 'proj-alpha');
  const B = mkWork(dir, 'proj-beta');
  const base = (w) => ({ session_id: `s-${w.name}`, transcript_path: w.transcript, cwd: w.cwd, permission_mode: 'default' });
  let beforeA; let beforeB;
  const s1 = await boot(dir);
  try {
    // A 階: 実装担当が1人動く。B 階: 部長だけが動く
    const inputsA = [
      { ...base(A), hook_event_name: 'SessionStart', source: 'startup' },
      { ...base(A), hook_event_name: 'UserPromptSubmit', prompt: '実装してください' },
      { ...base(A), hook_event_name: 'SubagentStart', agent_id: 'ag-a1', agent_type: 'implementer' },
      { ...base(A), hook_event_name: 'PreToolUse', agent_id: 'ag-a1', agent_type: 'implementer', tool_name: 'Edit', tool_input: { file_path: path.join(A.cwd, 'x.mjs') } },
    ];
    const inputsB = [
      { ...base(B), hook_event_name: 'SessionStart', source: 'startup' },
      { ...base(B), hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(B.cwd, 'y.md') } },
    ];
    for (const i of [...inputsA, ...inputsB]) assert.equal(await runHook(i, s1.port), 0);
    // 取りこぼし(重い実行での打ち切り)に備え、各階が作業中になるまで、最後の合図を送り直す
    for (const [w, ins] of [[A, inputsA], [B, inputsB]]) {
      for (let k = 0; k < 4; k++) {
        const f = await floorByName(s1, w.name);
        if (f && f.status === 'working') break;
        await runHook(ins[ins.length - 1], s1.port);
        await new Promise((x) => setTimeout(x, 300));
      }
    }
    const fa = await until(async () => { const f = await floorByName(s1, A.name); return f?.status === 'working' ? f : null; });
    const fb = await until(async () => { const f = await floorByName(s1, B.name); return f?.status === 'working' ? f : null; });
    assert.ok(fa, 'A 階が作業中で出る');
    assert.ok(fb, 'B 階が作業中で出る');
    assert.notEqual(fa.key, fb.key, '別々の階');
    beforeA = working(await seatsOf(s1, fa.key));
    beforeB = working(await seatsOf(s1, fb.key));
    assert.ok(beforeA.some((x) => x !== 'bucho'), `A 階で担当(部長以外)が作業中(実際: ${beforeA})`);
    assert.deepEqual(beforeB.filter((x) => x !== 'bucho'), [], 'B 階には A 階の担当は出ない(階が混ざらない)');
    // 記録の書き込み(間引き 2 秒)を待つ
    const rec = path.join(dir, 'data', 'recent-events');
    assert.ok(await until(() => fs.existsSync(rec) && fs.readdirSync(rec).filter((n) => n.endsWith('.json')).length >= 2, 20), '最近の合図が data に保存される');
  } finally { await s1.close(); }
  // 立ち上げ直し: 合図は1つも流さない
  const s2 = await boot(dir);
  try {
    const fa = await floorByName(s2, A.name);
    const fb = await floorByName(s2, B.name);
    assert.equal(fa?.status, 'working', '立ち上げ直しのあとも A 階は作業中');
    assert.equal(fb?.status, 'working', '立ち上げ直しのあとも B 階は作業中');
    assert.deepEqual(working(await seatsOf(s2, fa.key)), beforeA, 'A 階の作業中の社員が同じ');
    assert.deepEqual(working(await seatsOf(s2, fb.key)), beforeB, 'B 階の作業中の社員が同じ');
    // Stop が来れば、ふつうに休みへ戻る(復元した状態が張り付かない)
    // 担当が動いている間は部長の Stop だけでは休みに戻らない決まり。復元した担当の SubagentStop(agent_id が一致)でも戻る=対応が復元できている証拠
    for (let k = 0; k < 4; k++) { await runHook({ ...base(A), hook_event_name: 'SubagentStop', agent_id: 'ag-a1', agent_type: 'implementer' }, s2.port); await runHook({ ...base(A), hook_event_name: 'Stop' }, s2.port); if ((await floorByName(s2, A.name)).status !== 'working') break; await new Promise((x) => setTimeout(x, 300)); }
    assert.notEqual((await floorByName(s2, A.name)).status, 'working', 'Stop のあとは休みへ戻る');
  } finally { await s2.close(); }
});

test('10分より古い合図・壊れた記録・形の違う記録は無視し、起動は止まらない', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'b-'));
  const W = mkWork(dir, 'proj-old');
  const s1 = await boot(dir);
  let key;
  try {
    await runHook({ session_id: 's', transcript_path: W.transcript, cwd: W.cwd, hook_event_name: 'UserPromptSubmit', prompt: 'はじめ' }, s1.port);
    key = (await until(() => floorByName(s1, W.name)))?.key;
    assert.ok(key);
  } finally { await s1.close(); }
  const rec = path.join(dir, 'data', 'recent-events');
  fs.mkdirSync(rec, { recursive: true });
  const files = fs.readdirSync(rec);
  const file = path.join(rec, files[0] ?? 'x.json');
  const old = Date.now() - 11 * 60 * 1000;
  for (const body of [
    JSON.stringify({ v: 1, events: [{ ts: old, kind: 'tool', agentId: null, agentType: null, text: 'Edit', title: 'x' }] }),
    '{壊れた',
    JSON.stringify({ v: 1, events: 'なし' }),
    JSON.stringify({ v: 1, events: [null, 3, { kind: 'tool' }, { ts: 'x', kind: 'tool' }] }),
  ]) {
    fs.writeFileSync(file, body);
    const s = await boot(dir);
    try {
      const f = await floorByName(s, W.name);
      assert.ok(f, '階は出る(起動は止まらない)');
      assert.notEqual(f.status, 'working', '古い・壊れた記録からは作業中にならない');
    } finally { await s.close(); }
  }
});
