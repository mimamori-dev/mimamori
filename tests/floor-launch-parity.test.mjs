import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFloorRegistry } from '../lib/floor-registry.mjs';
import { claudeDirName } from '../lib/projects.mjs';

// 開始フォルダの階(FL-19)・番号の並び(FL-20)を、階の決め方の新設計(起動場所の合図)の上で確かめる。
// 前の版が transcript の置き場の名前だけで引いていた動きが、hook が起動場所(launchDir)を送ることで同じ結果になること
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-parity-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
const allowedRoot = path.join(tmp, 'claude-projects');
let n = 0;
const fresh = () => path.join(tmp, `case${n++}`);
const mkGit = (d) => { fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const mkAgents = (d) => { fs.mkdirSync(path.join(d, '.claude', 'agents'), { recursive: true }); return d; };
const tp = (launch, f = 's.jsonl') => path.join(allowedRoot, claudeDirName(launch), f);
const boot = (dataDir, opts = {}) => {
  const registry = new Map();
  const reg = createFloorRegistry({ registry, allowedRoot, baseRoster: base, makeFloor: (info) => ({ info }), strict: true, dataDir, homeDir: path.join(tmp, 'home'), ...opts });
  reg.init({ restore: true });
  return { registry, reg };
};

test('FL-19 開始フォルダ: 別 worktree(外)や配下の .git で作業しても、起動場所の階に数える', () => {
  const c = fresh();
  const launch = mkAgents(path.join(c, 'AI', 'proj'));
  const inner = mkGit(path.join(launch, 'live'));
  const outside = mkGit(path.join(c, 'wt', 'v035'));
  const { reg } = boot(null);
  const first = reg.resolveFloor({ cwd: launch, launchDir: launch, transcriptPath: tp(launch) }).floor;
  assert.ok(first);
  assert.equal(reg.resolveFloor({ cwd: inner, launchDir: launch, transcriptPath: tp(launch) }).floor, first, '配下の .git');
  assert.equal(reg.resolveFloor({ cwd: outside, launchDir: launch, transcriptPath: tp(launch) }).floor, first, '外の worktree');
  assert.equal(reg.floors.size, 1);
});

test('FL-19 再起動のあとも、最初に来た合図が外の worktree でも、起動場所の階に入る', () => {
  const c = fresh();
  const launch = mkAgents(path.join(c, 'AI', 'proj'));
  const outside = mkGit(path.join(c, 'wt', 'v035'));
  const dataDir = path.join(c, 'data');
  const f1 = boot(dataDir).reg.resolveFloor({ cwd: launch, launchDir: launch, transcriptPath: tp(launch) }).floor;
  const b = boot(dataDir);
  const r = b.reg.resolveFloor({ cwd: outside, launchDir: launch, transcriptPath: tp(launch) }).floor;
  assert.equal(r.info.id, f1.info.id);
  assert.equal(b.reg.floors.size, 1);
});

test('FL-19 起動場所の無い古い hook でも、社員の合図は外の worktree から起動した階に入る(transcript の置き場の完全一致)', () => {
  const c = fresh();
  const launch = mkAgents(path.join(c, 'AI', 'proj'));
  const outside = mkGit(path.join(c, 'wt', 'v035'));
  const { reg } = boot(null);
  const first = reg.resolveFloor({ cwd: launch, transcriptPath: tp(launch) }).floor;
  assert.equal(reg.resolveFloor({ cwd: outside, agentId: 'a1', transcriptPath: tp(launch) }).floor, first);
  assert.equal(reg.floors.size, 1);
});

test('FL-19 transcript が無い(起動場所も不明)ときは cwd の根の階', () => {
  const c = fresh();
  const x = mkGit(path.join(c, 'x'));
  const { reg } = boot(null);
  assert.equal(reg.resolveFloor({ cwd: x }).floor.info.root, x);
});

test('FL-20 番号の並び: 保存した no 昇順。到着順・挿入順に頼らない', () => {
  const c = fresh();
  const dataDir = path.join(c, 'data');
  const roots = ['a', 'b', 'c'].map((k) => mkGit(path.join(c, 'w', k)));
  const a = boot(dataDir);
  for (const r of roots) a.reg.resolveFloor({ cwd: r });
  assert.deepEqual(a.reg.visible().map((f) => f.info.root), roots);
  const b = boot(dataDir);
  b.reg.resolveFloor({ cwd: roots[2] }); b.reg.resolveFloor({ cwd: roots[0] });
  assert.deepEqual(b.reg.visible().map((f) => f.info.root), roots);
  const reg2 = boot(null).reg;
  const f1 = reg2.resolveFloor({ cwd: roots[0] }).floor; const f2 = reg2.resolveFloor({ cwd: roots[1] }).floor;
  reg2.floors.delete(f1.info.id); reg2.floors.set(f1.info.id, f1); // 挿入順を入れ替える
  assert.deepEqual(reg2.visible().map((f) => f.info.id), [f1.info.id, f2.info.id]);
});
