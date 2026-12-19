import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';

// CR2-5: 起動時の合図の再生が ETA 履歴へ同じ実測を重ねて書かない
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cr2-eta-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const boot = (dir) => {
  fs.mkdirSync(path.join(dir, 'claude'), { recursive: true });
  const projectsDir = path.join(dir, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  return startTestServer({ port: 0, strictFloors: true, allowedRoot: path.join(dir, 'claude'), projectsDir, dataDir: path.join(dir, 'data') });
};
const post = (s, cwd, kind, ts, extra = {}) => raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts, kind, cwd, text: 'x', ...extra }) });
const total = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'data', 'eta-history.json'), 'utf8')); } catch { return null; } };

test('再起動の再生で ETA 履歴が増えない', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
  const cwd = path.join(dir, 'work', 'p'); fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const a = await boot(dir);
  try {
    const now = Date.now();
    await post(a, cwd, 'prompt', now - 5 * 60_000);
    await post(a, cwd, 'stop', now - 60_000);
  } finally { await a.close(); }
  const before = JSON.stringify(total(dir));
  assert.ok(before && before !== 'null', '最初の起動で実測が1件残る');
  const b = await boot(dir);
  await b.close();
  assert.equal(JSON.stringify(total(dir)), before, '再生で同じ実測が重ならない');
});
