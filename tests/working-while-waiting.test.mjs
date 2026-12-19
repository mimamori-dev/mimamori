import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 部長が裏の長い作業を待つ間も、進み具合が途中なら作業中の動きにする
test('進み具合が途中(done < total)の人は、作業中として描く', () => {
  const src = fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  assert.match(src, /const unfinishedProgress = \(m\) => .*m\.progress\.done < m\.progress\.total/);
  assert.match(src, /const shownStatus = \(m\) => \(m\.status !== 'working' && unfinishedProgress\(m\) \? 'working'/);
});
