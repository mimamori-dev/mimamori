import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createState, applyEvent, snapshot } from '../lib/state.mjs';

// CR2-10: 札の「新しい順」に使う経過分(workedMin)は、ToDo 付きの作業中の席にも送る(無いと0分=いちばん新しい扱いになり、隠す札を誤る)
const roster = JSON.parse(fs.readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
const MIN = 60_000;

test('ToDo 付きの作業中の席にも workedMin が付く', () => {
  const T = 1_800_000_000_000;
  const s = createState(roster);
  applyEvent(s, { ts: T, kind: 'prompt', text: '依頼', title: '作業' });
  applyEvent(s, { ts: T + 1, kind: 'todo', todoTotal: 3, todoDone: 1, todoCurrent: 'やる', todoOp: 'replace', todoItems: [{ content: 'a', activeForm: 'a', status: 'in_progress' }] });
  const m = snapshot(s, T + 10 * MIN, { local: true }).members.find((x) => x.seat === 'bucho');
  assert.ok(m.progress, 'ToDo の進み具合がある');
  assert.equal(m.workedMin, 10);
});
