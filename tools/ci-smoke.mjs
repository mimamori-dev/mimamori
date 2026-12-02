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
// /events(SSE)を少し読んで、届いた文字列を返す。本番の起動(strict)ではフロアが cwd から自動で決まるので、floor で宛先を指す
async function readEvents(ms, floor) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let text = '';
  try {
    const r = await fetch(`http://127.0.0.1:${port}/events?floor=${encodeURIComponent(floor)}`, { signal: ctl.signal, headers: { Cookie: 'mimamori_view=own' } }); // 標準の表示は題名を伏せるので、中身を確かめる「自分用の表示」で読む
    for await (const c of r.body) text += Buffer.from(c).toString('utf8');
  } catch { /* 時間切れで中断 */ }
  clearTimeout(timer);
  return text;
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-ci-'));
// 架空の作業フォルダ(架空の HOME の下)。.git を置いてプロジェクトの根をここに固定する。実在のパス・ユーザー名は使わない
const fakeCwd = path.join(home, 'work', 'ci-smoke-project');
fs.mkdirSync(path.join(fakeCwd, '.git'), { recursive: true });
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
    // 本番と同じ strict の起動では、cwd が無いイベントは 400 で捨てられる。実際の hook と同じく cwd を付ける
    const ev = { ts: Date.now(), cwd: fakeCwd, kind: 'prompt', agentId: null, agentType: null, text: '/home/example/work/a.txt を見て x@example.com へ', title: 'ダミーの依頼', body: 'API_KEY=abcdef123456', transcriptPath: null, agentTranscriptPath: null };
    // フロアは最初のイベントで自動に作られる。送る前後の /projects を比べて、増えたフロアの ID を調べてから SSE を読む
    const before = new Set((await (await get('/projects')).json()).map((f) => f?.id));
    const posted = await fetch(`http://127.0.0.1:${port}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev) });
    check(posted.status < 300, '/event を受け付ける', String(posted.status));
    const floors = await (await get('/projects')).json();
    const floorId = floors.find((f) => typeof f?.id === 'string' && !before.has(f.id))?.id;
    check(!!floorId, '/projects に自動で決まったフロアが増える', `${before.size} -> ${floors.length}`);
    const sse = floorId ? await readEvents(1500, floorId) : '';
    check(sse.includes('ダミーの依頼'), 'SSE にイベントが届く');
    check(!/home\/example|x@example\.com|abcdef123456/.test(sse), 'SSE に架空のパス・メール・認証情報が残らない');

    // 画面用の動き(架空のデモ)を流して、スクリーンショットに人が映るようにする
    const demo = spawnSync(process.execPath, [path.join(root, 'tools', 'send-demo-events.mjs'), '--keep'], { encoding: 'utf8', env: { ...env, DEMO_INTERVAL_MS: '30', OFFICE_DEMO_CWD: fakeCwd }, timeout: 60_000, windowsHide: true });
    check(demo.status === 0, 'デモのイベントがすべて受け付けられる', demo.status === 0 ? '' : redactText(String(demo.stderr ?? demo.stdout ?? '').slice(-200)));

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
