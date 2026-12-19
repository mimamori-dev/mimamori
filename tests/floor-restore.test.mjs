import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';

// フロアが出ない件(案C): フロアの場所を dataDir に保存し、再起動のあと、イベントが来る前から階を出す
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-restore-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const mkProject = (name) => { const d = path.join(tmp, 'work', name); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const boot = (dir, treeRoot) => {
  const allowedRoot = path.join(dir, 'claude'); fs.mkdirSync(allowedRoot, { recursive: true });
  const projectsDir = path.join(dir, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  return startTestServer({ port: 0, strictFloors: true, allowedRoot, projectsDir, dataDir: path.join(dir, 'data'), treeRoot });
};
const ev = (s, cwd) => raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'prompt', text: 'はじめます', cwd }) });
const floorsOf = async (s) => JSON.parse((await raw(s.port, '/building')).text).floors;

test('4つのルート(うち1つは demo の根)で4階とも出て、再起動のあと、イベントが来る前から4階とも出る', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
  const roots = ['alpha', 'beta', 'gamma', 'delta'].map(mkProject);
  const demoRoot = roots[3]; // 4つ目が demo の根に当たる(ライブで出なかった形)
  const a = await boot(dir, demoRoot);
  let keys;
  try {
    assert.equal((await floorsOf(a)).length, 0, '起動直後でイベント前は0階');
    for (const r of roots) assert.equal((await ev(a, r)).status, 204);
    const fl = await floorsOf(a);
    assert.equal(fl.length, 4);
    keys = fl.map((f) => f.key).sort();
  } finally { await a.close(); }
  fs.rmSync(path.join(dir, 'data', 'recent-events'), { recursive: true, force: true }); // この試験は「合図の記録が無いときは空席の階」を見る。記録があるときの復元は restore-working.test.mjs
  const b = await boot(dir, demoRoot);
  try {
    const fl = await floorsOf(b);
    assert.equal(fl.length, 4, 'イベント前でも4階とも出る(空席の階)');
    assert.deepEqual(fl.map((f) => f.key).sort(), keys, 'キー(階の同一性)が戻る');
    assert.ok(fl.every((f) => f.staff === 0 && f.status === 'idle'), '動きのない空席の階');
    // 同じ場所のイベントは同じ階に入る(増えない)
    await ev(b, roots[0]);
    assert.equal((await floorsOf(b)).length, 4);
  } finally { await b.close(); }
});

test('場所が無くなったフロアは戻さない。デモ起動は保存した階を出さない', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
  const keep = mkProject('keep-1');
  const gone = mkProject('gone-1');
  const a = await boot(dir, mkProject('treeroot'));
  try { await ev(a, keep); await ev(a, gone); assert.equal((await floorsOf(a)).length, 2); } finally { await a.close(); }
  fs.rmSync(gone, { recursive: true, force: true });
  const b = await boot(dir, mkProject('treeroot'));
  try { assert.equal((await floorsOf(b)).length, 1); } finally { await b.close(); }
  const allowedRoot = path.join(dir, 'claude');
  const d = await startTestServer({ port: 0, strictFloors: true, demo: true, allowedRoot, projectsDir: path.join(dir, 'projects'), dataDir: path.join(dir, 'data') });
  try {
    const fl = await floorsOf(d);
    assert.ok(fl.every((f) => /^demo-\d$/.test(f.key)), 'デモは架空の階だけ');
  } finally { await d.close(); }
});
