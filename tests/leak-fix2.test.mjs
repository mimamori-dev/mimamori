import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactText, redactPaths, createRedactor, MASK } from '../lib/redact.mjs';
import { createEstimates } from '../lib/estimates.mjs';
import { saveSns, loadSns } from '../lib/sns-store.mjs';

const idem = (s, o) => { const a = redactText(s, o); assert.equal(redactText(a, o), a); return a; };

test('短い sk-ant- の値・日本語の合言葉・パスワードの文を伏せる', () => {
  assert.ok(!idem('key sk-ant-api03-FAKE1234').includes('FAKE1234'));
  assert.ok(!idem('合言葉はひみつのことば').includes('ひみつ'));
  assert.ok(!idem('パスワードは hunter2 です').includes('hunter2'));
  assert.ok(!idem('the password is hunter2').includes('hunter2'));
});

test('私設アドレスを伏せ、公開アドレスは残す', () => {
  for (const ip of ['192.168.1.20', '10.0.3.4', '172.16.5.6']) assert.ok(!idem(`host ${ip} へ`).includes(ip));
  assert.equal(idem('8.8.8.8 と 172.32.0.1'), '8.8.8.8 と 172.32.0.1');
});

test('collapse: ~ の下のフォルダ名を出さない(既定は従来どおり)', () => {
  assert.equal(redactPaths('C:/Users/example/secret-proj/main.py', { collapse: true }), '~/…');
  assert.equal(redactPaths('C:/Users/example/work', { collapse: true }), '~/…');
  assert.equal(redactPaths('C:/Users/example/secret-proj/main.py'), '~/secret-proj/main.py');
  const r = createRedactor({ collapsePaths: true });
  const a = r.text('C:/Users/example/a/b.txt');
  assert.equal(a, '~/…');
  assert.equal(r.text(a), a);
});

test('名前マスク: アンダースコア続きのファイル名・MCP名の中の名前も伏せる', () => {
  const o = { projects: [['secretproj', 'secret-proj']], userNames: ['taro'] };
  const out = idem('taro_secret.py mcp__secretproj__fetch_taro', o);
  assert.ok(!/taro|secretproj/.test(out));
});

test('保存データ(見積もりログ・SNS)は伏せ字を通して書く', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-leak2-'));
  try {
    const f = path.join(dir, 'e.jsonl');
    createEstimates({ file: f }).add({ title: 'C:/Users/taro/x を直す', note: '合言葉 abcdef123456 / 100.101.102.103' });
    const log = fs.readFileSync(f, 'utf8');
    assert.ok(!/abcdef123456|100\.101\.102\.103/.test(log));
    assert.ok(!log.includes('taro'));
    const sf = path.join(dir, 's.json');
    saveSns(sf, 'p', [{ id: 'a', path: 'x.md', title: 'foo.tail1234.ts.net', postText: `token=abcdefghij` }]);
    const [it] = loadSns(sf, 'p');
    assert.ok(!it.title.includes('tail1234') && !it.postText.includes('abcdefghij'));
    assert.equal(it.path, 'x.md');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
