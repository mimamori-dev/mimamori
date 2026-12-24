import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, raw } from './helpers.mjs';
import { serverEnv } from '../lib/install-info.mjs';

// 直接のテストが無かった3つの対策(CR-2 遠隔の ?cwd=、SR-3/CR-3 環境変数の許可リスト、CR-1 階を決められず断られた承認)。すべて架空のデータ・別ポート
process.env.OFFICE_REMOTE = '1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-batchc-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const TOKEN = 'test-token-0123456789abcdef';

test('CR-2: 遠隔(スマホ)が ?cwd= を送っても、作業フォルダから階を引かず断る(指示は届かない・階は増えない)', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir });
  try {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const rp = s.remotePort();
    const place = path.join(dir, 'other-floor');
    fs.mkdirSync(place, { recursive: true });
    const r = await raw(rp, `/instruction?cwd=${encodeURIComponent(place)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `office_key=${TOKEN}`, Origin: `http://127.0.0.1:${rp}` },
      body: JSON.stringify({ text: 'x' }),
    });
    assert.equal(r.status, 409);
    assert.match(JSON.parse(r.text).reason, /スマホからは表示中の階のキーが要ります/);
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/instruction/next?wait=0.05`)).status, 204);
  } finally { await s.close(); }
});

test('SR-3/CR-3: hook が起こすサーバーに、秘密の変数は渡さず、OFFICE_REMOTE など必要な変数は残す', () => {
  const env = {
    PATH: '/bin', USERPROFILE: 'C:/home', LC_ALL: 'C', OFFICE_REMOTE: '1', OFFICE_REMOTE_DIR: '/r', OFFICE_FLOOR_STOW_DAYS: '7', OFFICE_BOSS_ROTATE: '1', OFFICE_PROJECTS_DIR: '/pp', OFFICE_VOICEVOX_EXE: '/v',
    ANTHROPIC_API_KEY: 'sk-fake', GITHUB_TOKEN: 'ghp_fake', AWS_SECRET_ACCESS_KEY: 'fake', NPM_TOKEN: 'fake', MY_PASSWORD: 'fake',
  };
  const e = serverEnv({ pkgDir: '/home/u/src/mimamori', port: 4400, env });
  for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'NPM_TOKEN', 'MY_PASSWORD']) assert.equal(k in e, false, k);
  for (const k of ['PATH', 'USERPROFILE', 'LC_ALL', 'OFFICE_REMOTE', 'OFFICE_REMOTE_DIR', 'OFFICE_FLOOR_STOW_DAYS', 'OFFICE_BOSS_ROTATE', 'OFFICE_PROJECTS_DIR', 'OFFICE_VOICEVOX_EXE']) assert.equal(e[k], env[k], k);
  assert.equal(e.OFFICE_PORT, '4400');
});

// 偽のサーバー(409 を返す)に対して post-approval を実行する
function runPostApproval(body) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(body); }); });
    srv.listen(0, '127.0.0.1', () => {
      const script = fileURLToPath(new URL('../tools/post-approval.mjs', import.meta.url));
      const env = { ...process.env, OFFICE_PORT: String(srv.address().port) };
      delete env.OFFICE_FLOOR; delete env.OFFICE_PROJECT;
      const c = spawn(process.execPath, [script, '--cwd', dir], { env });
      let err = '';
      c.stderr.on('data', (d) => { err += d; });
      c.on('error', reject);
      c.on('close', (code) => { srv.close(); resolve({ code, err }); });
      c.stdin.end(JSON.stringify({ command: 'echo x' }));
    });
  });
}

test('CR-1: 承認が 409 でも、階を決められず断られたときは「off」と出さず理由を出す(終了コード 1)', async () => {
  const r = await runPostApproval(JSON.stringify({ error: 'floor', reason: 'テスト用の理由' }));
  assert.equal(r.code, 1);
  assert.match(r.err, /テスト用の理由/);
  assert.doesNotMatch(r.err, /offです/);
});

test('CR-1: 階の断りでない 409(スイッチ off)は、従来どおり「off」と出して終了コード 3', async () => {
  const r = await runPostApproval('{}');
  assert.equal(r.code, 3);
  assert.match(r.err, /offです/);
});
