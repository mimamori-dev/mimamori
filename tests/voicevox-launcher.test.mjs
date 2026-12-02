import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { startServer } from '../office-server.mjs';
import { findEngineExe, createVoicevoxLauncher } from '../lib/voicevox-launcher.mjs';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-vv-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
async function until(fn, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(150); } return false; }

// 偽のエンジン: 本物のプロセスは起動せず、起動(spawnFn)されたら /version だけ答えるサーバーを同じプロセス内で立てる
const fakeSpawn = () => {
  const servers = [];
  const spawnFn = (_file, args) => {
    const port = Number(args[args.indexOf('--port') + 1]);
    const c = new EventEmitter();
    const srv = http.createServer((q, r) => { r.end('"0.0.0"'); });
    srv.listen(port, '127.0.0.1');
    servers.push(srv);
    c.kill = () => { srv.closeAllConnections(); srv.close(); c.emit('exit'); };
    return c;
  };
  return { spawnFn, closeAll: () => servers.forEach((x) => { x.closeAllConnections(); x.close(); }) };
};

test('findEngineExe: 決まった場所と OFFICE_VOICEVOX_EXE だけから探す。相対パス・無い場所は見つからない', () => {
  const d = mk();
  try {
    const exe = path.join(d, 'voicevox_engine', 'windows-cpu', 'run.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    assert.equal(findEngineExe({ env: { LOCALAPPDATA: d }, platform: 'win32' }), exe);
    assert.equal(findEngineExe({ env: { LOCALAPPDATA: path.join(d, 'none') }, platform: 'win32' }), null);
    assert.equal(findEngineExe({ env: { LOCALAPPDATA: d }, platform: 'linux' }), null); // Windows 以外は環境変数だけ
    assert.equal(findEngineExe({ env: { OFFICE_VOICEVOX_EXE: exe }, platform: 'linux' }), exe);
    assert.equal(findEngineExe({ env: { OFFICE_VOICEVOX_EXE: 'run.exe', LOCALAPPDATA: d }, platform: 'win32' }), null); // 相対パスは使わない(指定があれば、それだけを見る)
    assert.equal(findEngineExe({ env: { OFFICE_VOICEVOX_EXE: path.join(d, 'nope.exe') }, platform: 'win32' }), null);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('createVoicevoxLauncher: 宛先は同じPC(127.0.0.1)だけ', () => {
  assert.throws(() => createVoicevoxLauncher({ baseUrl: 'http://example.com:50021' }));
  createVoicevoxLauncher({ baseUrl: 'http://127.0.0.1:50021' });
});

test('起動 → 動いている(このツールが起動した)→ 停止。見つからない・二重起動・他の手段で起動したものは止めない', async () => {
  const d = mk();
  const port = await freePort();
  const fake = fakeSpawn();
  const notFound = createVoicevoxLauncher({ baseUrl: `http://127.0.0.1:${port}`, exe: null });
  assert.deepEqual(await notFound.start(), { ok: false, state: 'not-found' });
  assert.equal((await notFound.status()).available, false);

  const l = createVoicevoxLauncher({ baseUrl: `http://127.0.0.1:${port}`, exe: path.join(d, 'fake-run.exe'), spawnFn: fake.spawnFn });
  try {
    assert.deepEqual(await l.stop(), { ok: false, state: 'not-running' });
    const s0 = await l.status();
    assert.equal(s0.running, false);
    assert.equal(s0.available, true);
    const r = await l.start();
    assert.equal(r.ok, true);
    const again = await l.start(); // 二重に起動しない(起動中か、すでに動いている)
    assert.ok(again.ok && ['starting', 'running'].includes(again.state));
    assert.ok(await until(async () => (await l.status()).running), '応答するまで待つ');
    const s1 = await l.status();
    assert.equal(s1.managed, true);
    assert.equal(JSON.stringify(s1).includes(d), false); // パスを返さない
    assert.deepEqual(await l.stop(), { ok: true, state: 'stopped' });
    assert.ok(await until(async () => !(await l.status()).running), '止まるまで待つ');
    assert.equal((await l.status()).managed, false);
  } finally { l.dispose(); fake.closeAll(); fs.rmSync(d, { recursive: true, force: true }); }

  // ほかの手段で動いているエンジンは、止めない
  const port2 = await freePort();
  const other = http.createServer((q, r) => r.end('"0.0.0"'));
  await new Promise((r) => other.listen(port2, '127.0.0.1', r));
  const l2 = createVoicevoxLauncher({ baseUrl: `http://127.0.0.1:${port2}`, exe: process.execPath, args: ['-e', ''], spawnFn: () => { throw new Error('起動してはいけない'); } });
  try {
    assert.deepEqual(await l2.start(), { ok: true, state: 'running' }); // すでに動いている → 何も起動しない
    assert.deepEqual(await l2.stop(), { ok: false, state: 'not-managed' });
    assert.equal((await l2.status()).running, true);
  } finally { await new Promise((r) => other.close(r)); }
});

test('/voicevox の経路: 状態・起動・停止は同一オリジンの画面だけ。他サイトは 403、メソッド違いは 405。閉じるとき dispose する', async () => {
  const dataDir = mk();
  const calls = [];
  const stub = {
    status: async () => ({ available: true, running: false, managed: false, starting: false }),
    start: async () => { calls.push('start'); return { ok: true, state: 'starting' }; },
    stop: async () => { calls.push('stop'); return { ok: false, state: 'not-running' }; },
    dispose: () => calls.push('dispose'),
  };
  const s = await startServer({ port: 0, rootsFile: null, voicevoxLauncher: stub, snsFile: path.join(dataDir, 's.json'), estimatesFile: path.join(dataDir, 'e.jsonl') });
  const url = (p) => `http://127.0.0.1:${s.port}${p}`;
  try {
    const st = await fetch(url('/voicevox'));
    assert.equal(st.status, 200);
    assert.deepEqual((await st.json()).status, { available: true, running: false, managed: false, starting: false });
    const go = await fetch(url('/voicevox/start'), { method: 'POST' });
    assert.equal(go.status, 200);
    assert.equal((await go.json()).state, 'starting');
    assert.equal((await fetch(url('/voicevox/stop'), { method: 'POST' })).status, 200);
    assert.deepEqual(calls, ['start', 'stop']);
    // 他サイトから(Origin 違い)は動かさない
    for (const [p, m] of [['/voicevox', 'GET'], ['/voicevox/start', 'POST'], ['/voicevox/stop', 'POST']]) {
      assert.equal((await fetch(url(p), { method: m, headers: { Origin: 'http://evil.example' } })).status, 403);
    }
    assert.deepEqual(calls, ['start', 'stop']); // 拒否された要求では呼ばれていない
    assert.equal((await fetch(url('/voicevox/start'))).status, 405); // GET で起動しない
    assert.equal((await fetch(url('/voicevox'), { method: 'POST' })).status, 405);
  } finally { await s.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  assert.equal(calls.at(-1), 'dispose');
});
