// 時間切れで試験の子プロセスが殺されても、段階ログ(逐次ファイル)の末尾が CI の注釈(::error)に載ることの試験。ブラウザは使わない。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildAnnotation, readStageTail, redactDiag } from './helpers/stage-log.mjs';
import { createTimer } from './helpers/tag-dom-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-stagelog-test-'));

test('createTimer: 段階は「開始」の時点でファイルに逐次書かれる(終わりを待たない)', async () => {
  const dir = tmp(); const file = path.join(dir, 'stage.log');
  const tm = createTimer('t', () => {}, false, file);
  let seenWhileRunning = '';
  await tm.time('navigate', async () => { seenWhileRunning = fs.readFileSync(file, 'utf8'); });
  assert.match(seenWhileRunning, /start navigate/);
  assert.doesNotMatch(seenWhileRunning, /end navigate/);
  assert.match(fs.readFileSync(file, 'utf8'), /end navigate \d+ms/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readStageTail: 最後の30行だけを返し、ファイルが無ければ空', () => {
  const dir = tmp(); const file = path.join(dir, 's.log');
  assert.equal(readStageTail(path.join(dir, 'nothing.log')), '');
  fs.writeFileSync(file, Array.from({ length: 100 }, (_, i) => `line${i}`).join('\n') + '\n');
  const lines = readStageTail(file).split('\n');
  assert.equal(lines.length, 30);
  assert.equal(lines[29], 'line99');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('redactDiag: パス・ユーザー名を伏せる', () => {
  const s = redactDiag(`open C:\\Users\\${os.userInfo().username}\\x\\y.txt and /home/someone/z by ${os.userInfo().username}`);
  assert.doesNotMatch(s, new RegExp(os.userInfo().username));
  assert.doesNotMatch(s, /someone|Users\\/);
});

test('buildAnnotation: 理由の行に加え、段階ログの末尾と出力の末尾が載り、64KB 未満', () => {
  const stage = Array.from({ length: 60 }, (_, i) => `12:00:${i} start post${i}`).join('\n');
  const a = buildAnnotation('error', 'x.test.mjs', 'test timed out after 60000ms\n' + 'z'.repeat(100000), stage);
  assert.match(a, /^::error title=x\.test\.mjs::/);
  assert.match(a, /timed out/);
  assert.match(a, /%0Astage:/);
  assert.match(a, /start post59/);
  assert.doesNotMatch(a, /start post10(?!\d)/); // 古い行は含めない(末尾30行)
  assert.ok(a.length < 60000, `長さ ${a.length}`);
  assert.doesNotMatch(a, /\n/);
});

test('run-all: 試験ファイルが段階ログを書いて時間切れで落ちても、::error に段階ログが載る', () => {
  const dir = tmp(); const f = path.join(dir, 'fake.test.mjs');
  // 実際の時間切れ(60秒)を待たず、段階ログを書いたあと失敗する試験ファイルで代用する。run-all は終了のしかたに関わらずファイルを読む
  fs.writeFileSync(f, `import fs from 'node:fs';\nimport test from 'node:test';\ntest('x', () => { fs.appendFileSync(process.env.TAG_DOM_STAGE_LOG, 'T start chrome\\nT start cdp\\n'); throw new Error('test timed out after 60000ms'); });\n`);
  const env = { ...process.env, GITHUB_ACTIONS: 'true' }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(here, 'run-all.mjs'), f], { encoding: 'utf8', env }); // 親の node --test の印を引き継ぐと、入れ子の --test が失敗を合格と数える
  const errLine = r.stdout.split('\n').find((l) => l.startsWith('::error'));
  assert.ok(errLine, r.stdout.slice(-500));
  assert.match(errLine, /start chrome/);
  assert.match(errLine, /start cdp/);
  fs.rmSync(dir, { recursive: true, force: true });
});
