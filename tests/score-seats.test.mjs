import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SCORE_MAX } from '../lib/roster-from-folder.mjs';

// 名簿側の採点部の席数(SCORE_MAX)と、画面側の score-N の席が食い違うと、座れない人が出る
test('画面の採点部の席(score-1〜N)の数が、名簿の SCORE_MAX と同じで、どの席にも歩く道がある', () => {
  const src = fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  const seats = [...src.matchAll(/^ {2}'(score-\d+)': (\{.*\}),/gm)];
  assert.equal(seats.length, SCORE_MAX);
  for (const [, id, body] of seats) assert.match(body, /scale: 0\.7/, `${id} は小さい机`) && assert.match(body, /exit: \[/, `${id} は席から通路までの道がある`);
  assert.ok(/name: '採点部'/.test(src));
});
