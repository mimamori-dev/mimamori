import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactDeep, MASK } from '../lib/redact.mjs';

// プロジェクト名・フォルダ名の語が、スナップショットの固定キー(quota・usage・board・stats など)と同じでも、
// キー名は保たれ(画面が読めなくなる)、値の中のその語は伏せられる。
const opts = { projects: ['quota-wt', 'usage-board-stats'] };

test('固定キーは、名前の語と同じでも伏せない。値の中の語は伏せる', () => {
  const snap = { quota: { text: 'quota-wt の枠' }, usage: { n: 1 }, board: [{ title: 'usage の件' }], stats: { a: 1 }, members: [], waiting: null };
  const out = redactDeep(snap, opts);
  assert.deepEqual(Object.keys(out).sort(), Object.keys(snap).sort());
  assert.ok(!JSON.stringify(out).includes('quota-wt'));
  assert.ok(!/usage の件/.test(JSON.stringify(out)));
  assert.equal(out.usage.n, 1);
});

test('利用者データのキー(nicknames の名前)は今までどおり伏せる', () => {
  const out = redactDeep({ nicknames: { 'quota-wt': 'x', secretname: 'y' }, quota: {} }, { projects: ['quota-wt', 'secretname'] });
  assert.ok(!('quota-wt' in out.nicknames));
  assert.ok(!('secretname' in out.nicknames));
  assert.ok('quota' in out);
});

test('固定キー以外の、名前と同じキーは伏せる', () => {
  const out = redactDeep({ secretname: 1 }, { projects: ['secretname'] });
  assert.ok(!('secretname' in out));
  assert.ok(Object.keys(out)[0].includes('プロジェクト') || Object.keys(out)[0].includes(MASK));
});

test('nicknames の中のキーは、固定語と同じでも名前の語と一致すれば伏せる', () => {
  const out = redactDeep({ nicknames: { board: 'x', usage: 'y' }, board: [] }, { projects: ['board', 'usage'] });
  assert.ok(!('board' in out.nicknames));
  assert.ok(!('usage' in out.nicknames));
  assert.ok('board' in out);
});

test('{event, snapshot} の包みの直下の固定キーは伏せず、その中の nicknames のキーは伏せる', () => {
  const out = redactDeep({ event: { kind: 'x' }, snapshot: { board: [], nicknames: { board: 'x' } } }, { projects: ['board'] });
  assert.ok('board' in out.snapshot);
  assert.ok(!('board' in out.snapshot.nicknames));
});
