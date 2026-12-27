#!/usr/bin/env node
// mimamori コマンドの入口(npm i -g mimamori、または git clone したフォルダで node bin/mimamori.mjs)。空きポートを選び、データは利用者の設定フォルダに置き、ブラウザを開く。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redactText } from '../lib/redact.mjs';
import { configDir, writePort, clearPort } from '../lib/install-info.mjs';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFERRED_PORT = 4317; // hook や tools の既定。空いていればこれを使う

export { configDir };

const canListen = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});
const anyFreePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
export async function pickPort(preferred = PREFERRED_PORT, probe = canListen, fallback = anyFreePort) {
  return (await probe(preferred)) ? preferred : fallback();
}

// 初回だけ、同梱のサンプル(demo)とひな形(_template)を設定フォルダへ写す。以後は利用者の編集を壊さない
export function seedProjects(dest, src = path.join(pkgDir, 'projects')) {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) return false;
  fs.mkdirSync(dest, { recursive: true });
  for (const name of ['demo', '_template']) {
    if (fs.existsSync(path.join(src, name))) fs.cpSync(path.join(src, name), path.join(dest, name), { recursive: true });
  }
  return true;
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const c = spawn(cmd, args, { stdio: 'ignore', detached: true });
    c.on('error', () => {}); // 開けない環境(SSH 等)では URL の表示だけで足りる
    c.unref();
  } catch { /* 同上 */ }
}

const HELP = `使い方: mimamori [--port 番号] [--no-open] [--demo]
       mimamori hooks [--user | --project <フォルダ>] [--dry-run] [--yes] [--uninstall] [--with-approval-gate]
(git clone したフォルダでは mimamori の代わりに node bin/mimamori.mjs)
  --port N     使うポート(省略時は ${PREFERRED_PORT}、使用中なら空きポート。--demo のときは 4390 から)
  --no-open    ブラウザを自動で開かない
  --demo       架空の台本を流すデモを起動する(Claude Code も設定も不要。保存先は一時フォルダで、終了時に消える)
  --help       この説明
  --version    バージョン
  hooks        Claude Code に hook と利用枠の表示を入れる(npx mimamori hooks --user だけで入ります。npm i -g は不要)
               --user も --project も付けないと、今いるフォルダの .claude/settings.json に絶対パスが入ります。ふだんは --user をお勧めします
データの保存先: MIMAMORI_HOME(省略時は利用者の設定フォルダ)`;

// デモ: 同梱の tools/demo.mjs(架空の台本・一時フォルダだけ使う)を、空きポートで起動して URL を知らせる。実データ・設定フォルダには触らない
async function runDemo(port, open) {
  if (port === PREFERRED_PORT) { console.error('--demo は本番用の 4317 を避けて、別のポートを使ってください'); return 2; }
  const usePort = port ?? await pickPort(4390);
  const child = spawn(process.execPath, [path.join(pkgDir, 'tools', 'demo.mjs')], { env: { ...process.env, OFFICE_PORT: String(usePort) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let opened = false;
  const forward = (stream, sink) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { sink(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
  };
  forward(child.stdout, (line) => {
    // 自分の 127.0.0.1 の URL(?demo=1 を含む)は、クエリ伏せ字にかけない。ほかの行は伏せ字を通す
    const m = /(http:\/\/127\.0\.0\.1:\d+\/\?demo=1)/.exec(line);
    console.log(m ? line : redactText(line));
    if (m && !opened) { opened = true; if (open) openBrowser(m[1]); }
  });
  forward(child.stderr, (line) => console.error(redactText(line)));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  return new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 0)));
}

async function main(argv) {
  if (argv[0] === 'hooks') {
    const { main: hooksMain } = await import('../tools/install-hooks.mjs');
    return hooksMain(argv.slice(1));
  }
  let port = null;
  let open = true;
  let demo = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { console.log(HELP); return 0; }
    if (a === '--version' || a === '-v') { console.log(JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version); return 0; }
    if (a === '--no-open') open = false;
    else if (a === '--demo') demo = true;
    else if (a === '--port') { port = Number(argv[++i]); if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('--port には 1〜65535 の数を指定してください'); return 2; } }
    else { console.error(`不明な引数: ${redactText(a)}\n${HELP}`); return 2; }
  }
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) { console.error(`Node.js 20 以上が必要です(現在 ${process.versions.node})`); return 1; }

  console.log('起動しています…(初回は数秒かかります)'); // 起動の間、何も出ない時間を作らない
  if (demo) return runDemo(port, open);
  const root = configDir();
  const dataDir = path.join(root, 'data');
  const projectsDir = path.join(root, 'projects');
  fs.mkdirSync(dataDir, { recursive: true });
  seedProjects(projectsDir);
  const usePort = port ?? await pickPort();

  const env = { ...process.env, OFFICE_PORT: String(usePort), OFFICE_DATA_DIR: dataDir, OFFICE_PROJECTS_DIR: projectsDir, OFFICE_PROJECT_ROOT: process.env.OFFICE_PROJECT_ROOT || process.cwd() };
  const child = spawn(process.execPath, [path.join(pkgDir, 'office-server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  writePort(usePort); // hook が同じポートへ送れるように
  child.on('exit', () => clearPort(usePort));
  // 子のログも伏せ字を通してから出す(パス・認証情報を端末に残さない)
  const forward = (stream, sink) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { sink(redactText(buf.slice(0, i))); buf = buf.slice(i + 1); }
    });
    stream.on('end', () => { if (buf) sink(redactText(buf)); });
  };
  let opened = false;
  forward(child.stdout, (line) => {
    console.log(line);
    const m = /Mimamori: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(line);
    if (m && !opened) {
      opened = true;
      console.log(`ブラウザで ${m[1]} を開いてください(データ保存先: ${redactText(root)})`);
      if (open) openBrowser(m[1]);
    }
  });
  forward(child.stderr, (line) => console.error(line));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  return new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 0)));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
