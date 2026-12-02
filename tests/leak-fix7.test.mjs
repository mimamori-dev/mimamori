import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactText, redactDeep, createRedactor, nameCheckTerms } from '../lib/redact.mjs';
import { safeText, setBlockedNames } from '../public/report-card.js';
import { startServer } from '../office-server.mjs';

// 検証の指摘(6回目): 鍵の本体が名前の置き換えで崩れて残る / 日報カードの会社名に名前の一部が通る。名前・鍵はすべて架空。
const KEYS = ['sk-ant-api03-Ab3dEfGh_IjKlMnOp-QrStUv12', 'sk-ant-api03-FAKEFAKEFAKEFAKE0123', 'ghp_FAKEFAKEFAKEFAKE0123'];
const NAMED = [
  { projects: [['ant-farm', 'demo']], collapsePaths: true, bareCommands: true },
  { projects: [['api03-tool', 'sk-lab']], collapsePaths: true, bareCommands: true },
  { projects: [['ghp-club']], collapsePaths: true },
];
const BAD = [/Ab3dEfGh/, /QrStUv12/, /FAKEFAKE/, /api03-/];

test('プロジェクト名が鍵の一部の語(ant・api03)でも、鍵の本体は伏せ字になる(出口・画面前の同じ関数)', () => {
  for (const o of NAMED) {
    const red = createRedactor(o);
    for (const k of KEYS) {
      for (const text of [`key ${k}`, `header ${k} end`, k]) {
        const a = redactText(text, o);
        assert.ok(!BAD.some((re) => re.test(a)), `${text} -> ${a}`);
        assert.equal(redactText(a, o), a, '冪等');
        assert.ok(!BAD.some((re) => re.test(red.text(text))));
      }
    }
    // 判断カードの見出し・選択肢の形(深い走査)
    const out = redactDeep({ decisions: [{ header: `確認 ${KEYS[0]}`, options: [{ label: `使う ${KEYS[1]}` }] }] }, o);
    assert.ok(!BAD.some((re) => re.test(JSON.stringify(out))), JSON.stringify(out));
  }
});

test('名前の照合の語に、区切った一部(taro・hanako)が入る。ありふれた語・短い語・数字は入らない', () => {
  const t = nameCheckTerms(['taro-secret-proj', 'hanako商事', 'my-app-2', 'ab']);
  for (const w of ['taro-secret-proj', 'taro', 'secret', 'proj', 'hanako商事', 'hanako']) assert.ok(t.includes(w), w);
  for (const w of ['app', '2']) assert.ok(!t.includes(w), w);
  assert.equal(nameCheckTerms(null).length, 0);
});

test('日報カードの会社名: 画面側の照合にも名前の一部が効く', () => {
  setBlockedNames(['taro-secret-proj', 'hanako商事']);
  try {
    assert.equal(safeText('taro', 'AIオフィス'), 'AIオフィス');
    assert.equal(safeText('hanako商事', 'AIオフィス'), 'AIオフィス');
    assert.equal(safeText('ひまわり商店', 'AIオフィス'), 'ひまわり商店');
  } finally { setBlockedNames([]); }
});

test('/name-check: 名前の一部・ホームフォルダの名前も当たりにして、当たりだけ返す', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak7-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak7d-'));
  after(() => { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const cur = path.join(d, 'zebrafish-hanako');
  fs.mkdirSync(cur, { recursive: true });
  const s = await startServer({ port: 0, treeRoot: cur, rootsFile: null, snsFile: path.join(dataDir, 'sns.json'), estimatesFile: path.join(dataDir, 'e.jsonl') });
  try {
    const ask = async (text) => JSON.parse(await (await fetch(`http://127.0.0.1:${s.port}/name-check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })).text());
    assert.equal((await ask('hanako')).hit, true);
    assert.equal((await ask('ZEBRAFISH')).hit, true);
    assert.equal((await ask('まったく別の会社')).hit, false);
    assert.deepEqual(Object.keys(await ask('hanako')), ['hit']);
  } finally { await s.close(); }
});
