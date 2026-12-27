// statusLine コマンド: 利用枠(5時間・週間)の使用率と回復時刻だけをオフィスへ送る。
// ステータス行には何も出さず、失敗しても必ず終了コード0・1秒以内に終わる。
// サーバー(本番は strict)はフロアの手がかり(cwd・transcript)の無いイベントを 400 で捨てるので、statusLine の入力にある cwd と transcript_path を付けて送る。
// 結果は1行ずつ記録する(データの場所の logs/statusline.log)。パス・トークン・利用枠の値は書かない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 既定は従来どおり。負荷の高いテスト機でだけ環境変数で延ばす
const sendMs = Number(process.env.OFFICE_SEND_TIMEOUT_MS) || 800;
const LOG_MAX = 200 * 1024;
const LOG_KEEP = 100 * 1024;

// サーバーと同じ決め方(OFFICE_DATA_DIR、無ければ本体の data/)。書けなければ OS の一時フォルダ
const here = path.dirname(fileURLToPath(import.meta.url));
// npx hooks の永続コピーから動くときは、bin の記録したポートと設定フォルダの data を使う(読めなければ従来どおり)
const info = await import('../lib/install-info.mjs').catch(() => null);
const port = info ? info.resolvePort({ pkgDir: path.join(here, '..') }) : Number(process.env.OFFICE_PORT ?? 4317);
const dataDir = process.env.OFFICE_DATA_DIR ? path.resolve(process.env.OFFICE_DATA_DIR) : (info?.isInstalledPackage(path.join(here, '..')) ? path.join(info.configDir(), 'data') : path.join(here, '..', 'data'));
const logDirs = [path.join(dataDir, 'logs'), path.join(os.tmpdir(), 'mimamori')];

let inputKeys = [];
let logged = false;
// result: sent / not_sent。reason は決まった語だけ。keys は stdin の最上位のキー名だけ(値は書かない)
function record(result, http, reason) {
  if (logged) return;
  logged = true;
  const keys = inputKeys.filter((k) => /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, 30).join(',') || '-';
  const line = `${new Date().toISOString()} ${result} http=${http ?? '-'} reason=${reason} keys=${keys}\n`;
  for (const dir of logDirs) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'statusline.log');
      fs.appendFileSync(file, line);
      if (fs.statSync(file).size > LOG_MAX) {
        const buf = fs.readFileSync(file);
        const tail = buf.subarray(buf.length - LOG_KEEP);
        const nl = tail.indexOf(10);
        fs.writeFileSync(file, nl >= 0 ? tail.subarray(nl + 1) : tail);
      }
      return;
    } catch { /* 次の場所へ */ }
  }
}

let stage = 'stdin';
setTimeout(() => { record('not_sent', null, `timeout_${stage}`); process.exit(0); }, sendMs + 200).unref();

const win = (w) => (w && typeof w === 'object' ? { pct: w.used_percentage, resetsAt: w.resets_at } : null);
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);

try {
  let input;
  try {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    input = undefined;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    record('not_sent', null, input === undefined ? 'bad_stdin' : 'not_object');
  } else {
    inputKeys = Object.keys(input);
    const rl = input.rate_limits;
    const fiveHour = win(rl?.five_hour);
    const sevenDay = win(rl?.seven_day);
    const cwd = str(input.cwd) ?? str(input.workspace?.current_dir) ?? str(input.workspace?.project_dir);
    const transcriptPath = str(input.transcript_path);
    if (!fiveHour && !sevenDay) record('not_sent', null, 'no_rate_limits');
    else if (!cwd && !transcriptPath) record('not_sent', null, 'no_origin');
    else {
      stage = 'send';
      try {
        const res = await fetch(`http://127.0.0.1:${port}/event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ts: Date.now(), kind: 'quota', agentId: null, agentType: null, text: '', title: '', fiveHour, sevenDay, ...(cwd ? { cwd } : {}), ...(transcriptPath ? { transcriptPath } : {}) }),
          signal: AbortSignal.timeout(sendMs),
        });
        record(res.ok ? 'sent' : 'not_sent', res.status, res.ok ? 'ok' : 'rejected');
      } catch (e) {
        const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
        const code = typeof e?.cause?.code === 'string' && /^[A-Z_]{1,30}$/.test(e.cause.code) ? e.cause.code : 'error';
        record('not_sent', null, timedOut ? 'timeout_send' : `connect_${code}`);
      }
    }
  }
} catch { record('not_sent', null, 'unexpected'); /* 何があっても画面には出さない */ }
process.exit(0);
