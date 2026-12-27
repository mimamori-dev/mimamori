import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, OWN } from './helpers.mjs';
import { buildHookEvent, isRecordablePostTool } from '../lib/hook-payload.mjs';
import { longBash, lastReplyOf } from '../lib/describe.mjs';
import { rowModel, bandModel } from '../public/pc-jobs-view.js';

// 決まり書き(CLAUDE.md・スキル・手書きの一覧)が無い空のプロジェクトでも、hook の入力だけで
// PC作業中・長いコマンド・成果物の候補・回答欄が出ること。値はすべて架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-auto-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T0 = Date.parse('2026-12-27T03:00:00.000Z');
const clock = { t: T0 };
let seq = 0;
function newProject() {
  const root = path.join(dir, `proj${seq++}`);
  fs.mkdirSync(path.join(root, 'out'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  for (const f of ['out/video.mp4', 'out/clip.mov', 'notes.md', 'page.html', 'shot.png', '.env', 'api_secret_notes.md', 'my_token.png', 'credentials.pdf', 'data.csv', 'run.ps1', 'node_modules/x/a.png', '.git/c.png', 'key.pem', 'deploy.key']) fs.writeFileSync(path.join(root, f), 'x');
  const outside = path.join(dir, `outside${seq}.mp4`);
  fs.writeFileSync(outside, 'x');
  return { root, outside };
}
const SID = 'sess-aaaa-1111';
const hookEv = (input, root, env = {}) => {
  const raw = JSON.stringify({ session_id: SID, cwd: root, ...input });
  return buildHookEvent(JSON.parse(raw), { now: clock.t, raw, env: { CLAUDE_PROJECT_DIR: root, ...env } });
};
const J = { 'Content-Type': 'application/json' };
const postEv = (s, ev) => new Promise((resolve, reject) => {
  const body = JSON.stringify(ev);
  const r = http.request({ host: '127.0.0.1', port: s.port, path: '/event', method: 'POST', headers: { Host: `127.0.0.1:${s.port}`, ...J, 'Content-Length': Buffer.byteLength(body) } }, (x) => { x.resume(); x.on('end', () => resolve(x.statusCode)); });
  r.on('error', reject); r.end(body);
});
async function withServer(root, fn, extra = {}) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0, pcJobsCheckMs: 0, now: () => clock.t, ...extra });
  try { await fn(s); } finally { await s.close(); }
}
const snapOf = async (s, headers = OWN) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
const send = async (s, root, input) => { const ev = hookEv(input, root); assert.ok(ev, `hook event: ${input.hook_event_name}/${input.tool_name ?? ''}`); return postEv(s, ev); };
const pre = (command, extra = {}, id) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', ...(id ? { tool_use_id: id } : {}), tool_input: { command, ...extra } });
const post = (tool, ti, id) => ({ hook_event_name: 'PostToolUse', tool_name: tool, ...(id ? { tool_use_id: id } : {}), tool_input: ti, tool_response: { ok: true } });

test('hook 側: 長い Bash だけに印が付く。コマンド全文・生の id は送らない。入力の形が欠けても落ちない', () => {
  assert.equal(longBash({ tool_name: 'Bash', tool_input: { command: 'ls' } }), null);
  assert.equal(longBash({ tool_name: 'Bash', tool_input: { command: 'x', timeout: 119_999 } }), null);
  assert.ok(longBash({ tool_name: 'Bash', tool_input: { command: 'x', timeout: 120_000 } }));
  assert.equal(longBash({ tool_name: 'Bash', tool_input: { command: 'x', run_in_background: true } }).bg, true);
  assert.equal(longBash({ tool_name: 'Read', tool_input: { timeout: 999999 } }), null);
  for (const bad of [null, undefined, 1, 'x', [], {}, { tool_name: 'Bash' }, { tool_name: 'Bash', tool_input: 'x' }, { tool_name: 'Bash', tool_input: { timeout: 'abc', run_in_background: 'yes' } }]) assert.equal(longBash(bad), null);
  const a = longBash({ tool_name: 'Bash', tool_use_id: 'toolu_01ABC', tool_input: { command: 'make', timeout: 300000 } });
  const b = longBash({ tool_name: 'Bash', tool_use_id: 'toolu_01ABC', tool_input: { command: 'make', timeout: 300000, description: 'later' } });
  assert.equal(a.key, b.key, 'tool_use_id があれば入力が少し違っても同じ鍵(開始と完了が対になる)');
  const c = longBash({ tool_name: 'Bash', tool_input: { command: 'make', timeout: 300000 } });
  const d = longBash({ tool_name: 'Bash', tool_input: { command: 'make', timeout: 300000 } });
  assert.equal(c.key, d.key, 'tool_use_id が無くても、同じ入力なら同じ鍵');
  assert.match(a.key, /^[0-9a-f]{16}$/);
  const ev = buildHookEvent({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_01ABC', session_id: 's', tool_input: { command: 'ffmpeg -i C:\\Users\\leakuser\\in.mov out.mp4', timeout: 600000 } });
  assert.ok(!JSON.stringify(ev).includes('leakuser') && !JSON.stringify(ev).includes('toolu_01ABC') && !JSON.stringify(ev).includes('ffmpeg -i'));
});

test('hook 側: PostToolUse は、長い前面の Bash の完了と Write/Edit のパスだけ。裏で動かすものは起動直後に来るので終わりにしない', () => {
  const bg = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'x', run_in_background: true } };
  assert.equal(buildHookEvent(bg), null);
  assert.equal(buildHookEvent(post('Bash', { command: 'ls' })), null, '短い Bash は送らない');
  assert.equal(buildHookEvent(post('Bash', { command: 'x', timeout: 300000 }, 'id1')).kind, 'job_end');
  assert.equal(buildHookEvent(post('Write', { file_path: 'C:\\p\\a.mp4', content: 'SECRETBODY' })).kind, 'file');
  assert.ok(!JSON.stringify(buildHookEvent(post('Write', { file_path: 'C:\\p\\a.mp4', content: 'SECRETBODY' }))).includes('SECRETBODY'), '本文は送らない');
  assert.equal(buildHookEvent(post('Write', {})), null);
  assert.equal(buildHookEvent(post('Edit', { file_path: 5 })), null);
  assert.equal(buildHookEvent(post('Read', { file_path: 'a.md' })), null);
  assert.equal(isRecordablePostTool(post('Grep', {})), false);
});

test('決まり書き無し: 長い Bash が PC作業中に出る(% は無く経過時間だけ)。完了で消える。短いコマンドは出ない', async () => {
  const { root } = newProject();
  clock.t = T0;
  await withServer(root, async (s) => {
    assert.ok(!('pcJobs' in await snapOf(s)), '最初は何も出ない');
    await send(s, root, pre('npm test', { timeout: 5000 }, 'short1'));
    assert.ok(!('pcJobs' in await snapOf(s)), '短いコマンドは出ない');
    await send(s, root, pre('ffmpeg -i /Users/leakuser/in.mov out.mp4 --token=sk-ant-LEAKTOKEN0123456789abcdefABCDEF', { timeout: 600000 }, 'tu1'));
    await send(s, root, pre('sleep 9999', { run_in_background: true }, 'tu2'));
    clock.t = T0 + 3 * 60_000;
    const sn = await snapOf(s);
    assert.equal(sn.pcJobs.length, 2);
    const fg = sn.pcJobs.find((j) => j.title === 'Bash が実行中');
    const bg = sn.pcJobs.find((j) => j.title === 'Bash(バックグラウンド)が実行中');
    assert.ok(fg && bg);
    assert.equal(fg.percent, null); assert.equal(fg.elapsedMin, 3); assert.equal(fg.stale, false);
    const txt = JSON.stringify(sn);
    for (const w of ['leakuser', 'LEAKTOKEN', 'in.mov', 'out.mp4', 'sleep 9999', 'tu1', 'tu2']) assert.ok(!txt.includes(w), `画面のデータに出た: ${w}`);
    assert.ok(!JSON.stringify(sn.pcJobs).includes('ffmpeg'), '作業の行にコマンドは出ない');
    // 帯の文: 経過時間だけ
    const m = bandModel(sn.pcJobs);
    assert.equal(m.rows[0].text, 'Bash が実行中\u3000経過3分');
    assert.equal(m.rows[0].unknown, true);
    // 前面の完了で消える(裏の分は残る)
    await send(s, root, post('Bash', { command: 'ffmpeg ...', timeout: 600000 }, 'tu1'));
    const after1 = await snapOf(s);
    assert.deepEqual(after1.pcJobs.map((j) => j.title), ['Bash(バックグラウンド)が実行中']);
    // 10分以上、何の合図も無ければ「止まっているかも」(その行だけ。時刻つき)
    clock.t = T0 + 14 * 60_000;
    const st = await snapOf(s);
    assert.equal(st.pcJobs[0].stale, true);
    assert.match(rowModel(st.pcJobs[0]).text, /止まっているかも\(最後の更新 \d\d:\d\d\)$/);
    // 裏の分は2時間で外れる
    clock.t = T0 + 125 * 60_000;
    assert.ok(!('pcJobs' in await snapOf(s)));
  });
});

test('手書きの pc_jobs.json があるときは、そちらだけを出す(自動の分で二重にしない)', async () => {
  const { root } = newProject();
  clock.t = T0;
  fs.mkdirSync(path.join(root, '.ai_office'));
  fs.writeFileSync(path.join(root, '.ai_office', 'pc_jobs.json'), JSON.stringify({ version: 1, jobs: [{ id: 'mv', title: '手書きの作業', worker: 'ミナトくん', percent: 40, remaining_min: 5, updated_at: new Date(T0).toISOString() }] }));
  await withServer(root, async (s) => {
    await send(s, root, pre('render', { timeout: 600000 }, 'tuM'));
    const sn = await snapOf(s);
    assert.deepEqual(sn.pcJobs.map((j) => j.title), ['手書きの作業']);
  });
});

test('決まり書き無し: Write/Edit が成果物の「候補」として板に載る。ファイル名だけ・対象外は載らない・1会話20件・同じパスは1件', async () => {
  const { root, outside } = newProject();
  clock.t = T0;
  await withServer(root, async (s) => {
    const w = (p, tool = 'Write') => send(s, root, post(tool, { file_path: p, content: 'BODYTEXT' }, 'w' + Math.random()));
    const abs = (r) => path.join(root, r);
    for (const p of ['out/video.mp4', 'out/clip.mov', 'notes.md', 'page.html', 'shot.png']) await w(abs(p));
    await w(abs('notes.md'), 'Edit'); // 同じパスは1件
    for (const p of ['.env', 'api_secret_notes.md', 'my_token.png', 'credentials.pdf', 'data.csv', 'run.ps1', 'node_modules/x/a.png', '.git/c.png', 'key.pem', 'deploy.key', 'missing.mp4']) await w(abs(p));
    await w(outside);
    const sn = await snapOf(s);
    const names = sn.deliverables.map((d) => d.fileName).sort();
    assert.deepEqual(names, ['clip.mov', 'notes.md', 'page.html', 'shot.png', 'video.mp4']);
    assert.ok(sn.deliverables.every((d) => d.candidate === true && d.status === 'new' && d.sns === false));
    assert.equal(sn.deliverables.find((d) => d.fileName === 'clip.mov').kind, 'video');
    const txt = JSON.stringify(sn);
    for (const w of [dir.replaceAll('\\', '\\\\'), 'BODYTEXT', 'leakuser']) assert.ok(!txt.includes(w), `出た: ${w}`);

    // 標準の表示(許可リスト)でもファイル名・パスは出ない
    const std = await snapOf(s, {});
    assert.ok(!JSON.stringify(std).includes('video.mp4'));
    // 20件まで
    for (let i = 0; i < 25; i++) { fs.writeFileSync(abs(`g${i}.png`), 'x'); await w(abs(`g${i}.png`)); }
    const many = await snapOf(s);
    assert.equal(many.deliverables.filter((d) => d.candidate).length, 20, '1会話で最大20件');
  });
});

test('手動の登録(post-deliverable 相当)が優先: 同じファイルの候補は外れて手動の1件になる。手動の分は候補に押し出されない', async () => {
  const { root } = newProject();
  clock.t = T0;
  await withServer(root, async (s) => {
    await send(s, root, post('Write', { file_path: path.join(root, 'notes.md') }, 'a'));
    assert.equal((await snapOf(s)).deliverables.length, 1);
    const r = await fetch(`http://127.0.0.1:${s.port}/deliverable`, { method: 'POST', headers: J, body: JSON.stringify({ title: '手動の題', path: 'notes.md' }) });
    assert.equal(r.status, 201);
    const sn = await snapOf(s);
    assert.equal(sn.deliverables.length, 1); assert.equal(sn.deliverables[0].title, '手動の題'); assert.ok(!sn.deliverables[0].candidate);
    // 手動の登録がある同じファイルは、あとから Write されても候補を足さない
    await send(s, root, post('Write', { file_path: path.join(root, 'notes.md') }, 'b'));
    assert.equal((await snapOf(s)).deliverables.length, 1);
  });
});

test('候補は開く直前の検査も通る(自動の拡張子の表)。手動の許可リストは広がらない', async () => {
  const { root } = newProject();
  clock.t = T0;
  const opened = [];
  await withServer(root, async (s) => {
    await send(s, root, post('Write', { file_path: path.join(root, 'out', 'clip.mov') }, 'a'));
    const id = (await snapOf(s)).deliverables[0].id;
    const r = await fetch(`http://127.0.0.1:${s.port}/deliverable-open`, { method: 'POST', headers: J, body: JSON.stringify({ id }) });
    assert.equal(r.status, 204);
    assert.equal(opened.length, 1);
    // 手動では .mov は断られたまま
    const m = await fetch(`http://127.0.0.1:${s.port}/deliverable`, { method: 'POST', headers: J, body: JSON.stringify({ title: 'x', path: 'out/clip.mov' }) });
    assert.equal(m.status, 400);
  }, { opener: async (p) => { opened.push(path.basename(p)); return true; }, openMinIntervalMs: 0 });
});

test('決まり書き無し: 指示が質問、最後の返事が回答として回答欄に出る(伏せ字・100字/300字)。手動の回答があればそちらが優先', async () => {
  const { root } = newProject();
  clock.t = T0;
  const tr = path.join(dir, 'transcript.jsonl');
  const lines = [{ type: 'user', message: { content: 'hi' } }, { type: 'assistant', message: { content: [{ type: 'text', text: '古い返事' }] } }, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } }, { type: 'assistant', message: { content: [{ type: 'text', text: `最後の返事です。C:\\Users\\leakuser\\a.txt と sk-ant-LEAKTOKEN0123456789abcdefABCDEF ${'あ'.repeat(400)}` }] } }];
  fs.writeFileSync(tr, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await withServer(root, async (s) => {
    await send(s, root, { hook_event_name: 'UserPromptSubmit', prompt: `動画を作って。鍵は sk-ant-LEAKTOKEN0123456789abcdefABCDEF です ${'い'.repeat(200)}` });
    clock.t += 1000;
    await send(s, root, { hook_event_name: 'Stop', transcript_path: tr });
    let sn = await snapOf(s);
    assert.equal(sn.answers.length, 1);
    const a = sn.answers[0];
    assert.ok([...a.question].length <= 100 && a.question.startsWith('動画を作って'), a.question);
    assert.ok([...a.answer].length <= 300 && a.answer.startsWith('最後の返事です'), a.answer);
    assert.ok(!a.answer.includes('古い返事'));
    assert.ok(!/leakuser|LEAKTOKEN|sk-ant/.test(JSON.stringify(sn.answers)));
    // 同じ指示への Stop が重なっても1件
    await send(s, root, { hook_event_name: 'Stop', last_assistant_message: '入力に最後の文があればそれを使う', transcript_path: tr });
    sn = await snapOf(s);
    assert.equal(sn.answers.length, 1); assert.equal(sn.answers[0].answer, '入力に最後の文があればそれを使う');
    // 手動の回答(post-answer 相当)は自動の分を置き換える
    await postEv(s, { ts: clock.t, kind: 'answer', agentId: null, agentType: null, text: '', title: '', question: '手動の質問', answer: '手動の回答', cwd: root });
    sn = await snapOf(s);
    assert.deepEqual(sn.answers.map((x) => x.answer), ['手動の回答']);
    await send(s, root, { hook_event_name: 'Stop', last_assistant_message: '手動のあとの自動の返事' });
    assert.deepEqual((await snapOf(s)).answers.map((x) => x.answer), ['手動の回答'], '手動が優先');
    // 遠隔(スマホ)の snapshot に回答欄は載らない(従来どおり)
  });
});

test('壊れた入力でも落ちない: transcript が無い・壊れている・形違い、tool_input が文字列、未知の項目', async () => {
  const { root } = newProject();
  const bad = path.join(dir, 'bad.jsonl');
  fs.writeFileSync(bad, '{"type":"assistant", broken\n\u0000\u0000{{{');
  assert.equal(lastReplyOf({ transcript_path: path.join(dir, 'none.jsonl') }), '');
  assert.equal(lastReplyOf({ transcript_path: bad }), '');
  assert.equal(lastReplyOf({ transcript_path: 123 }), '');
  assert.equal(lastReplyOf({}), '');
  await withServer(root, async (s) => {
    for (const input of [
      { hook_event_name: 'Stop', transcript_path: bad },
      { hook_event_name: 'Stop', transcript_path: path.join(dir, 'none.jsonl') },
      { hook_event_name: 'Stop', last_assistant_message: { weird: true } },
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: 'a string' },
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { timeout: 'x', run_in_background: 1 } },
      { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: null },
      { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: '\u0000bad' } },
      { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: 'x'.repeat(5000) } },
      { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 'C:\\no\\such\\a.mp4' } },
      { hook_event_name: 'UserPromptSubmit', prompt: 12345 },
      { hook_event_name: 'UserPromptSubmit' },
    ]) {
      const ev = hookEv(input, root);
      if (ev) assert.ok([200, 204, 400].includes(await postEv(s, ev)), JSON.stringify(input));
    }
    const sn = await snapOf(s);
    assert.ok(sn && Array.isArray(sn.members));
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/health`)).status, 200);
  });
});

test('遠隔(スマホ)の絞り込みは変わらない: 自動の作業は率・残り分・状態だけ。回答・成果物の中身は載らない', { timeout: 60_000 }, async () => {
  const { root } = newProject();
  clock.t = T0;
  await withServer(root, async (s) => {
    const TOKEN = 'test-token-0123456789abcdef';
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    await send(s, root, { hook_event_name: 'UserPromptSubmit', prompt: 'ヒミツの質問QQQ' });
    await send(s, root, { hook_event_name: 'Stop', last_assistant_message: 'ヒミツの回答ZZZ' });
    await send(s, root, pre('render', { timeout: 600000 }, 'tuR'));
    await send(s, root, post('Write', { file_path: path.join(root, 'notes.md') }, 'wR'));
    const rp = s.remotePort();
    const txt = await new Promise((resolve, reject) => {
      let buf = '';
      const req = http.get({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: `office_key=${TOKEN}` } }, (res) => { res.setEncoding('utf8'); res.on('data', (c) => { buf += c; }); res.on('error', () => {}); });
      req.on('error', reject);
      setTimeout(() => { req.destroy(); resolve(buf); }, 700);
    });
    const data = JSON.parse(/^data: (.*)$/m.exec(txt.slice(txt.indexOf('event: snapshot')))[1]);
    assert.equal(data.pcJobs.length, 1);
    assert.deepEqual(Object.keys(data.pcJobs[0]).sort(), ['id', 'percent', 'remainingMin', 'seat', 'stale', 'startedAt', 'title', 'updatedAt', 'worker'].sort());
    assert.equal(data.pcJobs[0].title, ''); assert.equal(data.pcJobs[0].worker, '担当');
    for (const w of ['ヒミツの質問', 'ヒミツの回答', 'notes.md', 'Bash が実行中', dir.replaceAll('\\', '\\\\')]) assert.ok(!txt.includes(w), `遠隔に出た: ${w}`);
  }, { remoteAllowed: true });
});

test('成果物の候補: README・CHANGELOG・CLAUDE・AGENTS・LICENSE・CONTRIBUTING(大文字小文字を問わない)と docs/・.claude/ 配下は載らない', async () => {
  const { root } = newProject();
  clock.t = T0;
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  const files = ['README.md', 'readme.html', 'CHANGELOG.md', 'Claude.md', 'AGENTS.md', 'LICENSE.md', 'contributing.md', 'docs/guide.md', '.claude/notes.md', 'readme-final.md', 'out/report.md'];
  for (const f of files) fs.writeFileSync(path.join(root, f), 'x');
  await withServer(root, async (s) => {
    for (const f of files) await send(s, root, post('Write', { file_path: path.join(root, f), content: 'x' }, 'c' + Math.random()));
    const names = (await snapOf(s)).deliverables.map((d) => d.fileName).sort();
    assert.deepEqual(names, ['readme-final.md', 'report.md']);
  });
});

test('自動の作業: 12件で満杯でも、古いものを片付けてから新しいものを数える', async () => {
  const { root } = newProject();
  clock.t = T0;
  await withServer(root, async (s) => {
    for (let i = 0; i < 12; i++) await send(s, root, pre('sleep 1', { timeout: 600000 }, 'full' + i));
    assert.equal((await snapOf(s)).pcJobs.length, 12);
    clock.t = T0 + 13 * 60_000; // 前面の上限(12分)を超えて古くなる
    await send(s, root, pre('sleep 2', { timeout: 600000 }, 'fresh'));
    assert.equal((await snapOf(s)).pcJobs.length, 1, '新しい1件だけが残る');
  });
});
