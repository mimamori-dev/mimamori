import test from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactDeep } from '../lib/redact.mjs';

const idem = (s, o = { bareCommands: true }) => { const a = redactText(s, o); assert.equal(redactText(a, o), a); return a; };

test('キー(nicknames)の合言葉入りの名前も伏せる', () => {
  const out = redactDeep({ nicknames: { '合言葉はさくらを使う係': 'x' } });
  assert.deepEqual(Object.keys(out.nicknames), ['合言葉は(伏せ字)']);
});

test('agentType / targetType / seat / type のユーザー名も伏せ、同じ名前はキーと値で同じになる', () => {
  const o = { userNames: ['alice'] };
  const out = redactDeep({ agentType: 'alice-bot', targetType: 'alice-bot', seat: 'alice-seat', delegation: { type: 'alice-bot' }, nicknames: { 'alice-bot': 'n' } }, o);
  assert.ok(!JSON.stringify(out).includes('alice'));
  assert.equal(out.agentType, Object.keys(out.nicknames)[0]);
});

test('前置きの無いコマンド全文は種別だけ。普通の文は残す', () => {
  assert.equal(idem('rm -rf ~/secret'), 'コマンド(rm)');
  assert.equal(idem('git push origin main'), 'コマンド(git)');
  assert.equal(idem('このまま進める'), 'このまま進める');
  assert.equal(idem('rm について説明する'), 'rm について説明する');
});

test('~ 形のパスは、collapse のときフォルダ名を畳む(冪等)', () => {
  assert.equal(idem('成果物 ~/secret-proj/main.py', { collapsePaths: true }), '成果物 ~/…');
  assert.equal(idem('~/secret-proj/main.py'), '~/secret-proj/main.py');
});

test('MCP ツール名と、途切れたタグ名を伏せる', () => {
  assert.equal(idem('mcp__acme-crm__export_customers を実行'), 'mcp__(ツール) を実行');
  assert.equal(idem('メモ <task-notifica'), 'メモ (内部タグ)');
  assert.equal(idem('1 < 2 と <b'), '1 < 2 と <b');
});

test('途切れたタグ(…付き)・文中のコマンド・ファイルの中身・コード行・金額を伏せる(冪等)', () => {
  assert.equal(idem('社長から『hanako の秘密: <task-notifi…'), '社長から『hanako の秘密: (内部タグ)');
  assert.equal(idem('社長から『rm -rf ~/secret を実行』'), '社長から『コマンド(rm)』');
  assert.equal(idem('ファイルの中身: TOPSECRET'), 'ファイルの中身: (伏せ字)');
  assert.equal(idem('見ました\ndef secret(): return "x"'), '見ました\n(コード)');
  assert.equal(idem('売上 1,234,567円 と ¥5,000'), '売上 (金額) と (金額)');
  assert.equal(idem('git の使い方 -- 説明'), 'git の使い方 -- 説明');
});
