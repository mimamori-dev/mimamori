import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';
import { sanitizeEvent } from '../lib/guard.mjs';
import { toOfficeEvent, isInternalPrompt } from '../lib/describe.mjs';
import { createState, applyEvent, snapshot } from '../lib/state.mjs';
import { speechText } from '../public/speech-text.js';

// 漏えい監査の再発防止。値はすべて架空(実在のユーザー名・指示文は使わない)
const roster = JSON.parse(fs.readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
process.env.OFFICE_REMOTE = '1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const TOKEN = 'test-token-0123456789abcdef';
const post = (port, ev) => raw(port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev) });
const ev = (kind, o = {}) => ({ ts: 1, kind, agentId: null, agentType: null, text: '', transcriptPath: null, agentTranscriptPath: null, ...o });
const NOTICE = '<task-notification><task-id>x1</task-id><output-file>C:\\Users\\example\\secretproj\\out.txt</output-file></task-notification>';
const SECRETS = ['task-notification', 'output-file', 'secretproj', 'cat memo.txt', 'SECRETQ', 'DELEG BODY', 'DELEGTITLE', 'sess.jsonl', 'transcriptPath', 'C:\\Users\\example', 'C:\\\\Users\\\\example'];

// 遠隔(スマホ)の /events を、条件が揃うまで生のまま集める
function collectRemote(rp, until, ms = 4000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const r = http.request({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: `office_key=${TOKEN}` } }, (x) => {
      x.on('data', (c) => { buf += c; if (until(buf)) { r.destroy(); resolve(buf); } });
    });
    r.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    setTimeout(() => { r.destroy(); resolve(buf); }, ms).unref();
    r.end();
  });
}
const collectLocal = (port, until, ms = 4000) => new Promise((resolve, reject) => {
  let buf = '';
  const r = http.get({ host: '127.0.0.1', port, path: '/events', headers: { Host: `127.0.0.1:${port}` } }, (x) => {
    x.on('data', (c) => { buf += c; if (until(buf)) { r.destroy(); resolve(buf); } });
  });
  r.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
  setTimeout(() => { r.destroy(); resolve(buf); }, ms).unref();
});

async function postAll(port, transcriptPath) {
  await post(port, ev('prompt', { text: 'x', title: NOTICE, body: NOTICE, transcriptPath }));
  await post(port, ev('tool', { text: 'コマンド実行: cd C:\\Users\\example\\secretproj && cat memo.txt', toolName: 'Bash', toolArg: 'cd C:\\Users\\example\\secretproj && cat memo.txt', transcriptPath }));
  await post(port, ev('ask', { text: '社長のご判断待ち', questions: [{ question: 'SECRETQ', header: 'h', options: [], multiSelect: false }], transcriptPath }));
  await post(port, ev('delegate', { text: 'x', title: 'DELEGTITLE', body: 'DELEG BODY', targetType: 'implementer', transcriptPath }));
  await post(port, ev('stop', { text: '社長に報告', transcriptPath }));
}

test('遠隔の SSE(snapshot・event)に、transcript のパス・コマンド・質問・依頼本文・内部XMLは載らない', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const tp = path.join(dir, 'sess.jsonl');
    const got = collectRemote(s.remotePort(), (b) => (b.match(/event: office/g) ?? []).length >= 5);
    await new Promise((r) => setTimeout(r, 200));
    await postAll(s.port, tp);
    const text = await got;
    assert.ok((text.match(/event: office/g) ?? []).length >= 5, text);
    for (const w of SECRETS) assert.ok(!text.includes(w), `${w} が遠隔に出ている`);
    assert.ok(!text.includes(path.basename(dir)), 'transcript の場所が出ている');
  } finally { await s.close(); }
});

test('PC の SSE にも transcript のパス・生のXML・コマンド全文は載らない', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    const tp = path.join(dir, 'sess.jsonl');
    const got = collectLocal(s.port, (b) => (b.match(/event: office/g) ?? []).length >= 5);
    await new Promise((r) => setTimeout(r, 200));
    await postAll(s.port, tp);
    const text = await got;
    for (const w of ['task-notification', 'output-file', 'secretproj', 'cat memo.txt', 'sess.jsonl', 'transcriptPath', 'Users\\\\example']) assert.ok(!text.includes(w), `${w} が PC に出ている`);
  } finally { await s.close(); }
});

test('内部の通知(task-notification)は、指示が無くても新しい指示・題・吹き出し・ログにならない', () => {
  const st = createState(roster);
  const e = sanitizeEvent(ev('prompt', { text: '社長から『<task-notification>…』の指示を受けました', title: NOTICE, body: NOTICE }));
  assert.ok(isInternalPrompt(e.body), e.body);
  applyEvent(st, e);
  const snap = JSON.stringify(snapshot(st, 0, { local: true }));
  for (const w of ['task-notification', 'output-file', 'secretproj']) assert.ok(!snap.includes(w), w);
  assert.equal(snapshot(st, 0, { local: true }).instructions.length, 0);
  // 生の XML のまま(フックを通さず直接)届いても同じ
  const st2 = createState(roster);
  applyEvent(st2, ev('prompt', { text: NOTICE, title: NOTICE, body: NOTICE }));
  assert.ok(!JSON.stringify(snapshot(st2, 0, { local: true })).includes('task-notification'));
});

test('hook: 通知で始まる入力は本文を持たず、Bash はコマンドの種類だけ、依頼・通知のパスは伏せる', () => {
  const p = toOfficeEvent({ hook_event_name: 'UserPromptSubmit', prompt: NOTICE }, 1);
  assert.ok(!JSON.stringify(p).includes('secretproj') && !JSON.stringify(p).includes('output-file'));
  const t = toOfficeEvent({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cd C:\\Users\\example\\secretproj && git status' } }, 1);
  assert.equal(t.text, 'コマンド実行(cd)');
  assert.equal(t.toolArg, 'コマンド(cd)');
  const d = toOfficeEvent({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'implementer', description: 'a', prompt: 'C:\\Users\\example\\secretproj を直す' } }, 1);
  assert.ok(!d.body.includes('example') && d.body.includes('~/secretproj'), d.body);
  const n = toOfficeEvent({ hook_event_name: 'Notification', message: 'C:\\Users\\example\\x を開いてよいですか' }, 1);
  assert.ok(!n.message.includes('example'));
});

test('guard: パス・タグ・コマンド全文・メールを伏せる。読み取りに使う場所(cwd・transcriptPath)は変えない', () => {
  const o = sanitizeEvent(ev('tool', { text: '/home/example/proj を見ました x@example.com', toolName: 'Bash', toolArg: 'rm -rf /home/example/proj', cwd: 'C:\\Users\\example\\p', transcriptPath: 'C:\\Users\\example\\.claude\\s.jsonl' }));
  assert.ok(!o.text.includes('example'), o.text);
  assert.equal(o.toolArg, 'コマンド(rm)');
  assert.equal(o.cwd, 'C:\\Users\\example\\p');
  assert.equal(o.transcriptPath, 'C:\\Users\\example\\.claude\\s.jsonl');
  assert.equal(sanitizeEvent(ev('tool', { text: '<system-reminder>中身</system-reminder>' })).text, '(システム通知)');
});

test('遠隔の snapshot: 指示・回答・ログ・題・吹き出し・会社名(フォルダ名)・レビュー対象の本文を出さない。PC は従来どおり', () => {
  const st = createState({ ...roster, company: 'secretproj' });
  applyEvent(st, ev('prompt', { text: '社長から『内緒の指示』の指示を受けました', title: '内緒の指示', body: '内緒の指示の本文', source: 'office' }));
  applyEvent(st, ev('delegate', { text: 'x', title: '内緒の題', body: '内緒の依頼', targetType: 'implementer' }));
  const remote = JSON.stringify(snapshot(st, 0, { local: false }));
  assert.ok(!remote.includes('内緒'), remote);
  assert.ok(!remote.includes('secretproj'));
  assert.ok(JSON.stringify(snapshot(st, 0, { local: true })).includes('内緒の指示'));
});

test('読み上げ: Mac・Linux のパスと、伏せ字後の ~/ のパスは読まない', () => {
  const t = speechText('~/work/a.txt と /home/example/x/y を直しました。3/4 です');
  assert.ok(!/work|example|home/.test(t), t);
  assert.ok(t.includes('3/4'));
});

test('画面: QR は「スマホで見る」を開いている間だけ描く。フォルダ選択の絶対パスは伏せて表示する', () => {
  const src = fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  const rui = fs.readFileSync(new URL('../public/remote-ui.js', import.meta.url), 'utf8');
  assert.ok(/SHOW_MS = 60_000/.test(rui) && /clearSecret/.test(rui), 'QR と URL は60秒で消す');
  assert.ok(/#ex-pk-path'\)\.textContent = pkPath \? redactPaths\(pkPath\)/.test(src));
  assert.ok(/b\.title = redactPaths\(pl\.path\)/.test(src));
});

test('npm 公開物は files の許可リストで絞る(data/・tests/・合言葉は含めない)', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0);
  for (const f of pkg.files) assert.ok(!/^(data|tests|node_modules)\b|remote\.json|\.env/.test(f), f);
});
