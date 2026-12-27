import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// hook は作業を止めてはいけないので、何が起きても例外・出力・非0終了を出さない
const pkgDir = path.dirname(fileURLToPath(import.meta.url));
// lib が壊れていても hook は止めない(読めなければ従来どおり OFFICE_PORT か 4317)
const info = await import('./lib/install-info.mjs').catch(() => null);
const port = info ? info.resolvePort({ pkgDir }) : Number(process.env.OFFICE_PORT ?? 4317);
const base = `http://127.0.0.1:${port}`;
// import.meta.url 基準にする(cwd や日本語を含むパスに依存しない)
const serverPath = fileURLToPath(new URL('./office-server.mjs', import.meta.url));
// --project <id> で、このhookがどのプロジェクトのものかを宣言する。省略時は送らない(サーバーが demo として扱う)
const projectArg = (() => { const i = process.argv.indexOf('--project'); return i > 0 && typeof process.argv[i + 1] === 'string' ? process.argv[i + 1] : null; })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function health(timeoutMs) {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

function detach(cmd, args, env) {
  const p = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, ...(env ? { env } : {}) });
  p.on('error', () => {});
  p.unref();
}

async function ensureServerAndBrowser() {
  // 接続拒否(サーバーが止まっている)は数十ミリ秒で返る。長引くのは、応答しない相手がポートを持っているときの待ちだけなので、
  // 起動待ちの合計を2秒までで打ち切る(以前は最悪で約8秒。SessionStart は会話の開始を待たせるため)。間に合わなければ、この1件の送信をあきらめる
  let h = await health(300);
  if (!h) {
    detach(process.execPath, [serverPath], info?.serverEnv({ pkgDir, port }));
    const until = Date.now() + 2000;
    while (!h && Date.now() < until) {
      await sleep(50);
      h = await health(Math.max(50, Math.min(200, until - Date.now())));
    }
  }
  if (h && h.clients === 0 && !process.env.OFFICE_NO_BROWSER) {
    // OS ごとの起動コマンドは platform.mjs に集約。読めなくても hook は止めない(ブラウザが開かないだけ)
    try {
      const { browserOpenSpec } = await import('./lib/platform.mjs');
      const s = browserOpenSpec(`${base}/`);
      detach(s.cmd, s.args);
    } catch { /* 開けなくてよい */ }
  }
}

try {
  const raw = await readStdin();
  const input = JSON.parse(raw);
  // 静的 import だと lib の構文エラーで終了コード1になるので、ここで読んで失敗も握りつぶす。
  // 送る本体は lib の共通関数で作る(宣言・cwd・起動場所・会話の鍵・重複の見分け。サーバーが cwd・transcript から導いた階と食い違えば捨てる)。認証情報らしい文字列は送る前に伏せる
  const { buildHookEvent, isRecordablePostTool } = await import('./lib/hook-payload.mjs');
  // PostToolUse は Bash と Write/Edit 以外なら何もしない(未知の形でも落ちない)
  if (input && typeof input === 'object' && input.hook_event_name === 'PostToolUse' && !isRecordablePostTool(input)) process.exit(0);
  const ev = buildHookEvent(input, { now: Date.now(), project: projectArg, raw, env: process.env });
  if (ev) {
    if (ev.kind === 'session_start') await ensureServerAndBrowser();
    await fetch(`${base}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(1500), // 500ms だと混雑時に合図が捨てられ、作業中が出なかった(12/19)
    });
  }
} catch { /* 送れなくても作業は続ける */ }
process.exitCode = 0;
