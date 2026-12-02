#!/usr/bin/env node
// CI(Windows / macOS / Linux)用の起動テスト。別ポートでサーバーを起動し、応答・伏せ字・画面のスクリーンショットを確かめる。
// 使い方: node tools/ci-smoke.mjs [--port 4450] [--screenshot <出力png>] [--require-screenshot]
// データはすべて架空。HOME は空の一時フォルダにして、実在の利用者のデータを読まない。
// ログ・スクリーンショットに出す文字列は、画面と同じ伏せ字(lib/redact.mjs)を必ず通す。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactText } from '../lib/redact.mjs';
import { findChrome } from '../lib/platform.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const port = Number(arg('--port') ?? 4450);
const shotPath = arg('--screenshot');
const requireShot = process.argv.includes('--require-screenshot');
const log = (...a) => console.log(redactText(a.join(' ')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (ok, name, detail = '') => { log(`${ok ? 'OK' : 'NG'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failures.push(name); };

async function get(p, ms = 3000) {
  return fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(ms) });
}
async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await get('/health', 500); if (r.ok) return await r.json(); } catch { /* まだ */ }
    await sleep(250);
  }
  return null;
}
// /events(SSE)を少し読んで、届いた文字列を返す
async function readEvents(ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let text = '';
  try {
    const r = await fetch(`http://127.0.0.1:${port}/events`, { signal: ctl.signal });
    for await (const c of r.body) text += Buffer.from(c).toString('utf8');
  } catch { /* 時間切れで中断 */ }
  clearTimeout(timer);
  return text;
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-ci-'));
const env = { ...process.env, HOME: home, USERPROFILE: home, OFFICE_PORT: String(port), OFFICE_NO_BROWSER: '1' };
for (const k of ['OFFICE_REMOTE', 'OFFICE_PROJECT_ROOT', 'OFFICE_PROJECTS_DIR']) delete env[k];
const server = spawn(process.execPath, [path.join(root, 'office-server.mjs')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverOut = '';
server.stdout.on('data', (d) => { serverOut += d; });
server.stderr.on('data', (d) => { serverOut += d; });

try {
  const h = await waitHealth();
  check(!!h?.ok, '/health が応答する', h ? '' : redactText(serverOut.slice(-500)));
  if (h?.ok) {
    const top = await get('/');
    check(top.status === 200 && /html/.test(top.headers.get('content-type') ?? ''), '/ が HTML を返す');
    check((await get('/shared/redact.mjs')).status === 200, '/shared/redact.mjs を配る');
    check((await get('/projects')).status === 200, '/projects が応答する');
    check((await get('/health', 1000)).headers.get('content-type')?.includes('json') === true, '/health は JSON');

    // 伏せ字: 架空のパス・メール・認証情報を含む指示を送り、画面向けの出口(SSE)に残らないことを確かめる
    const ev = { ts: Date.now(), kind: 'prompt', agentId: null, agentType: null, text: '/home/example/work/a.txt を見て x@example.com へ', title: 'ダミーの依頼', body: 'API_KEY=abcdef123456', transcriptPath: null, agentTranscriptPath: null };
    const reading = readEvents(1500);
    await sleep(300);
    const posted = await fetch(`http://127.0.0.1:${port}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev) });
    check(posted.status < 300, '/event を受け付ける', String(posted.status));
    const sse = await reading;
    check(sse.includes('ダミーの依頼'), 'SSE にイベントが届く');
    check(!/home\/example|x@example\.com|abcdef123456/.test(sse), 'SSE に架空のパス・メール・認証情報が残らない');

    // 画面用の動き(架空のデモ)を流して、スクリーンショットに人が映るようにする
    spawnSync(process.execPath, [path.join(root, 'tools', 'send-demo-events.mjs'), '--keep'], { env: { ...env, DEMO_INTERVAL_MS: '30' }, timeout: 60_000, windowsHide: true });

    if (shotPath) {
      const chrome = findChrome();
      if (!chrome) { log(`${requireShot ? 'NG' : '注意'} Chrome が見つからないため、スクリーンショットを撮りません`); if (requireShot) failures.push('chrome'); }
      else {
        fs.mkdirSync(path.dirname(path.resolve(shotPath)), { recursive: true });
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-chrome-'));
        const flags = ['--headless=new', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1280,800', '--timeout=8000', `--screenshot=${path.resolve(shotPath)}`];
        if (process.platform === 'linux') flags.push('--no-sandbox'); // CI の root・コンテナではサンドボックスが使えない
        const r = spawnSync(chrome, [...flags, `http://127.0.0.1:${port}/`], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
        fs.rmSync(profile, { recursive: true, force: true });
        const ok = fs.existsSync(shotPath) && fs.statSync(shotPath).size > 1000;
        if (requireShot) check(ok, 'スクリーンショットを撮れる', ok ? `${fs.statSync(shotPath).size} bytes` : redactText(String(r.stderr ?? '').slice(-300)));
        else log(ok ? `OK スクリーンショット ${fs.statSync(shotPath).size} bytes` : `注意 スクリーンショットは撮れませんでした: ${redactText(String(r.stderr ?? '').slice(-300))}`);
      }
    }
  }
} finally {
  // 終了。Windows は子まで止める
  try { if (process.platform === 'win32' && server.pid) spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { windowsHide: true }); else server.kill('SIGTERM'); } catch { /* 既に終了 */ }
  await sleep(300);
  fs.rmSync(home, { recursive: true, force: true });
}
log(failures.length ? `ci-smoke: 失敗 ${failures.length} 件(${failures.join(', ')})` : 'ci-smoke: すべて OK');
process.exit(failures.length ? 1 : 0);
