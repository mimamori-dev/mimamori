import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw, openSse } from './helpers.mjs';
import { clipRedacted, redactText, redactOutput } from '../lib/redact.mjs';
import { shorten, clipInstruction, clipListText, promptText, stopText } from '../lib/describe.mjs';

// 切り詰めた文にファイルの中身(コード)の頭が残る形(「ファイルの中身 def secr…」)。値はすべて架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak10-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const BODY = 'ファイルの中身 def secretbody_fn(): return 1';
const LEFT = /def\s|secr|function\s|=>/;
// 切れ目(n 字)が「def secr」の直後にくる文
const cutAt = (n, head = 'ファイルの中身 def secr'.length) => `${'あ'.repeat(n - head)}${BODY}${'い'.repeat(20)}`;

test('切り詰め: ファイルの中身の頭は、切れ目に来てもコロン無しで伏せる(共通関数)', () => {
  for (const n of [16, 24, 30, 100, 300]) {
    const text = cutAt(n);
    for (const out of [clipInstruction(text), clipListText(text), shorten(text, n), clipRedacted(text, n), promptText(text), stopText(text), redactText(shorten(text, n)), redactOutput(stopText(text))]) {
      assert.ok(!LEFT.test(out), `n=${n}: ${out.slice(-24)}`);
    }
  }
  for (const w of ['def', 'function', 'class', 'import', 'return', 'const', 'let', 'var', '=>', '{']) {
    for (const h of ['ファイルの中身', 'ファイル内容', '本文', '中身']) assert.ok(!/secr/.test(redactText(`『${h} ${w} secr…』`)), `${h} ${w}`);
  }
  // 巻き込まない: 普通の文はそのまま。冪等
  assert.equal(redactText('本文を読みました'), '本文を読みました');
  assert.equal(redactText('ファイルの中身を確認します'), 'ファイルの中身を確認します');
  const once = redactText(`『${BODY}』`);
  assert.equal(redactText(once), once);
  assert.equal(clipRedacted(once, 100), once);
});

test('切り詰め: 長い指示の切れ目にファイルの中身の頭がきても、SSE の prompt・stop と snapshot.instruction に出ない', { timeout: 30_000 }, async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  const sse = await openSse(s);
  try {
    await sse.snapshot();
    const seen = [];
    for (const n of [16, 24, 100, 300]) {
      const p = await raw(s.port, '/instruction', { method: 'POST', headers: J, body: JSON.stringify({ text: cutAt(n) }) });
      assert.equal(p.status, 202);
      assert.equal((await raw(s.port, '/instruction/next?wait=1')).status, 200);
      const o = await sse.office((x) => x.event.kind === 'prompt');
      seen.push(o.event, o.snapshot);
      const stop = await raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'stop', agentId: null, agentType: null, text: '' }) });
      assert.ok(stop.status < 300, `stop ${stop.status}`);
      const o2 = await sse.office((x) => x.event.kind === 'stop');
      seen.push(o2.event, o2.snapshot);
      const sse2 = await openSse(s);
      try { seen.push(await sse2.snapshot()); } finally { sse2.close(); }
    }
    assert.equal(seen.filter((e) => e.kind === 'stop').length, 4);
    for (const e of seen) assert.ok(!LEFT.test(JSON.stringify(e)), `${e.kind ?? 'snapshot'}: ${JSON.stringify(e).match(/.{0,12}(?:def\s|secr).{0,12}/)?.[0]}`);
  } finally { sse.close(); await s.close(); }
});
