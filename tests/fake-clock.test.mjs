import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeTimers, FAKE_START } from './fake-clock.mjs';

test('偽のタイマー: 時間を進めた分だけ期限が来て、実時間は待たない', () => {
  const c = createFakeTimers();
  const hit = [];
  c.timers.setTimeout(() => hit.push('a'), 1000);
  const iv = c.timers.setInterval(() => hit.push('i'), 300);
  const cancelled = c.timers.setTimeout(() => hit.push('x'), 500);
  c.timers.clearTimeout(cancelled);
  assert.equal(c.now(), FAKE_START);
  c.advance(999);
  assert.deepEqual(hit, ['i', 'i', 'i']);
  c.advance(1);
  assert.deepEqual(hit, ['i', 'i', 'i', 'a']);
  c.timers.clearInterval(iv);
  assert.equal(c.pending(), 0);
  assert.equal(c.now(), FAKE_START + 1000);
});
