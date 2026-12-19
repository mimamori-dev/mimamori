// 4317 は「ライブ専用」。テスト・確かめ・デモのサーバーが 4317 を取って、本物の hook の合図を横取りするのを防ぐ。
// 公開版の利用者は 4317 が既定なので、この PC に「予約」の印があるときだけ働く:
//   環境変数 OFFICE_RESERVE_LIVE_PORT=1、または ~/.mimamori/reserve-live-port というファイルがあるとき。
// 予約されている PC では、OFFICE_LIVE=1 を付けた起動(本番用の起動スクリプトなど)だけが 4317 を使える。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LIVE_PORT = 4317;

export function portGuardDecision({ port, env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (Number(port) !== LIVE_PORT) return { ok: true };
  if (env.OFFICE_LIVE === '1') return { ok: true };
  const reserved = env.OFFICE_RESERVE_LIVE_PORT === '1' || exists(path.join(home, '.mimamori', 'reserve-live-port'));
  if (!reserved) return { ok: true };
  return { ok: false, reason: `ポート ${LIVE_PORT} はライブ専用です(OFFICE_LIVE=1 が無い起動は拒否しました)。試験・確かめ・デモは別のポートと架空のデータで起動してください。` };
}

// 拒否したら stderr と記録ファイルに1行残し、code='EPORTGUARD' の Error を投げる(記録の失敗は無視)
export function assertPortAllowed(opts = {}) {
  const d = portGuardDecision(opts);
  if (d.ok) return;
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const file = env.OFFICE_PORT_GUARD_LOG || path.join(home, '.mimamori', 'port-guard.log');
  const line = `${new Date((opts.now ?? Date.now)()).toISOString()} 拒否 port=${opts.port} pid=${process.pid} 起動=${path.basename(process.argv[1] ?? '?')}`;
  try { console.error(`${d.reason} ${line}`); } catch { /* ignore */ }
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${line}\n`); } catch { /* 記録できなくても拒否は続ける */ }
  const e = new Error(d.reason);
  e.code = 'EPORTGUARD';
  throw e;
}
