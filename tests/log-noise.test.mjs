import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createState, applyEvent, snapshot as snapshotAny } from '../lib/state.mjs';
import { sanitizeEvent } from '../lib/guard.mjs';
import { stripPasteMarks, fixGarble, isGarbageOnly } from '../lib/redact.mjs';
import { startTestServer, raw as rawStd, openSse as openSseStd, OWN } from './helpers.mjs';
// 中身を見るテストは「自分用の表示」で読む
const openSse = (s) => openSseStd(s, { headers: OWN });
const raw = (port, p, o = {}) => rawStd(port, p, { ...o, headers: { ...OWN, ...(o.headers ?? {}) } });
const J = { 'Content-Type': 'application/json' };

const roster = JSON.parse(readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
let t = 1000;
const ev = (kind, o = {}) => ({ ts: ++t, kind, agentId: null, agentType: null, text: '', transcriptPath: null, agentTranscriptPath: null, ...o });
const snap = (s) => snapshotAny(s, Date.now(), { local: true });

// Shift-JIS(CP932)の「あいう」「テスト」のバイト列。UTF-8 としては不正なので、受け口で U+FFFD になる
const SJIS_AIU = Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4]);
const SJIS_TEST = Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
const jsonWith = (kind, textBytes, extra = '') => Buffer.concat([Buffer.from(`{"ts":${Date.now()},"kind":"${kind}","agentId":null,"agentType":null,"toolName":"Read","toolArg":"a.md"${extra},"text":"`), textBytes, Buffer.from('"}')]);

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-noise-'));
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try { await fn(s); } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const logOf = async (s) => { const sse = await openSse(s); const sn = await sse.snapshot(); sse.close(); return sn.log; };

test('日本語の通知は、UTF-8 のまま化けずにログへ出る', async () => {
  await withServer(async (s) => {
    const body = JSON.stringify({ ts: Date.now(), kind: 'tool', agentId: null, agentType: null, toolName: 'Read', toolArg: 'a.md', text: '相談テストを読みます' });
    assert.equal((await raw(s.port, '/event', { method: 'POST', headers: J, body })).status, 204);
    const log = await logOf(s);
    assert.ok(log.some((l) => l.text === '相談テストを読みます'), JSON.stringify(log));
  });
});

test('CP932 のバイト列(化けた入力)は、U+FFFD の連続が「…」になり、読める部分は残る', async () => {
  await withServer(async (s) => {
    const body = Buffer.concat([Buffer.from(`{"ts":${Date.now()},"kind":"tool","agentId":null,"agentType":null,"toolName":"Read","toolArg":"a.md","text":"確認: `), SJIS_AIU, Buffer.from(' を読みます"}')]);
    assert.equal((await raw(s.port, '/event', { method: 'POST', headers: J, body })).status, 204);
    const log = await logOf(s);
    const line = log.find((l) => l.text.includes('確認'));
    assert.ok(line, JSON.stringify(log));
    assert.ok(!line.text.includes('�'), line.text);
    assert.ok(line.text.includes('…'), line.text);
  });
});

test('化けだけ(読める文字が無い)の通知は出さない', async () => {
  await withServer(async (s) => {
    const r = await raw(s.port, '/event', { method: 'POST', headers: J, body: jsonWith('say', Buffer.concat([SJIS_AIU, Buffer.from(' ')])) });
    assert.notEqual(r.status, 204);
    const log = await logOf(s);
    assert.equal(log.length, 0, JSON.stringify(log));
    assert.ok(!JSON.stringify(log).includes('�'));
  });
});

// CR2-6: 化けだけの本文でも、状態を動かす合図(stop など)は捨てない(捨てると席が working のまま残る)
test('化けだけの本文でも stop・prompt・tool・subagent_done は受けて、本文を空にする', () => {
  for (const kind of ['stop', 'prompt', 'tool', 'subagent_done']) {
    const out = sanitizeEvent({ ts: 1, kind, text: '\uFFFD\uFFFD', message: '\uFFFD' });
    assert.ok(out, kind);
    assert.ok(!JSON.stringify(out).includes('\uFFFD'), kind);
    assert.equal(out.text, '', kind);
  }
  for (const kind of ['say', 'ask', 'waiting']) assert.equal(sanitizeEvent({ ts: 1, kind, text: '\uFFFD\uFFFD' }), null, kind);
});

test('化けの判定: 読める文字が残れば出す・無ければ化けだけ', () => {
  assert.equal(fixGarble('a���b'), 'a…b');
  assert.equal(isGarbageOnly('�� ��'), true);
  assert.equal(isGarbageOnly('�5�'), false);
  assert.equal(isGarbageOnly('相談'), false);
});

test('「x」だけ・空白だけの通知はログに入れない', () => {
  const s = createState(roster);
  for (const text of ['x', ' ', '', '  x  ']) applyEvent(s, ev('tool', { toolName: 'Read', toolArg: 'a', text }));
  assert.equal(s.log.length, 0, JSON.stringify(s.log));
});

test('同じ人の同じ文が続いたら1行にまとめ、回数(n)を持つ。違う文を挟めば別の行', () => {
  const s = createState(roster);
  for (let i = 0; i < 3; i++) applyEvent(s, ev('tool', { toolName: 'Read', toolArg: 'a', text: 'ファイルを読んでいます' }));
  assert.equal(s.log.length, 1);
  assert.equal(s.log[0].n, 3);
  applyEvent(s, ev('tool', { toolName: 'Edit', toolArg: 'a', text: 'ファイルを直しています' }));
  applyEvent(s, ev('tool', { toolName: 'Read', toolArg: 'a', text: 'ファイルを読んでいます' }));
  assert.equal(s.log.length, 3);
});

test('確認待ちの本文が「x」のとき、そのまま出さず既定の文にする', () => {
  const s = createState(roster);
  applyEvent(s, ev('prompt', { text: '指示', title: '指示' }));
  applyEvent(s, ev('waiting', { text: '社長の確認待ち', message: 'x' }));
  assert.equal(snap(s).waiting.text, '社長の確認待ち');
});

test('貼り付けの印: タグだけ外して中身を残す(id付き・閉じ忘れ・切り詰め)', () => {
  assert.equal(stripPasteMarks('<pasted_content id="1">テスト本文</pasted_content>'), 'テスト本文');
  assert.equal(stripPasteMarks('前 <pasted_content id="2">本文だけ'), '前 本文だけ');
  assert.equal(stripPasteMarks('本文 <pasted_content id="3'), '本文 ');
  assert.equal(stripPasteMarks('本文</pasted_content>'), '本文');
  assert.equal(stripPasteMarks('印なし'), '印なし');
});

test('POST /instruction: 貼り付けの印は外して取り出せる(閉じ忘れも)', async () => {
  await withServer(async (s) => {
    const send = (text) => raw(s.port, '/instruction', { method: 'POST', headers: J, body: JSON.stringify({ text }) });
    assert.equal((await send('確認して <pasted_content id="1">貼った本文</pasted_content>')).status, 202);
    const n = JSON.parse((await raw(s.port, '/instruction/next')).text);
    assert.equal(n.text, '確認して 貼った本文');
    assert.equal((await send('<pasted_content id="2">閉じ忘れ')).status, 202);
    const sse = await openSse(s); const sn = await sse.snapshot(); sse.close();
    assert.ok(!JSON.stringify(sn.instructions).includes('pasted_content'), JSON.stringify(sn.instructions));
    assert.ok(JSON.stringify(sn.instructions).includes('閉じ忘れ'));
  });
});

test('/event の prompt: 貼り付けの印は外れ、中身(伏せ字で消されず)が指示欄に出る', async () => {
  await withServer(async (s) => {
    const body = JSON.stringify({ ts: Date.now(), kind: 'prompt', agentId: null, agentType: null, text: '指示', title: '<pasted_content id="1">貼った本文</pasted_content>', body: '<pasted_content id="1">貼った本文</pasted_content> 以上' });
    assert.equal((await raw(s.port, '/event', { method: 'POST', headers: J, body })).status, 204);
    const sse = await openSse(s); const sn = await sse.snapshot(); sse.close();
    const text = JSON.stringify(sn.instructions);
    assert.ok(!text.includes('pasted_content'), text);
    assert.ok(text.includes('貼った本文'), text);
  });
});

test('名簿に無い担当の定義は「担当1」「担当2」の通し番号で出し、定義名・agent-… は出さない。同じ担当は同じ番号', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-seq-'));
  const root = path.join(dir, 'tree');
  const agents = path.join(root, '.claude', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'zeta-unlisted.md'), '---\nname: zeta-unlisted\ndescription: テスト担当。説明\n---\n');
  fs.writeFileSync(path.join(agents, 'eta-unlisted.md'), '---\nname: eta-unlisted\ndescription: テスト担当2。説明\n---\n');
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, estimatesFile: path.join(dir, 'e.jsonl') });
  try {
    assert.equal((await raw(s.port, '/project-root', { method: 'POST', headers: J, body: JSON.stringify({ root }) })).status, 200);
    const mk = (type) => JSON.stringify({ ts: Date.now(), kind: 'subagent_start', agentId: `a-${type}`, agentType: type, text: '作業を始めます' });
    for (const ty of ['zeta-unlisted', 'eta-unlisted', 'zeta-unlisted']) await raw(s.port, '/event', { method: 'POST', headers: J, body: mk(ty) });
    const sse = await openSse(s); const sn = await sse.snapshot(); sse.close();
    const text = JSON.stringify(sn);
    assert.ok(!/zeta-unlisted|eta-unlisted/.test(text), 'definition names leaked: ' + text.match(/.{60}(?:zeta|eta)-unlisted.{40}/)?.[0]);
    assert.ok(!/agent-[0-9a-z]{6}\b/.test(text), 'hash alias shown');
    assert.ok(text.includes('"seat":"担当1"') && text.includes('"seat":"担当2"'), text.slice(0, 600));
    assert.equal((text.match(/担当3/g) ?? []).length, 0);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
