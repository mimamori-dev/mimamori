import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toolFloor } from '../lib/tool-floor.mjs';

// CR2-8: ネットワーク(UNC)の作業フォルダは、道具が例外で落ちずに理由つき・終了コード2で断る
const tool = (n) => fileURLToPath(new URL(`../tools/${n}`, import.meta.url));
const UNC = '\\\\attacker.invalid\\share\\proj';
const env = { ...process.env, OFFICE_FLOOR: '', OFFICE_PROJECT: '', OFFICE_PORT: '1', OFFICE_WAIT_SEC: '1' };

test('toolFloor は UNC の場所を error にする(cwd・--cwd・CLAUDE_PROJECT_DIR)', () => {
  assert.ok(toolFloor({ argv: ['--cwd', UNC], env: {} }).error);
  assert.ok(toolFloor({ argv: [], env: { CLAUDE_PROJECT_DIR: UNC } }).error);
  assert.ok(toolFloor({ argv: [], env: {}, cwd: '//host/share/x' }).error);
});

test('wait-instruction は UNC の --cwd で終了コード2(未捕捉の例外にしない)', () => {
  const r = spawnSync(process.execPath, [tool('wait-instruction.mjs'), '--cwd', UNC], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(r.status, 2, r.stderr);
  assert.ok(!/at .*\.mjs:\d+/.test(r.stderr), `スタックトレースが出ている: ${r.stderr}`);
});

test('post-meeting は UNC の --cwd で終了コード2(未捕捉の例外にしない)', () => {
  const r = spawnSync(process.execPath, [tool('post-meeting.mjs'), '--cwd', UNC], { env: { ...env, MIMAMORI_ROOT: '' }, input: '{}', encoding: 'utf8', timeout: 15_000 });
  assert.equal(r.status, 2, r.stderr);
  assert.ok(!/at .*\.mjs:\d+/.test(r.stderr), `スタックトレースが出ている: ${r.stderr}`);
});
