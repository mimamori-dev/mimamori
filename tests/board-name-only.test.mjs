import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardProgressText, boardNameText, progressModel } from '../public/progress-view.js';

test('上の欄の名前は役職名を付けない。複数席は ×N', () => {
  assert.equal(boardNameText('ミナトくん'), 'ミナトくん');
  assert.equal(boardNameText('ノリさん', 2), 'ノリさん ×2');
  assert.equal(boardNameText(undefined), '');
});

test('作業中の進み具合は「40%・約N分」「作業中・経過N分」(完了数は出さない。分は目安があるときだけ)', () => {
  const pct = progressModel({ pct: 40, done: 2, total: 5, etaMin: 12 });
  assert.equal(pct.label, '40%(2/5)'); // 既存の名札側は変えない
  assert.equal(boardProgressText(pct), '40%・約12分'); // 2026-12-12 の指示で、上の欄にも目安の分を出す
  assert.equal(boardProgressText(progressModel({ pct: 40, done: 2, total: 5, etaMin: null })), '40%');
  assert.equal(boardProgressText(progressModel(null)), '作業中');
  assert.equal(boardProgressText(undefined), '作業中');
});
