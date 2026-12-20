// run-all の実行順(重い群は同時1・他は同時2)の単体試験。実際の試験ファイルは流さず、模擬の短い処理で確かめる。
import assert from 'node:assert/strict';
import test from 'node:test';
import { isHeavyFile, runScheduled } from './helpers/schedule.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function track(files, opts) {
  let run = 0, heavy = 0, maxRun = 0, maxHeavy = 0; const done = [];
  await runScheduled(files, async (f) => {
    run++; if (isHeavyFile(f)) heavy++; maxRun = Math.max(maxRun, run); maxHeavy = Math.max(maxHeavy, heavy);
    await sleep(8);
    run--; if (isHeavyFile(f)) heavy--; done.push(f);
  }, opts);
  return { maxRun, maxHeavy, done };
}

test('重い群の判定: tag-overlap-dom*.test.mjs だけ', () => {
  assert.ok(isHeavyFile('C:\\x\\tests\\tag-overlap-dom-pc1280.test.mjs'));
  assert.ok(isHeavyFile('/x/tests/tag-overlap-dom.test.mjs'));
  assert.ok(!isHeavyFile('/x/tests/tag-layout.test.mjs'));
  assert.ok(!isHeavyFile('/x/tests/tag-dom-parallel.test.mjs'));
});

test('重い群は同時1、他は同時2。全ファイルを1回ずつ流す', async () => {
  const files = ['a.test.mjs', 'tag-overlap-dom.test.mjs', 'tag-overlap-dom-pc1280.test.mjs', 'tag-overlap-dom-mobile.test.mjs', 'b.test.mjs', 'c.test.mjs', 'd.test.mjs'];
  const r = await track(files, { concurrency: 2, heavyLimit: 1 });
  assert.equal(r.maxHeavy, 1, '重い群は同時に1つ');
  assert.equal(r.maxRun, 2, '全体は同時2');
  assert.deepEqual([...r.done].sort(), [...files].sort());
});

test('重い群が詰まっても、軽い試験は同時2で流れる(枠を遊ばせない)', async () => {
  const r = await track(['tag-overlap-dom-a.test.mjs', 'tag-overlap-dom-b.test.mjs', 'x.test.mjs', 'y.test.mjs'], { concurrency: 2, heavyLimit: 1 });
  assert.equal(r.maxHeavy, 1);
  assert.equal(r.maxRun, 2);
});

test('軽い試験だけなら従来どおり同時2', async () => {
  const r = await track(['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'd.test.mjs'], { concurrency: 2, heavyLimit: 1 });
  assert.equal(r.maxRun, 2);
});
