import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, openSse, raw } from './helpers.mjs';
import { claudeDirName } from '../lib/projects.mjs';

// 遠隔(スマホ)の口は既定で無効。このファイルは遠隔の動作も確かめるので有効(OFFICE_REMOTE=1)にする
process.env.OFFICE_REMOTE = '1';

const scriptPath = fileURLToPath(new URL('../tools/statusline-quota.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-quota-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const TOKEN = 'test-token-0123456789abcdef';

// 記録(logs/statusline.log)は一時のデータの場所へ。本物の data/ を触らない
const dataDir = path.join(dir, 'data');
function runScript(stdin, port, { data = dataDir } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [scriptPath], { env: { ...process.env, OFFICE_PORT: String(port), OFFICE_SEND_TIMEOUT_MS: '15000', OFFICE_DATA_DIR: data }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, ms: Date.now() - t0 }));
    p.stdin.end(stdin);
  });
}

const freePort = () => new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

const future = () => Math.floor(Date.now() / 1000) + 3600;
// 実際の statusLine の入力と同じく、作業フォルダ(cwd)が付く。手がかりの無い入力は noOrigin で作る
const workCwd = path.join(dir, 'work');
const statusJson = (rl, extra = { cwd: workCwd }) => JSON.stringify({ model: { id: 'x' }, ...extra, rate_limits: rl });

test('正常: statusline の JSON から枠だけを送り、標準出力は空・終了コード0', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    const sse = await openSse(s);
    await sse.snapshot();
    const r5 = future();
    const r7 = future() + 86400;
    const r = await runScript(statusJson({ five_hour: { used_percentage: 23.5, resets_at: r5 }, seven_day: { used_percentage: 41, resets_at: r7 } }), s.port);
    assert.equal(r.code, 0);
    assert.equal(r.out, '');
    assert.ok(r.ms < 30000);
    const o = await sse.office();
    assert.deepEqual({ ...o.snapshot.quota, updatedAt: typeof o.snapshot.quota.updatedAt }, { fiveHour: { pct: 24, resetsAt: r5 }, sevenDay: { pct: 41, resetsAt: r7 }, updatedAt: 'number' });
    sse.close();
  } finally { await s.close(); }
});

test('欠落・不正JSON・サーバー無しでも終了コード0で何も出さない', async () => {
  const dead = await freePort();
  for (const input of ['', 'not json', '{}', JSON.stringify({ rate_limits: {} }), statusJson({ five_hour: { used_percentage: 10, resets_at: future() } }), statusJson('x'), 'null']) {
    const r = await runScript(input, dead);
    assert.equal(r.code, 0, input);
    assert.equal(r.out, '', input);
    assert.ok(r.ms < 30000, input);
  }
});

test('片方だけ・不正値・期限切れはサーバー側で整えられる', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    const sse = await openSse(s);
    await sse.snapshot();
    await runScript(statusJson({ seven_day: { used_percentage: 'abc', resets_at: future() }, five_hour: { used_percentage: 300, resets_at: 'soon' } }), s.port);
    let o = await sse.office();
    assert.deepEqual(o.snapshot.quota.fiveHour, { pct: 100, resetsAt: null });
    assert.equal(o.snapshot.quota.sevenDay, null);
    await runScript(statusJson({ five_hour: { used_percentage: 50, resets_at: Math.floor(Date.now() / 1000) - 10 } }), s.port);
    o = await sse.office();
    assert.equal(o.snapshot.quota, null);
    sse.close();
  } finally { await s.close(); }
});

test('遠隔の snapshot にも quota が載り、金額などは含まれない', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const r5 = future();
    await runScript(statusJson({ five_hour: { used_percentage: 12, resets_at: r5 } }), s.port);
    const rp = s.remotePort();
    const snap = await new Promise((resolve, reject) => {
      const rq = http.get({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: `office_key=${TOKEN}` } }, (x) => {
        let buf = '';
        x.on('data', (c) => {
          buf += c;
          const m = /^data: (.*)$/m.exec(buf);
          if (m) { rq.destroy(); resolve(JSON.parse(m[1])); }
        });
      });
      rq.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    });
    assert.deepEqual(Object.keys(snap.quota).sort(), ['fiveHour', 'sevenDay', 'updatedAt']);
    assert.deepEqual(snap.quota.fiveHour, { pct: 12, resetsAt: r5 });
    assert.equal(snap.quota.sevenDay, null);
  } finally { await s.close(); }
});

// v0.3.0・v0.3.1 では手がかり(cwd・transcript)を付けずに送っていたため、本番(strict)のサーバーが 400 で捨て、利用枠が「—」のままだった
test('本番と同じ strict の起動で、statusLine の入力から送った利用枠がビルの上の帯に出る', { timeout: 60_000 }, async () => {
  const base = path.join(dir, 'strict');
  const allowedRoot = path.join(base, 'claude-projects');
  const cwd = path.join(base, 'work', 'quota-proj');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const seg = path.join(allowedRoot, claudeDirName(cwd));
  fs.mkdirSync(seg, { recursive: true });
  const transcript = path.join(seg, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const projectsDir = path.join(base, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  const data = path.join(base, 'data');
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, dataDir: data, projectsDir, openMinIntervalMs: 0 });
  try {
    const r5 = future();
    const r7 = future() + 86400;
    // 手がかりの無い送り方(v0.3.1 まで)は strict では 400(サーバーの決まりは緩めない)
    const bare = await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), kind: 'quota', agentId: null, agentType: null, text: '', title: '', fiveHour: { pct: 1, resetsAt: r5 }, sevenDay: null }) });
    assert.equal(bare.status, 400);
    const input = { session_id: 'sess-q', transcript_path: transcript, cwd, model: { id: 'x' }, workspace: { current_dir: cwd, project_dir: cwd }, rate_limits: { five_hour: { used_percentage: 37.2, resets_at: r5 }, seven_day: { used_percentage: 64, resets_at: r7 } } };
    const r = await runScript(JSON.stringify(input), s.port, { data });
    assert.equal(r.code, 0);
    assert.equal(r.out, '');
    const bar = JSON.parse((await raw(s.port, '/building')).text).bar;
    assert.equal(bar.quota?.fiveHour?.pct, 37, JSON.stringify(bar.quota));
    assert.equal(bar.quota?.sevenDay?.pct, 64);
    const log = fs.readFileSync(path.join(data, 'logs', 'statusline.log'), 'utf8');
    assert.match(log, /^\S+Z sent http=204 reason=ok keys=session_id,transcript_path,cwd,model,workspace,rate_limits\n$/);
    // 行頭の時刻(例 12:37:41)に短い数字が偶然含まれるので、値の漏えい検査は時刻を除いた残りで行う
    const logBody = log.replace(/^\S+Z /, '');
    for (const bad of [base, cwd, transcript, 'sess-q', '37', '64', String(r5), os.userInfo().username]) assert.ok(!logBody.includes(bad), `記録に値が入らない: ${bad === os.userInfo().username ? '(ユーザー名)' : bad}`);
    // cwd が無くても workspace.current_dir で送れる
    const { cwd: _c, transcript_path: _t, ...ws } = input;
    const r2 = await runScript(JSON.stringify({ ...ws, rate_limits: { five_hour: { used_percentage: 52, resets_at: r5 } } }), s.port, { data });
    assert.equal(r2.code, 0);
    assert.equal(JSON.parse((await raw(s.port, '/building')).text).bar.quota?.fiveHour?.pct, 52);
  } finally { await s.close(); }
});

test('手がかりが無い・サーバーが落ちている・利用枠が無いときは、送れなかった原因を記録し、出力と終了コードは変えない', async () => {
  const data = path.join(dir, 'data-fail');
  const file = path.join(data, 'logs', 'statusline.log');
  const dead = await freePort();
  const cases = [
    [statusJson({ five_hour: { used_percentage: 10, resets_at: future() } }, {}), 'not_sent http=- reason=no_origin keys=model,rate_limits'],
    [statusJson({ five_hour: { used_percentage: 10, resets_at: future() } }), 'not_sent http=- reason=connect_ECONNREFUSED keys=model,cwd,rate_limits'],
    [JSON.stringify({ cwd: workCwd }), 'not_sent http=- reason=no_rate_limits keys=cwd'],
    ['not json', 'not_sent http=- reason=bad_stdin keys=-'],
    ['null', 'not_sent http=- reason=not_object keys=-'],
  ];
  for (const [input, want] of cases) {
    fs.rmSync(file, { force: true });
    const r = await runScript(input, dead, { data });
    assert.equal(r.code, 0, input);
    assert.equal(r.out, '', input);
    assert.equal(r.err, '', input);
    const log = fs.readFileSync(file, 'utf8');
    assert.equal(log.split('\n').filter(Boolean).length, 1, input);
    assert.ok(log.includes(want), `${input}\n${log}`);
    assert.ok(!log.includes(dir) && !log.includes(os.userInfo().username) && !/used_percentage|resets_at|pct/.test(log), '記録にパス・値を書かない');
  }
});

test('記録は上限(200KB)を超えたら古い方を切る', async () => {
  const data = path.join(dir, 'data-cap');
  const file = path.join(data, 'logs', 'statusline.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'old line\n'.repeat(30000)); // 約270KB
  const r = await runScript('not json', await freePort(), { data });
  assert.equal(r.code, 0);
  const log = fs.readFileSync(file, 'utf8');
  assert.ok(Buffer.byteLength(log) <= 200 * 1024, String(Buffer.byteLength(log)));
  assert.match(log, /^old line\n/);
  assert.match(log, /reason=bad_stdin keys=-\n$/);
});
