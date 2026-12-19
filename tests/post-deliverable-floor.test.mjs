import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'tools', 'post-deliverable.mjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-delivfloor-'));
const root = path.join(base, 'root');
fs.mkdirSync(root, { recursive: true });
const file = path.join(root, 'memo.txt');
fs.writeFileSync(file, 'x');
after(() => fs.rmSync(base, { recursive: true, force: true }));

function runTool(port, input, env = {}) {
  return new Promise((resolve) => {
    const e = { ...process.env, OFFICE_PORT: String(port), ...env };
    if (!('OFFICE_PROJECT' in env)) delete e.OFFICE_PROJECT;
    if (!('OFFICE_FLOOR' in env)) delete e.OFFICE_FLOOR;
    const p = spawn(process.execPath, [tool], { env: e, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
    p.on('error', (e) => resolve({ code: -1, out, err: String(e?.code ?? e) }));
    // 子が先に終わる(入力を読む前に終了コード2で抜ける)と、書き込みが EPIPE になる。負荷で起動が遅れる順序でも落ちないよう握る
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify(input));
  });
}

// 受け取ったパスだけ記録する偽サーバー(フロアの付き方を見る)
async function withFake(fn) {
  const seen = [];
  const srv = http.createServer((req, res) => { req.resume(); seen.push(req.url); res.writeHead(201, { 'Content-Type': 'application/json' }); res.end('{"id":"d1"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { await fn(srv.address().port, seen); } finally { await new Promise((r) => srv.close(r)); }
}
const item = { title: '報告', path: file };

// 階の指定が無いときは、作業フォルダ(cwd)をサーバーに送って階を決めさせる(設計書 floor-design.md 11章。demo には落とさない)
const byCwd = `/deliverable?cwd=${encodeURIComponent(process.cwd())}`;
test('階の指定が無いときは、作業フォルダ(cwd)を送る', async () => {
  await withFake(async (port, seen) => {
    const r = await runTool(port, item);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(seen, [byCwd]);
  });
});

test('環境変数 OFFICE_PROJECT / OFFICE_FLOOR でフロアを指す', async () => {
  await withFake(async (port, seen) => {
    assert.equal((await runTool(port, item, { OFFICE_PROJECT: 'project-ab12cd34' })).code, 0);
    assert.equal((await runTool(port, item, { OFFICE_FLOOR: 'floor-1' })).code, 0);
    assert.deepEqual(seen, ['/deliverable?floor=project-ab12cd34', '/deliverable?floor=floor-1']);
  });
});

test('入力 JSON の project / floor が効き、環境変数より先。floor は project より先', async () => {
  await withFake(async (port, seen) => {
    await runTool(port, { ...item, project: 'in-proj' }, { OFFICE_PROJECT: 'env-proj' });
    await runTool(port, { ...item, project: 'in-proj', floor: 'in-floor' }, { OFFICE_PROJECT: 'env-proj' });
    await runTool(port, item, { OFFICE_FLOOR: 'env-floor', OFFICE_PROJECT: 'env-proj' });
    assert.deepEqual(seen, ['/deliverable?floor=in-proj', '/deliverable?floor=in-floor', '/deliverable?floor=env-floor']);
  });
});

test('おかしな値(長すぎ・記号・制御文字・文字以外)は登録せず終了コード2。値を出さない。空文字は指定なし', async () => {
  await withFake(async (port, seen) => {
    const bad = ['a'.repeat(65), 'a/../b', 'a&b=c', 'a\nb', 'あ', 'a b', 5, {}];
    for (const v of bad) {
      const r = await runTool(port, { ...item, project: v });
      assert.equal(r.code, 2, r.err);
      assert.ok(!r.err.includes('a&b') && !r.out.includes('a&b'), '値を出さない');
    }
    assert.equal((await runTool(port, item, { OFFICE_PROJECT: 'bad/id' })).code, 2);
    assert.deepEqual(seen, [], '送らない');
    const r = await runTool(port, { ...item, project: '' });
    assert.equal(r.code, 0);
    assert.equal(r.err, '');
    assert.deepEqual(seen, [byCwd]);
  });
});

test('実サーバー: 既定のフロア/存在しないフロア(404でも落ちず終了コード1、パスは出さない)', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: base, treeRoot: root, openMinIntervalMs: 0 });
  try {
    const ok = await runTool(s.port, item, { OFFICE_PROJECT: 'demo' });
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /^\[成果物 id=.+\]\n$/);
    const none = await runTool(s.port, item, { OFFICE_PROJECT: 'no-such-floor' });
    assert.equal(none.code, 1);
    assert.match(none.err, /404/);
    assert.ok(!none.err.includes(root) && !none.err.includes('no-such-floor'));
  } finally { await s.close(); }
});
