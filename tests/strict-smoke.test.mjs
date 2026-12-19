// 本番と同じ strict(宣言・cwd・transcript が無いイベントは 400)の起動で、起動テストと実際の hook のイベントが通ることを確かめる。
// 「テストは緩い起動、本番は strict」の食い違いで CI だけが落ちるのを防ぐ。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';
import { claudeDirName } from '../lib/projects.mjs';

const toolsDir = fileURLToPath(new URL('../tools/', import.meta.url));
const hookPath = fileURLToPath(new URL('../office-hook.mjs', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-strict-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test('ci-smoke(本番と同じ strict の起動)が全項目 OK になる', { timeout: 120_000 }, async () => {
  const port = await freePort();
  const r = spawnSync(process.execPath, [path.join(toolsDir, 'ci-smoke.mjs'), '--port', String(port)], { encoding: 'utf8', timeout: 100_000, windowsHide: true });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /ci-smoke: すべて OK/);
});

function runNode(args, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function runHook(stdin, port, extraArgs = []) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [hookPath, ...extraArgs], { env: { ...process.env, OFFICE_PORT: String(port), OFFICE_NO_BROWSER: '1' }, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    p.on('close', (code) => resolve(code));
    p.stdin.end(stdin);
  });
}

test('実際の hook の入力(cwd と transcript_path つき)が strict のサーバーで受け付けられる', { timeout: 60_000 }, async () => {
  const allowedRoot = path.join(tmp, 'claude-projects');
  const cwd = path.join(tmp, 'work', 'strict-proj');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const seg = path.join(allowedRoot, claudeDirName(cwd));
  fs.mkdirSync(seg, { recursive: true });
  const transcript = path.join(seg, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const projectsDir = path.join(tmp, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, dataDir: path.join(tmp, 'data'), projectsDir, openMinIntervalMs: 0 });
  try {
    const own = { Cookie: 'mimamori_view=own' };
    const ids = async () => JSON.parse((await raw(s.port, '/projects', { headers: own })).text).map((f) => f.id);
    const before = new Set(await ids());
    const base = { session_id: 'sess-1', transcript_path: transcript, cwd, permission_mode: 'default' };
    const inputs = [
      { ...base, hook_event_name: 'SessionStart', source: 'startup' },
      { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'テスト依頼' },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(cwd, 'a.md') } },
      { ...base, hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'implementer' },
      { ...base, hook_event_name: 'Stop' },
    ];
    for (const i of inputs) assert.equal(await runHook(JSON.stringify(i), s.port), 0);
    // hook は結果を返さないので、フロアが増え、SSE に中身が届いたことで受け付けられたと判断する
    const added = (await ids()).filter((id) => !before.has(id));
    assert.equal(added.length, 1, 'フロアが1つ自動で増える');
    // 本物の hook は、重いと 500ms で送信をあきらめる(作業を止めないための決まり)。負荷の高い実行では依頼が落ちるので、届くまで依頼だけ送り直す(最大3回)
    const firstBlock = async () => {
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${s.port}/events?floor=${encodeURIComponent(added[0])}`, { signal: ac.signal, headers: own });
      const reader = res.body.getReader();
      let buf = '';
      const dec = new TextDecoder();
      while (!buf.includes('\n\n')) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); }
      ac.abort();
      return buf;
    };
    let buf = await firstBlock();
    for (let k = 0; k < 3 && !/テスト依頼|社長の指示/.test(buf); k++) { await runHook(JSON.stringify(inputs[1]), s.port); buf = await firstBlock(); }
    assert.match(buf, /テスト依頼|社長の指示/, 'hook のイベントがフロアに届く');
    // 受け付けのしるし: 同じ形のイベントを直接送ると 2xx
    const direct = await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), kind: 'tool', text: 'x', agentId: null, agentType: null, cwd, transcriptPath: transcript }) });
    assert.ok(direct.status < 300, String(direct.status));
    // cwd の無いイベントは strict では 400(サーバーの決まりは緩めない)
    const bare = await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), kind: 'tool', text: 'x' }) });
    assert.equal(bare.status, 400);
  } finally { await s.close(); }
});

test('send-demo-events(--keep)と --scenario rush が strict のサーバーで 400 にならない', { timeout: 90_000 }, async () => {
  const projectsDir = path.join(tmp, 'projects2');
  fs.mkdirSync(projectsDir, { recursive: true });
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot: path.join(tmp, 'claude2'), dataDir: path.join(tmp, 'data2'), projectsDir, openMinIntervalMs: 0 });
  try {
    const env = { ...process.env, OFFICE_PORT: String(s.port), DEMO_INTERVAL_MS: '1', DEMO_SPEED: '200' };
    delete env.OFFICE_DEMO_CWD;
    for (const args of [['--keep'], ['--scenario', 'rush']]) {
      // サーバーはこのプロセス内にあるので、同期で待つと応答できず止まる。非同期で待つ
      const r = await runNode([path.join(toolsDir, 'send-demo-events.mjs'), ...args], env);
      assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout.slice(-400)}\n${r.stderr}`);
      assert.doesNotMatch(r.stdout, / 400 /);
    }
  } finally { await s.close(); }
});
