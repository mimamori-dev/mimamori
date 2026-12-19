// npm test の入口。ファイルごとに node --test を流し、同時実行は2まで(負荷で時間切れになるのを防ぐ)。
// 落ちたファイルは1回だけ流し直し、2回目に合格したら「負荷による不安定」として記録して合格扱い、2回とも落ちたら失敗。
// 1件ごとの上限(--test-timeout)に加え全体の上限も付け、外のプログラムを待って止まり続けないようにする。
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PER_TEST_MS = 60_000;
const TOTAL_MS = 20 * 60_000;
const CONCURRENCY = 2;

const dir = dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const files = (only.length ? only : readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort()).map((f) => (/[\\/]/.test(f) ? f : join(dir, f)));

const running = new Set();
let timedOut = false;
function runOne(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', `--test-timeout=${PER_TEST_MS}`, `--test-concurrency=1`, file], { stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { running.delete(child); resolve({ ok: code === 0, out }); });
  });
}

function killAll() {
  for (const c of running) {
    // Windows は子孫まで止めないと、テストが起動したプロセスが残る
    if (process.platform === 'win32' && c.pid) spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else c.kill('SIGKILL');
  }
}
const timer = setTimeout(() => {
  timedOut = true;
  console.error(`全体の上限時間(${TOTAL_MS / 60_000}分)を超えたため、テストを打ち切ります`);
  killAll();
  setTimeout(() => process.exit(1), 1500);
}, TOTAL_MS);

// GitHub Actions では、失敗の理由を注釈(annotation)にも出す。ログ本文は未ログインでは読めないが、注釈は公開 API で読めるため、CI の赤の原因を後から確かめられる
const onGh = process.env.GITHUB_ACTIONS === 'true';
const reason = (out) => out.split('\n').filter((l) => /^\s*(✖|AssertionError|TypeError|Error|not ok|error:|failureType:|cause:|message:)|ERR_|expected|actual|timed out/.test(l)).slice(0, 8).join('\n').slice(0, 1200);
const annotate = (level, name, out) => {
  if (!onGh) return;
  const esc = (v) => v.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::${level} title=${esc(name).replace(/[:,]/g, '_')}::${esc(reason(out) || '(理由の行なし。出力の末尾) ' + out.slice(-400))}`);
};
const flaky = [];
const failed = [];
let next = 0;
async function worker() {
  while (next < files.length && !timedOut) {
    const file = files[next++];
    const name = file.split(/[\/]/).pop();
    let r = await runOne(file);
    if (!r.ok && !timedOut) {
      console.log(`--- 失敗: ${name}(1回だけ流し直します)\n${r.out.split('\n').filter((l) => /not ok|✖|Error|failed/i.test(l)).slice(0, 8).join('\n')}`);
      const first = r.out;
      const r2 = await runOne(file);
      if (r2.ok) { flaky.push(name); annotate('warning', name + '(流し直しで合格)', first); r = r2; } else r = r2;
    }
    if (r.ok) console.log(`ok ${name}`);
    else { failed.push(name); annotate('error', name, r.out); console.log(`NG ${name}\n${r.out}`); }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
clearTimeout(timer);
console.log(`\n結果: ${files.length - failed.length}/${files.length} ファイル合格`);
if (flaky.length) console.log(`負荷による不安定(流し直しで合格): ${flaky.join(', ')}`);
if (failed.length) console.log(`失敗: ${failed.join(', ')}`);
process.exit(failed.length || timedOut ? 1 : 0);
