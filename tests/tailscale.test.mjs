import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.mjs';
import { parseTailscaleStatus, classifyRun, readTailscale, tailscaleView, cachedReader, STATE, STATUS_ARGS } from '../lib/tailscale.mjs';
import { showOutcome, tsLine } from '../public/remote-ui.js';

process.env.OFFICE_REMOTE = '1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-ts-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// tailscale status --json を模した出力(架空の機械名・アドレス)
const RUNNING = { BackendState: 'Running', TailscaleIPs: ['100.101.102.103', 'fd7a:115c:a1e0::1'], Self: { DNSName: 'my-pc.tail1234.ts.net.', TailscaleIPs: ['100.101.102.103'] } };

test('TS-1 状態の判定: 4つの状態と未知', () => {
  assert.equal(parseTailscaleStatus(RUNNING).state, STATE.CONNECTED);
  assert.equal(parseTailscaleStatus({ BackendState: 'Stopped' }).state, STATE.DISCONNECTED);
  assert.equal(parseTailscaleStatus({ BackendState: 'NeedsLogin' }).state, STATE.LOGIN);
  assert.equal(parseTailscaleStatus({ BackendState: 'Running', TailscaleIPs: [] }).state, STATE.DISCONNECTED);
  assert.equal(parseTailscaleStatus(null).state, STATE.UNKNOWN);
  assert.equal(classifyRun({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }).state, STATE.MISSING);
  assert.equal(classifyRun({ error: Object.assign(new Error('x'), { code: 1 }), stderr: 'failed to connect to local Tailscale service' }).state, STATE.DISCONNECTED);
  assert.equal(classifyRun({ error: Object.assign(new Error('x'), { code: 1 }), stdout: 'Logged out.' }).state, STATE.LOGIN);
  assert.equal(classifyRun({ error: Object.assign(new Error('t'), { killed: true }) }).state, STATE.UNKNOWN);
  assert.equal(classifyRun({ stdout: JSON.stringify(RUNNING) }).state, STATE.CONNECTED);
  assert.equal(classifyRun({ stdout: 'not json' }).state, STATE.UNKNOWN);
});

test('TS-2 URL の組み立て: つながっているときだけ IP:ポート。合言葉は含めない', () => {
  const v = tailscaleView(parseTailscaleStatus(RUNNING), { port: 4400 });
  assert.equal(v.address, '100.101.102.103:4400');
  assert.equal(v.message, 'Tailscale につながっています');
  assert.ok(!JSON.stringify(v).includes('?k='));
  assert.equal(tailscaleView({ state: STATE.DISCONNECTED }).address, undefined);
  assert.equal(tailscaleView({ state: STATE.DISCONNECTED }).message, 'Tailscale がつながっていません');
  assert.equal(tailscaleView({ state: STATE.LOGIN }).message, 'Tailscale にログインしてください');
});

test('TS-3 機械名は伏せ字の共通関数を通す', () => {
  const p = parseTailscaleStatus(RUNNING);
  assert.ok(!JSON.stringify(p).includes('my-pc'));
  assert.ok(!JSON.stringify(p).includes('ts.net'));
});

test('TS-4 禁止呼び出しなし: 呼ぶ引数は status --json だけ、ソースに他の操作が無い', async () => {
  const calls = [];
  const run = (cmd, args, _o, cb) => { calls.push([cmd, args]); cb(null, JSON.stringify(RUNNING), ''); };
  await readTailscale({ run, platform: 'linux', env: {} });
  assert.deepEqual(calls.map((c) => c[1]), [['status', '--json']]);
  assert.deepEqual([...STATUS_ARGS], ['status', '--json']);
  const code = ['../lib/tailscale.mjs', '../public/remote-ui.js', '../lib/remote-config.mjs'].map((f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(code, /['"`]\s*(up|down|serve|funnel|login|logout|set|ipn)\s*['"`]/);
  assert.doesNotMatch(code, /tailscale(?:\.exe)?['"`]?\s+(up|down|serve|funnel|login|logout|set)\b/i);
  assert.doesNotMatch(code, /net\s+start|sc\s+start|Start-Service|tailscale-ipn/i);
  const server = fs.readFileSync(new URL('../office-server.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(server, /tailscale(?:\.exe)?['"`]?\s+(up|serve|funnel|login)\b/i);
});

test('TS-5 入っていない: PATH に無ければ既定の場所も見て、どちらも無ければ入っていない', async () => {
  const tried = [];
  const run = (cmd, _a, _o, cb) => { tried.push(cmd); cb(Object.assign(new Error('nf'), { code: 'ENOENT' }), '', ''); };
  const r = await readTailscale({ run, platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' } });
  assert.equal(r.state, STATE.MISSING);
  assert.equal(tried.length, 2);
});

test('TS-6 画面の文言: ログイン切れ・未接続を出す。つながっていれば1行に宛先', () => {
  const base = { qrSvg: null, url: null };
  assert.match(showOutcome({ ...base, tailscale: { state: 'login-required', message: 'Tailscale にログインしてください' } }).reason, /Tailscale にログインしてください/);
  assert.match(showOutcome({ ...base, tailscale: { state: 'disconnected', message: 'Tailscale がつながっていません' } }).reason, /Tailscale がつながっていません/);
  assert.equal(tsLine({ state: 'connected', message: 'Tailscale につながっています', address: '100.64.0.1:4400' }), 'Tailscale につながっています(100.64.0.1:4400)');
});

test('TS-7 サーバー: 自分用にだけ状態が付き、撮影・標準の表示には出ない。10秒は読み直さない', async () => {
  let n = 0;
  const s = await startTestServer({ port: 0, allowedRoot: dir, tailscaleReader: async () => { n++; return parseTailscaleStatus({ BackendState: 'NeedsLogin' }); }, remoteFindIp: () => null });
  try {
    await s.enableRemote({ host: '127.0.0.1', token: 'test-token-0123456789abcdef', port: 0 });
    const own = await (await fetch(`http://127.0.0.1:${s.port}/remote-info`, { headers: { Cookie: 'mimamori_view=own' } })).json();
    assert.equal(own.tailscale.state, 'login-required');
    const std = await (await fetch(`http://127.0.0.1:${s.port}/remote-info`, { headers: { Cookie: 'mimamori_view=std' } })).json();
    assert.equal(std.tailscale, undefined);
    assert.equal(std.url, null);
    await fetch(`http://127.0.0.1:${s.port}/remote-info`, { headers: { Cookie: 'mimamori_view=own' } });
    assert.equal(n, 1);
  } finally { await s.close(); }
});

test('TS-8 cachedReader: 読み取りが失敗しても unknown を返し投げない', async () => {
  const r = cachedReader(async () => { throw new Error('boom'); });
  assert.equal((await r()).state, STATE.UNKNOWN);
});
