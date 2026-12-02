import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// 画面の「読み上げの設定」から、同じPC の VOICEVOX エンジンを起動・停止する(任意機能)。
// - 実行ファイルは、決まった場所(インストール先)か環境変数 OFFICE_VOICEVOX_EXE だけから探す。画面や外からは指定できない。
// - 起動するときの宛先は 127.0.0.1 だけ(--host 127.0.0.1)。
// - 止められるのは「このツールが起動したもの」だけ。ほかの手段で起動した VOICEVOX は止めない。
// - パスは画面に返さない(状態は 見つかる/動いている/このツールが起動した、の真偽だけ)。

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// 実行ファイルの場所を探す。見つからなければ null
export function findEngineExe({ env = process.env, platform = process.platform } = {}) {
  const fromEnv = env.OFFICE_VOICEVOX_EXE;
  if (typeof fromEnv === 'string' && fromEnv) return path.isAbsolute(fromEnv) && isFile(fromEnv) ? fromEnv : null; // 指定があれば、それだけを見る
  if (platform === 'darwin') { // アプリ版に同梱のエンジン(標準の置き場所だけ見る)
    const c = ['/Applications/VOICEVOX.app/Contents/Resources/vv-engine/run'];
    if (env.HOME) c.push(path.join(env.HOME, 'Applications', 'VOICEVOX.app', 'Contents', 'Resources', 'vv-engine', 'run'));
    return c.find(isFile) ?? null;
  }
  if (platform !== 'win32') return null; // Linux は環境変数での指定だけ(配布形態が多く、決め打ちしない)
  const cands = [];
  const local = env.LOCALAPPDATA;
  if (local) {
    // エンジンだけの配布(voicevox_engine\windows-cpu\run.exe など)
    const eng = path.join(local, 'voicevox_engine');
    if (isDir(eng)) {
      try { for (const d of fs.readdirSync(eng).filter((n) => /^windows-/i.test(n)).sort()) cands.push(path.join(eng, d, 'run.exe')); } catch { /* 読めない */ }
    }
    cands.push(path.join(local, 'Programs', 'VOICEVOX', 'vv-engine', 'run.exe')); // アプリ版に同梱のエンジン
  }
  if (env.ProgramFiles) cands.push(path.join(env.ProgramFiles, 'VOICEVOX', 'vv-engine', 'run.exe'));
  return cands.find(isFile) ?? null;
}

export function createVoicevoxLauncher({ baseUrl = 'http://127.0.0.1:50021', exe = undefined, args = undefined, probeMs = 800, env = process.env, platform = process.platform, spawnFn = spawn } = {}) {
  const u = new URL(baseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error('VOICEVOX の宛先は同じPC(127.0.0.1)だけです');
  const port = u.port || '50021';
  const base = u.origin;
  let child = null; // このツールが起動したプロセス
  let starting = false;

  const resolveExe = () => (exe !== undefined ? exe : findEngineExe({ env, platform }));
  const argv = () => args ?? ['--host', '127.0.0.1', '--port', String(port)];

  async function isRunning() {
    try {
      const r = await fetch(`${base}/version`, { signal: AbortSignal.timeout(probeMs), redirect: 'error' });
      await r.arrayBuffer();
      return r.ok;
    } catch { return false; }
  }

  function killChild() {
    const c = child;
    if (!c) return;
    child = null;
    starting = false;
    try {
      if (platform === 'win32' && c.pid) spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
      else c.kill();
    } catch { /* すでに終わっている */ }
  }

  return {
    async status() {
      const running = await isRunning();
      if (running) starting = false;
      return { available: !!resolveExe(), running, managed: !!child, starting: starting && !running };
    },
    // 戻り値: { ok, state: 'running' | 'starting' | 'not-found' | 'failed' }
    async start() {
      if (await isRunning()) return { ok: true, state: 'running' };
      if (child) return { ok: true, state: 'starting' }; // 起動中(二重起動しない)
      const file = resolveExe();
      if (!file) return { ok: false, state: 'not-found' };
      try {
        const c = spawnFn(file, argv(), { cwd: path.dirname(file), stdio: 'ignore', windowsHide: true, shell: false });
        child = c;
        starting = true;
        c.on('exit', () => { if (child === c) { child = null; starting = false; } });
        c.on('error', () => { if (child === c) { child = null; starting = false; } });
        return { ok: true, state: 'starting' };
      } catch { child = null; starting = false; return { ok: false, state: 'failed' }; }
    },
    // このツールが起動したものだけ止める。戻り値: { ok, state: 'stopped' | 'not-managed' | 'not-running' }
    async stop() {
      if (child) { killChild(); return { ok: true, state: 'stopped' }; }
      return { ok: false, state: (await isRunning()) ? 'not-managed' : 'not-running' };
    },
    // サーバーを閉じるとき: このツールが起動したものを残さない
    dispose() { killChild(); },
  };
}
