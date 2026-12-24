// 名札の DOM 試験ハーネスの送信の並列化と所要時間の計測(workerEvents / runPerWorker / createTimer)の単体試験。ブラウザは使わない。
// 担当ごとの送信を並列にして、直列48回(CI の遅い環境で60秒の上限を食う)を減らす。同じ担当の中の順序は保つ。
import assert from 'node:assert/strict';
import test from 'node:test';
import { SEND_CONCURRENCY, createTimer, descendantPids, lowerTreePriority, parseSendConcurrency, runPerWorker, workerEvents } from './helpers/tag-dom-harness.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('workerEvents: 依頼 → 開始 の順で、担当の番号ごとに決まる', () => {
  const ev = workerEvents(0);
  assert.deepEqual(ev.map((e) => e.kind), ['delegate', 'subagent_start']);
  assert.equal(ev[1].agentId, 'a-0');
  assert.equal(workerEvents(20)[1].agentType, 'extra-20'); // 名簿外
});

test('runPerWorker: 担当どうしは並列、同じ担当の中は順序を保つ', async () => {
  const log = []; let running = 0, maxRunning = 0;
  const send = async (ev) => {
    running++; maxRunning = Math.max(maxRunning, running);
    await sleep(ev.kind === 'delegate' ? 30 : 5); // 先の送信が遅くても、同じ担当の次はそれを追い越さない
    log.push(`${ev.agentId ?? ev.targetType}:${ev.kind}`);
    running--;
  };
  await runPerWorker([0, 1, 2, 3, 4, 5].map((i) => workerEvents(i)), send);
  // 時間ではなく同時実行数で並列を確かめる(遅い CI でも揺れない)。直列なら常に1
  assert.ok(maxRunning >= 2 && maxRunning <= SEND_CONCURRENCY, `並列に動き、同時は ${SEND_CONCURRENCY} 人まで(同時 ${maxRunning})`);
  // 担当ごとに、実際に完了した順が 依頼 → 開始 であること(依頼が遅くても開始が追い越さない)
  for (let i = 0; i < 6; i++) {
    const [d, st] = workerEvents(i);
    const mine = log.filter((l) => l === `${d.targetType}:delegate` || l === `a-${i}:subagent_start`);
    assert.deepEqual(mine, [`${d.targetType}:delegate`, `a-${i}:${st.kind}`], `担当${i}の順序`);
  }
  // 並列の証拠: 最初の依頼が終わる前に、別の担当の依頼が始まっている(全員の依頼が先に終わり、開始はその後に並ぶ)
  assert.ok(log.slice(0, SEND_CONCURRENCY).every((l) => l.endsWith(':delegate')), `依頼が先に重なって進む(${log.slice(0, SEND_CONCURRENCY)})`);
  assert.equal(log.length, 12, '送信の数は減らない');
});

test('runPerWorker: 同時に送る担当は limit まで。24人でも超えない', async () => {
  let running = 0, maxRunning = 0, sent = 0;
  await runPerWorker(Array.from({ length: 24 }, (_, i) => workerEvents(i)), async () => { running++; maxRunning = Math.max(maxRunning, running); await sleep(2); running--; sent++; }, 3);
  assert.equal(maxRunning, 3);
  assert.equal(sent, 48, '全部送る');
  let one = 0, m1 = 0;
  await runPerWorker([[1], [2]], async () => { one++; m1 = Math.max(m1, one); await sleep(2); one--; }, 1);
  assert.equal(m1, 1, 'limit=1 なら直列');
});

test('lowerTreePriority: Windows 以外では何もしない(false)。Windows では自分の子孫に実際に効く', async () => {
  if (process.platform !== 'win32') return assert.equal(lowerTreePriority(process.pid), false);
  const { spawn } = await import('node:child_process');
  const os = await import('node:os');
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},8000)'], { stdio: 'ignore' });
  try {
    const out = lowerTreePriority(process.pid); // この試験自身の木。子(child)が含まれる
    assert.match(String(out), /^procs=\d+ cpu=\d+s$/);
    assert.equal(os.getPriority(child.pid), os.constants.priority.PRIORITY_LOW, '子孫の優先度が下がっている(Idle は PRIORITY_LOW)');
    assert.equal(lowerTreePriority(0), false);
  } finally { child.kill(); }
});

test('descendantPids: 親より古い(PID を使い回された)プロセスは子孫に入れない', () => {
  const procs = [
    { pid: 10, ppid: 1, created: 1000 }, // 根(Chrome)
    { pid: 11, ppid: 10, created: 1500 }, // 本物の子
    { pid: 12, ppid: 11, created: 2000 }, // 本物の孫
    { pid: 13, ppid: 10, created: 500 }, // 根より古い。死んだ親の PID を使い回しただけの別のプロセス
    { pid: 14, ppid: 13, created: 600 }, // その子も巻き込まない
    { pid: 15, ppid: 11, created: 1200 }, // 親(11)より古い
  ];
  assert.deepEqual(descendantPids(procs, 10).sort((a, b) => a - b), [10, 11, 12]);
  assert.deepEqual(descendantPids(procs, 999), [999], '根が一覧に無くても根だけは返す');
});

test('parseSendConcurrency: NaN・0・負・空文字・未設定は既定値(3)。正の数はそのまま', () => {
  for (const bad of [undefined, '', 'abc', 'NaN', '0', '-2', ' ', 'Infinity']) assert.equal(parseSendConcurrency(bad), 3, String(bad));
  assert.equal(parseSendConcurrency('5'), 5);
  assert.equal(parseSendConcurrency('2.7'), 2, '小数は切り捨て');
  assert.equal(parseSendConcurrency('abc', 4), 4, '既定値は引数で変えられる');
});

test('runPerWorker: 失敗した送信は全体の失敗になる', async () => {
  await assert.rejects(runPerWorker([workerEvents(0), workerEvents(1)], async (ev) => { if (ev.agentId === 'a-1') throw new Error('boom'); }), /boom/);
});

test('createTimer: 段階ごとに ms を足し、CI では ::notice を1行出す(合否に影響しない)', async () => {
  const lines = [];
  const tm = createTimer('x', (l) => lines.push(l), true);
  await tm.time('chrome', async () => { await sleep(10); });
  await tm.time('post', async () => { await sleep(10); });
  await tm.time('post', async () => { await sleep(10); });
  assert.throws(() => tm.timeSync('boom', () => { throw new Error('e'); }), /e/); // 失敗でも計測は残る
  tm.report();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::notice title=tag-dom timing::x /);
  assert.match(lines[0], /chrome=\d+ms/);
  assert.match(lines[0], /post=\d+ms\(2\)/);
  const quiet = [];
  createTimer('y', (l) => quiet.push(l), false).report();
  assert.equal(quiet.length, 0, 'CI 以外では出さない');
});
