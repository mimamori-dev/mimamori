import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, raw } from './helpers.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'ensure-waiter.mjs');

// ensure-waiter を実行し、標準出力と終了コードを返す
function run(port, stdin) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [script], { env: { ...process.env, OFFICE_PORT: String(port) }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    const guard = setTimeout(() => c.kill(), 20000); // 固まっても全体を止めない
    c.on('close', (code) => { clearTimeout(guard); resolve({ out, code }); });
    c.stdin.end(stdin);
  });
}
const hookJson = (o = {}) => JSON.stringify({ hook_event_name: 'Stop', ...o });

test('/instruction/status は listening だけを返す(待ち受けなし→false、待ち受け中→true)', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    const a = await raw(s.port, '/instruction/status');
    assert.equal(a.status, 200);
    assert.deepEqual(JSON.parse(a.text), { listening: false });
    const waiting = raw(s.port, '/instruction/next?wait=1');
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(JSON.parse((await raw(s.port, '/instruction/status')).text), { listening: true });
    await waiting;
  } finally { await s.close(); }
});

test('/instruction/status は別サイト(Origin)・別Hostからは 403', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    assert.equal((await raw(s.port, '/instruction/status', { headers: { Origin: 'http://evil.example' } })).status, 403);
    assert.equal((await raw(s.port, '/instruction/status', { headers: { Host: 'evil.example' } })).status, 403);
  } finally { await s.close(); }
});

test('ensure-waiter: 止まっていれば block、待ち受け中・stop_hook_active なら何も出さない', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    const stopped = await run(s.port, hookJson());
    assert.equal(stopped.code, 0);
    assert.equal(JSON.parse(stopped.out).decision, 'block');
    assert.match(JSON.parse(stopped.out).reason, /wait-instruction/);
    const loop = await run(s.port, hookJson({ stop_hook_active: true }));
    assert.deepEqual(loop, { out: '', code: 0 });
    const waiting = raw(s.port, '/instruction/next?wait=2');
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(await run(s.port, hookJson()), { out: '', code: 0 });
    await waiting;
  } finally { await s.close(); }
});

test('ensure-waiter: 標準入力が壊れていても(stop_hook_active でない扱いで)動く', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    const r = await run(s.port, 'not json');
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).decision, 'block');
  } finally { await s.close(); }
});

test('ensure-waiter: サーバーに繋がらない・応答しない・想定外の応答なら何も出さず終了コード 0', async () => {
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const deadPort = dead.address().port; await new Promise((r) => dead.close(r));
  assert.deepEqual(await run(deadPort, hookJson()), { out: '', code: 0 });
  const hang = http.createServer(() => {}); await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const odd = http.createServer((q, res) => { res.end('{"listening":"no"}'); }); await new Promise((r) => odd.listen(0, '127.0.0.1', r));
  try {
    const t0 = Date.now();
    assert.deepEqual(await run(hang.address().port, hookJson()), { out: '', code: 0 });
    assert.ok(Date.now() - t0 < 8000);
    assert.deepEqual(await run(odd.address().port, hookJson()), { out: '', code: 0 });
  } finally { hang.closeAllConnections(); hang.close(); odd.close(); }
});
