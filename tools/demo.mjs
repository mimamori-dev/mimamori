// デモモード: Claude Code が無くても、架空の台本(出社ラッシュ)で、架空の3フロア(第1〜第3開発部)が同時に動く様子を見られる。
// 使い方: node tools/demo.mjs   (OFFICE_PORT で変更。既定 4390 — 本番の 4317 とは別)
// 本物の文字起こし・~/.claude・作業フォルダは読まない。一時フォルダの demo プロジェクトだけを使い、終了時に片付ける。
// --floors N で架空のフロア数を 1〜8 にできる(7以上で「休みのフロアを畳む」を試せる)。
// DEMO_DURATION_SEC を指定すると、その秒数で自動終了する(撮影・検証用)。
// ブラウザは開かず URL を表示するだけ(開き方は呼び出し側に任せる)。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadScenario, loadFloors, replayFloors } from '../lib/demo-replay.mjs';
import { explainStartupError } from '../lib/startup-error.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const port = Number(process.env.OFFICE_PORT ?? 4390);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4317) {
  console.error('OFFICE_PORT は 1024〜65535 の整数で、本番の 4317 以外にしてください。');
  process.exit(1);
}
const base = `http://127.0.0.1:${port}`;

const tmp = path.join(os.tmpdir(), `mimamori-demo-${crypto.randomBytes(6).toString('hex')}`);
fs.mkdirSync(tmp, { recursive: true });
// 架空の3フロア(第1〜第3開発部)。設定・データはすべてこの一時フォルダの中だけ(終了時に消える)
const fi = process.argv.indexOf('--floors');
const floorCount = fi >= 0 ? Number(process.argv[fi + 1]) : undefined;
let floors;
try { floors = loadFloors(path.join(root, 'demo', 'floors.json'), floorCount); } catch (e) { console.error(e.message); process.exit(1); }
for (const f of floors) {
  fs.cpSync(path.join(root, 'projects', 'demo'), path.join(tmp, f.id), { recursive: true });
  fs.writeFileSync(path.join(tmp, f.id, 'project.json'), JSON.stringify({ id: f.id, name: f.name, color: '#f2c879', root: f.cwd }, null, 2));
}
const dataDir = path.join(tmp, '.data');
fs.mkdirSync(dataDir, { recursive: true });

let child = null;
let cleaned = false;
const ac = new AbortController();
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  ac.abort();
  try { child?.kill(); } catch { /* 既に終了 */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 次回の OS 掃除に任せる */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(0); });
process.on('exit', cleanup);

// サーバーはデモの起動(demo:true)にする: フロアの key が契約どおり demo-1〜3 になり、実際の hook のイベントは受けないため
const boot = `const { startServer } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'office-server.mjs')).href)}); await startServer({ port: ${port}, demo: true, dataDir: process.env.OFFICE_DATA_DIR, remoteAllowed: false });`;
child = spawn(process.execPath, ['--input-type=module', '-e', boot], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'pipe'],
  env: {
    ...process.env,
    OFFICE_PROJECTS_DIR: tmp,
    OFFICE_DATA_DIR: dataDir,
    OFFICE_PORT: String(port),
    OFFICE_DEMO_FLOORS: String(floors.length),
    OFFICE_NO_BROWSER: '1',
    OFFICE_REMOTE: '0', // デモは手元だけ
    OFFICE_APPROVAL_CONFIG: path.join(tmp, 'approval-config.json'),
  },
});
let errText = '';
child.stderr.on('data', (c) => { errText += c; });
child.on('exit', (code) => {
  if (cleaned) return;
  console.error(`サーバーが止まりました(${code})。${explainStartupError(errText, root)}`);
  cleanup();
  process.exit(1);
});

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${base}/projects`)).ok) return true; } catch { /* まだ */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

if (!(await waitReady())) {
  console.error(`サーバーが起動しませんでした。${explainStartupError(errText, root)}`);
  cleanup();
  process.exit(1);
}
console.log(`デモを再生中です(架空の台本。止めるには Ctrl+C)\n  ${base}/?demo=1`);

const dur = Number(process.env.DEMO_DURATION_SEC);
if (dur > 0) setTimeout(() => ac.abort(), dur * 1000).unref();

const send = async (floor, ev) => {
  await fetch(`${base}/demo-event?floor=${encodeURIComponent(floor.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev), signal: AbortSignal.timeout(5000) });
};
await replayFloors(loadScenario(path.join(root, 'demo', 'scenario-rush.json')), floors, { send, loop: true, signal: ac.signal });
cleanup();
