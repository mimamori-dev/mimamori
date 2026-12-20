// npm test の入口。ファイルごとに node --test を流し、同時実行は2まで(負荷で時間切れになるのを防ぐ)。
// 落ちたファイルは1回だけ流し直し、2回目に合格したら「負荷による不安定」として記録して合格扱い、2回とも落ちたら失敗。
// 1件ごとの上限(--test-timeout)に加え全体の上限も付け、外のプログラムを待って止まり続けないようにする。
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { rmSync } from 'node:fs';
import { runScheduled } from './helpers/schedule.mjs';
import { STAGE_LOG_ENV, buildAnnotation, readStageTail } from './helpers/stage-log.mjs';

const PER_TEST_MS = 60_000;
const TOTAL_MS = 20 * 60_000;
const CONCURRENCY = 2;
const HEAVY_LIMIT = 1; // 実ブラウザの試験(tag-overlap-dom*)は同時に1つ。Chrome が2つ動くと2コアの CI でサーバーが飢える

const dir = dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const files = (only.length ? only : readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort()).map((f) => (/[\\/]/.test(f) ? f : join(dir, f)));

const running = new Set();
let timedOut = false;
let runSeq = 0;
function runOne(file) {
  return new Promise((resolve) => {
    // 試験が段階ログを逐次書くファイル。時間切れで子が殺されても、落ちたあとに run-all が末尾を読んで注釈に載せる
    const stageFile = join(tmpdir(), `mimamori-stage-${process.pid}-${++runSeq}.log`);
    const child = spawn(process.execPath, ['--test', `--test-timeout=${PER_TEST_MS}`, `--test-concurrency=1`, file], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, [STAGE_LOG_ENV]: stageFile } });
    running.add(child);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { running.delete(child); const stage = readStageTail(stageFile); try { rmSync(stageFile, { force: true }); } catch { /* 一時ファイル */ } resolve({ ok: code === 0, out, stage }); });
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
const annotate = (level, name, r) => {
  if (!onGh) return;
  console.log(buildAnnotation(level, name, r.out, r.stage));
};
const flaky = [];
const failed = [];
async function runFile(file) {
  const name = file.split(/[\/]/).pop();
  let r = await runOne(file);
  if (!r.ok && !timedOut) {
    console.log(`--- 失敗: ${name}(1回だけ流し直します)\n${r.out.split('\n').filter((l) => /not ok|✖|Error|failed/i.test(l)).slice(0, 8).join('\n')}`);
    const first = r;
    const r2 = await runOne(file);
    if (r2.ok) { flaky.push(name); annotate('warning', name + '(流し直しで合格)', first); r = r2; } else r = r2;
  }
  if (r.ok) console.log(`ok ${name}`);
  else { failed.push(name); annotate('error', name, r); console.log(`NG ${name}\n${r.out}`); }
}
await runScheduled(files, runFile, { concurrency: CONCURRENCY, heavyLimit: HEAVY_LIMIT, stop: () => timedOut });
clearTimeout(timer);
console.log(`\n結果: ${files.length - failed.length}/${files.length} ファイル合格`);
if (flaky.length) console.log(`負荷による不安定(流し直しで合格): ${flaky.join(', ')}`);
if (failed.length) console.log(`失敗: ${failed.join(', ')}`);
process.exit(failed.length || timedOut ? 1 : 0);
