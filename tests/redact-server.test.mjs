import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, OWN } from './helpers.mjs';

// 出口(SSE の snapshot / office、/projects、画面用の redact.mjs)が伏せ字を通ることの確認。値は架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-redact-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ev = (kind, o = {}) => ({ ts: 1, kind, agentId: null, agentType: null, text: '', transcriptPath: null, agentTranscriptPath: null, ...o });
const post = (s, body) => fetch(`http://127.0.0.1:${s.port}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('SSE の出口: パス・コマンド・メール・内部タグ・認証情報が伏せられて画面に届く', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  const sse = await openSse(s);
  const own = await openSse(s, { headers: OWN });
  try {
    await sse.snapshot(); await own.snapshot();
    await post(s, ev('tool', { text: 'コマンド実行: git push origin main', toolName: 'Bash', toolArg: 'git push origin main' }));
    const o = await sse.office((d) => d.event.kind === 'tool');
    const dump = JSON.stringify(o);
    // 標準の表示(許可リスト): 通知の本文は空、活動ログは決まった型の文だけ
    assert.equal(o.event.text, '');
    assert.equal(o.event.toolArg, undefined);
    assert.equal(o.event.toolKind, 'run');
    assert.equal(o.snapshot.activity.at(-1).text, 'コマンドを実行しました');
    // 自分用の表示でも、伏せ字(保険)でコマンドは種別だけ
    const oo = await own.office((d) => d.event.kind === 'tool');
    assert.equal(oo.event.text, 'コマンド実行(git)');
    assert.equal(oo.event.toolArg, 'コマンド(git)');
    assert.equal(oo.snapshot.activity.at(-1).text, 'Bash(git)');
    assert.ok(!JSON.stringify(oo).includes('origin main'));
    assert.ok(!dump.includes('origin main'), dump);

    await post(s, ev('prompt', { text: 'C:\\Users\\example\\work\\a.txt を見て x@example.com へ', title: '<task-notification>内部の中身</task-notification>', body: 'API_KEY=abcdef123456' }));
    const p = await sse.office((d) => d.event.kind === 'prompt');
    const all = JSON.stringify(p);
    assert.ok(!/\/work|a\.txt/.test(all), all);
    assert.ok(!/Users|abcdef|内部の中身|x@example/.test(all), all);
  } finally { sse.close(); own.close(); await s.close(); }
});

test('/shared/redact.mjs は lib/redact.mjs と同じ内容を配る(二重実装しない)', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}/shared/redact.mjs`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
    assert.equal(await r.text(), fs.readFileSync(new URL('../lib/redact.mjs', import.meta.url), 'utf8'));
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/shared/other.mjs`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/shared/redact.mjs/x`)).status, 404);
  } finally { await s.close(); }
});

test('標準の表示はプロジェクト名が「プロジェクトA」等になり、識別子は変わらない。自分用の表示(Cookie)では名前をそのまま出す。maskNames は自分用の表示を許さない', async () => {
  const off = await startTestServer({ port: 0, allowedRoot: dir });
  const on = await startTestServer({ port: 0, allowedRoot: dir, maskNames: true });
  try {
    const std = await (await fetch(`http://127.0.0.1:${off.port}/projects`)).json();
    assert.ok(std.every((p) => /^プロジェクト[A-Z]$/.test(p.name)), JSON.stringify(std));
    const plain = await (await fetch(`http://127.0.0.1:${off.port}/projects`, { headers: { Cookie: 'mimamori_view=own' } })).json();
    const lockedOwn = await (await fetch(`http://127.0.0.1:${on.port}/projects`, { headers: { Cookie: 'mimamori_view=own' } })).json();
    assert.ok(lockedOwn.every((p) => /^プロジェクト[A-Z]$/.test(p.name)), 'maskNames では自分用の表示にならない');
    const masked = await (await fetch(`http://127.0.0.1:${on.port}/projects`)).json();
    assert.ok(plain.length >= 1);
    // 標準の表示の ID は鍵つきの別名(名前を含みうるため)。同じ並びで、demo 以外は本物の ID と別
    assert.equal(std.length, plain.length);
    std.forEach((p, i) => { if (plain[i].id === 'demo') assert.equal(p.id, 'demo'); else { assert.match(p.id, /^project-[0-9a-f]{10}$/); assert.notEqual(p.id, plain[i].id); } });
    assert.equal(masked.length, plain.length);
    assert.ok(masked.every((p) => /^プロジェクト[A-Z]$/.test(p.name)), JSON.stringify(masked));
    assert.ok(plain.every((p) => !/^プロジェクト[A-Z]$/.test(p.name)), JSON.stringify(plain));
  } finally { await off.close(); await on.close(); }
});
