import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw, openSse } from './helpers.mjs';
import { clipRedacted, redactText } from '../lib/redact.mjs';
import { shorten, clipInstruction, clipListText, promptText } from '../lib/describe.mjs';

// 長い指示の切れ目に鍵の頭(sk-ant など)がくる形。切ってから伏せると、残った頭が鍵と判定されず画面に出ていた。
// 値はすべて架空。鍵の形は実行時に組み立てる
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak9-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const KEY = `${'sk'}-ant-api03-FAKEFAKEFAKE0123456789`;
const HEADS = ['sk-', 'sk-a', 'sk-an', 'sk-ant', 'sk-ant-', 'sk-ant-a', 'ghp_', 'ghp_F', 'github_', 'github_pat', 'github_pat_', 'github_pat_A', 'xoxb-', 'glpat-', 'npm_', 'pypi-'];
// 切れ目(n 字)の直前に鍵の頭が並ぶ文。頭の長さぶん手前から鍵を始める
const cutAt = (n, key = KEY, head = 6) => `${'あ'.repeat(n - head)}${key}${'い'.repeat(20)}`;
const LEFT = /sk-ant|sk-(?:\s|$|…)|ghp_|github_pat/;

test('切り詰め: 切れ目に鍵の頭が来ても残らない(共通関数)', () => {
  for (const n of [24, 30, 40, 100, 300]) {
    for (const [key, head] of [[KEY, 6], [`${'ghp'}_FAKEFAKEFAKEFAKE0123`, 4], [`${'github'}_pat_FAKEFAKEFAKEFAKE0123`, 11]]) {
      const text = cutAt(n, key, head);
      for (const out of [clipInstruction(text), clipListText(text), shorten(text, n), clipRedacted(text, n), promptText(text)]) {
        assert.ok(!LEFT.test(out), `n=${n}: ${out.slice(-20)}`);
      }
      assert.ok(!LEFT.test(clipInstruction(text).slice(-12)), 'clipInstruction の末尾');
    }
  }
  // 切った末尾に頭だけが残る形は、単体でも伏せる(切った後のもう一度の伏せ)
  for (const h of HEADS) {
    assert.ok(!LEFT.test(redactText(`前 ${h}`)), `末尾の ${h}`);
    assert.ok(!LEFT.test(redactText(`前 ${h}…`)), `末尾の ${h}…`);
  }
  // 巻き込まない: 普通の語・文中の語はそのまま。冪等
  assert.equal(redactText('desk- ask- task-list'), 'desk- ask- task-list');
  assert.equal(redactText('sk-learn の使い方'), 'sk-learn の使い方');
  const once = clipRedacted(cutAt(24), KEY, 6);
  assert.equal(redactText(once), once);
});

test('切り詰め: 長い指示を /instruction → /instruction/next で渡しても、SSE の prompt と snapshot.instruction に鍵の頭が出ない', { timeout: 30_000 }, async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  const sse = await openSse(s);
  try {
    await sse.snapshot();
    const seen = [];
    for (const n of [24, 30, 40, 100, 300]) {
      const text = cutAt(n);
      const p = await raw(s.port, '/instruction', { method: 'POST', headers: J, body: JSON.stringify({ text }) });
      assert.ok(p.status === 202, `POST ${p.status}`);
      const got = await raw(s.port, '/instruction/next?wait=1');
      assert.equal(got.status, 200);
      const o = await sse.office((x) => x.event.kind === 'prompt');
      seen.push(o.event, o.snapshot);
      const sse2 = await openSse(s);
      try { seen.push(await sse2.snapshot()); } finally { sse2.close(); }
    }
    const prompts = seen.filter((e) => e.kind === 'prompt');
    assert.equal(prompts.length, 5);
    for (const e of prompts) for (const f of [e.body, e.title, e.text]) assert.ok(!LEFT.test(String(f)), `prompt: ${String(f).slice(-20)}`);
    const snaps = seen.filter((e) => e.kind !== 'prompt');
    assert.equal(snaps.length, 10, 'prompt と同梱の snapshot、接続直後の snapshot');
    for (const snap of snaps) {
      assert.ok(!LEFT.test(snap.instruction?.text ?? ''), 'snapshot.instruction.text');
      for (const i of snap.instructions ?? []) assert.ok(!LEFT.test(i.text), 'snapshot.instructions[].text');
      assert.ok(!LEFT.test(JSON.stringify(snap)), 'snapshot 全体');
    }
    assert.ok(snaps.at(-1).instruction?.text.length > 0, '指示の本文は(伏せ字つきで)残る');
  } finally { sse.close(); await s.close(); }
});
