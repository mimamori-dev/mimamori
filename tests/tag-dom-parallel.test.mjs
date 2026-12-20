// 名札の DOM 試験ハーネスの送信の並列化と所要時間の計測(workerEvents / runPerWorker / createTimer)の単体試験。ブラウザは使わない。
// 担当ごとの送信を並列にして、直列48回(CI の遅い環境で60秒の上限を食う)を減らす。同じ担当の中の順序は保つ。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimer, runPerWorker, workerEvents } from './helpers/tag-dom-harness.mjs';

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
  assert.ok(maxRunning >= 4, `並列に動いている(同時 ${maxRunning})`);
  // 担当ごとに、実際に完了した順が 依頼 → 開始 であること(依頼が遅くても開始が追い越さない)
  for (let i = 0; i < 6; i++) {
    const [d, st] = workerEvents(i);
    const mine = log.filter((l) => l === `${d.targetType}:delegate` || l === `a-${i}:subagent_start`);
    assert.deepEqual(mine, [`${d.targetType}:delegate`, `a-${i}:${st.kind}`], `担当${i}の順序`);
  }
  // 並列の証拠: 最初の依頼が終わる前に、別の担当の依頼が始まっている(全員の依頼が先に終わり、開始はその後に並ぶ)
  assert.ok(log.slice(0, 6).every((l) => l.endsWith(':delegate')), `依頼が先に重なって進む(${log.slice(0, 6)})`);
  assert.equal(log.length, 12, '送信の数は減らない');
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
