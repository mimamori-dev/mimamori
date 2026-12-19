// Tailscale の状態を「読むだけ」。呼ぶ命令は `tailscale status --json` の1種類だけ(つなぐ・設定を変える・公開する操作は、この本体に一切持たない)。
// 画面の「スマホで見る」に、つながっている/つながっていない/入っていない/ログイン切れ を出すために使う。
import { execFile } from 'node:child_process';
import path from 'node:path';
import { redactNetwork } from './redact.mjs';

export const STATE = { CONNECTED: 'connected', DISCONNECTED: 'disconnected', MISSING: 'not-installed', LOGIN: 'login-required', UNKNOWN: 'unknown' };
export const MESSAGE = {
  connected: 'Tailscale につながっています',
  disconnected: 'Tailscale がつながっていません',
  'not-installed': 'Tailscale が入っていません',
  'login-required': 'Tailscale にログインしてください',
  unknown: 'Tailscale の状態を確かめられません',
};
// 呼んでよい引数は、ここに挙げた1通りだけ(テストでも検査する)
export const STATUS_ARGS = Object.freeze(['status', '--json']);

const isTsIp = (a) => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(a);

/** `tailscale status --json` の中身(オブジェクト)を状態にする。detail: stopped(アプリは入っているが切っている)など */
export function parseTailscaleStatus(j) {
  if (!j || typeof j !== 'object') return { state: STATE.UNKNOWN };
  const b = typeof j.BackendState === 'string' ? j.BackendState : '';
  if (b === 'NeedsLogin' || b === 'NeedsMachineAuth') return { state: STATE.LOGIN };
  if (b === 'Running') {
    const ips = (Array.isArray(j.TailscaleIPs) ? j.TailscaleIPs : Array.isArray(j.Self?.TailscaleIPs) ? j.Self.TailscaleIPs : []).filter((a) => typeof a === 'string' && isTsIp(a));
    if (!ips.length) return { state: STATE.DISCONNECTED, detail: 'no-address' };
    const dns = typeof j.Self?.DNSName === 'string' ? j.Self.DNSName.replace(/\.$/, '') : '';
    return { state: STATE.CONNECTED, ip: ips[0], host: dns ? redactNetwork(dns) : null };
  }
  if (b === 'Stopped') return { state: STATE.DISCONNECTED, detail: 'stopped' };
  if (b === 'Starting') return { state: STATE.DISCONNECTED, detail: 'starting' };
  return { state: STATE.UNKNOWN };
}

/** コマンドの結果(失敗した理由・標準出力)から状態を決める */
export function classifyRun({ error = null, stdout = '', stderr = '' } = {}) {
  if (error) {
    if (error.code === 'ENOENT') return { state: STATE.MISSING };
    if (error.killed || error.signal) return { state: STATE.UNKNOWN, detail: 'timeout' };
    const t = `${stdout}\n${stderr}`;
    if (/logged out|needslogin|log in|login/i.test(t)) return { state: STATE.LOGIN };
    // サービスが動いていない(接続失敗)・止まっている
    return { state: STATE.DISCONNECTED, detail: 'no-service' };
  }
  try { return parseTailscaleStatus(JSON.parse(stdout)); } catch { return { state: STATE.UNKNOWN }; }
}

export function candidateCommands(env = process.env, platform = process.platform) {
  const out = ['tailscale'];
  if (platform === 'win32') for (const k of ['ProgramFiles', 'ProgramFiles(x86)']) if (env[k]) out.push(path.join(env[k], 'Tailscale', 'tailscale.exe'));
  if (platform === 'darwin') out.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  return out;
}

const runOnce = (cmd, run, timeoutMs) => new Promise((resolve) => {
  try { run(cmd, [...STATUS_ARGS], { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })); } catch (error) { resolve({ error, stdout: '', stderr: '' }); }
});

/** 状態を読む(失敗しても投げない)。PATH に無ければ既定のインストール先も見る */
export async function readTailscale({ run = execFile, timeoutMs = 3000, env = process.env, platform = process.platform } = {}) {
  let last = { state: STATE.MISSING };
  for (const cmd of candidateCommands(env, platform)) {
    const r = await runOnce(cmd, run, timeoutMs);
    const c = classifyRun(r);
    if (c.state !== STATE.MISSING) return c;
    last = c;
  }
  return last;
}

/** 自分用の画面に出す形。URL は、つながっているときだけ IP から組み立てる(合言葉は含めない) */
export function tailscaleView(info, { port = null } = {}) {
  const state = info?.state ?? STATE.UNKNOWN;
  const v = { state, message: MESSAGE[state] ?? MESSAGE.unknown };
  if (state === STATE.CONNECTED && info.ip) { v.address = port ? `${info.ip}:${port}` : info.ip; if (info.host) v.host = info.host; }
  return v;
}

/** 10秒だけ覚えておく読み取り(画面を開くたびに外部コマンドを起動しない) */
export function cachedReader(read = readTailscale, { ttlMs = 10_000, now = Date.now } = {}) {
  let at = -Infinity; let val = null; let pending = null;
  return () => {
    if (val && now() - at < ttlMs) return Promise.resolve(val);
    if (pending) return pending;
    pending = Promise.resolve().then(read).catch(() => ({ state: STATE.UNKNOWN })).then((r) => { val = r; at = now(); pending = null; return r; });
    return pending;
  };
}
