// CR2-7(生の session_id が画面・履歴に出ない)と CR2-6(化けだけの通知で席が working にならない)を、サーバーまで通して直接確かめる補強試験。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHookEvent } from '../lib/hook-payload.mjs';
import { startTestServer, raw as rawStd, openSse as openSseStd, OWN } from './helpers.mjs';

const openSse = (s) => openSseStd(s, { headers: OWN });
const post = (s, body) => rawStd(s.port, '/event', { method: 'POST', headers: { ...OWN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-cr2-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const s = await startTestServer({ port: 0, allowedRoot: dir, dataDir });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await s.close(); } };
  try { await fn(s, dataDir, close); } finally { await close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const readAll = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).map((f) => { const p = path.join(d, String(f)); return fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : ''; }).join('\n') : '');

test('CR2-7: 既知の session_id を SessionStart で流しても、SSE と recent-events に生の文字列が出ない', async () => {
  const SID = 'sess-RAW-ID-0123456789-abcdef';
  await withServer(async (s, dataDir, close) => {
    const sse = await openSse(s);
    const seen = [await sse.snapshot()];
    const body = buildHookEvent({ hook_event_name: 'SessionStart', session_id: SID, source: 'startup' }, { now: Date.now() });
    assert.ok(body, 'hook の本体ができる');
    assert.ok(!JSON.stringify(body).includes(SID), '送る本体にも生の ID が無い');
    assert.equal((await post(s, body)).status, 204);
    const o = await Promise.race([sse.office(() => true), new Promise((r) => setTimeout(() => r(null), 2000))]);
    if (o) seen.push(o);
    assert.ok(o, '画面向けのイベントが出た(空なら確かめにならない)');
    sse.close();
    await close(); // 閉じるときに recent-events を書き出す
    const files = readAll(path.join(dataDir, 'recent-events'));
    assert.ok(files.length > 0, 'recent-events に合図が保存された(空なら確かめにならない)');
    assert.ok(!files.includes(SID), 'recent-events に生の ID が無い');
    assert.ok(seen.length > 0, 'SSE を受け取れた');
    assert.ok(!JSON.stringify(seen).includes(SID), 'SSE に生の ID が無い');
  });
});

test('CR2-6: U+FFFD だけの通知を送っても、次の snapshot で席は working にならない', async () => {
  await withServer(async (s) => {
    const base = { ts: Date.now(), agentId: null, agentType: null, toolName: 'Read', toolArg: 'a.md' };
    for (const kind of ['say', 'waiting', 'ask']) {
      const r = await post(s, { ...base, kind, text: '\uFFFD\uFFFD\uFFFD' });
      assert.notEqual(r.status, 204, `${kind}: 化けだけは受けない`);
    }
    const sse = await openSse(s);
    const sn = await sse.snapshot();
    sse.close();
    const working = (sn.members ?? []).filter((m) => m.status === 'working');
    assert.equal(working.length, 0, JSON.stringify(working.map((m) => m.seat)));
    assert.ok(!JSON.stringify(sn.log ?? []).includes('\uFFFD'));
  });
});
