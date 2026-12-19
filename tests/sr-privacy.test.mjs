// security-review SR-2〜4: 保存先・子プロセスの環境に、ユーザー名入りのパスや無関係な秘密を残さない
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRecentWriter, loadRecent } from '../lib/recent-events.mjs';
import { serverEnv } from '../lib/install-info.mjs';
import { normPath } from '../lib/platform.mjs';
import { configureBossOverride, floorKeyOf, recordRotation, bossEntry, readOverrideFile } from '../lib/boss-override.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sr-priv-'));

test('SR-2: 復元用の合図の保存に、会話の記録のパス(ユーザー名入り)を残さない。席の復元は変わらない', () => {
  const dir = tmp();
  try {
    const now = Date.now();
    const w = createRecentWriter({ dir, id: 'fl-a', now: () => now });
    w.push({ ts: now, kind: 'subagent_start', agentId: 'a1', agentType: 'x', transcriptPath: 'C:\\Users\\taro\\.claude\\projects\\p\\s.jsonl', agentTranscriptPath: 'C:\\Users\\taro\\.claude\\projects\\p\\s\\subagents\\agent-a1.jsonl' });
    w.flush();
    const raw = fs.readFileSync(w.file, 'utf8');
    assert.doesNotMatch(raw, /taro|transcriptPath|TranscriptPath/i);
    const [e] = loadRecent(w.file, now);
    assert.equal(e.agentId, 'a1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SR-3: 自動起動のサーバーには、許可した変数だけ渡す(API キーなどは渡さない)', () => {
  const env = { PATH: '/bin', USERPROFILE: 'C:/h', APPDATA: 'C:/a', SystemRoot: 'C:/W', OFFICE_REMOTE: '1', MIMAMORI_HOME: '/m', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's', NPM_TOKEN: 'n' };
  const e = serverEnv({ pkgDir: '/home/u/src/mimamori', port: 4400, env });
  for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'NPM_TOKEN']) assert.equal(e[k], undefined, k);
  for (const k of ['PATH', 'USERPROFILE', 'APPDATA', 'SystemRoot', 'OFFICE_REMOTE', 'MIMAMORI_HOME']) assert.equal(e[k], env[k], k);
});

test('SR-4: 部長の上書きの保存キーに、フォルダの絶対パスを使わない。昔のパスのキーも読める', () => {
  const dir = tmp();
  const root = path.join(os.tmpdir(), 'C-Users-taro-proj');
  try {
    configureBossOverride(dir);
    const key = floorKeyOf(root);
    assert.doesNotMatch(key, /taro/);
    recordRotation(key, { from: { nickname: 'A部長' }, nickname: 'B部長', color: '#8fb8e5', voice: 1, tone: 'x', ts: 1 });
    const f = path.join(dir, 'bucho-override.json');
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /taro/);
    assert.equal(bossEntry(key).current.nickname, 'B部長');
    // 昔の形(パスがキー)
    const old = normPath(path.resolve(root));
    fs.writeFileSync(f, JSON.stringify({ version: 1, floors: { [old]: { current: { nickname: 'C部長' }, retired: [] } } }));
    assert.equal(bossEntry(key).current.nickname, 'C部長');
    assert.equal(readOverrideFile(f).floors[key].current.nickname, 'C部長');
  } finally { configureBossOverride(null); fs.rmSync(dir, { recursive: true, force: true }); }
});
