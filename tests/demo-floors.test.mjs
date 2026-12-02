import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadScenario, loadFloors, floorScenario, replayFloors } from '../lib/demo-replay.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const floorsFile = path.join(root, 'demo', 'floors.json');
const scenario = loadScenario(path.join(root, 'demo', 'scenario-rush.json'));

// 偽の時計: 全フロアで共有。sleep は待たずに時計を進め、短い順に起こす
function fakeClock() {
  const c = { t: 0, q: [] };
  c.now = () => 1_000_000 + c.t;
  c.sleep = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    c.q.push({ at: c.t + ms, resolve, signal });
    c.q.sort((a, b) => a.at - b.at);
    queueMicrotask(() => c.pump());
  });
  c.timer = null;
  c.pump = () => { // 全員が待ちに入ったら、いちばん近い待ちだけ進める
    clearTimeout(c.timer);
    c.timer = setTimeout(() => { const n = c.q.shift(); if (n) { c.t = Math.max(c.t, n.at); n.resolve(!n.signal?.aborted); } if (c.q.length) c.pump(); }, 0);
  };
  return c;
}

test('floors.json: 架空の3フロア(第1〜第3開発部)、cwd は C:/Users/example 形式', () => {
  const f = loadFloors(floorsFile);
  assert.deepEqual(f.map((x) => x.id), ['demo-1', 'demo-2', 'demo-3']);
  assert.deepEqual(f.map((x) => x.name), ['第1開発部', '第2開発部', '第3開発部']);
  for (const x of f) assert.match(x.cwd, /^C:\/Users\/example\//);
  assert.equal(f.filter((x) => x.quota).length, 1, '利用枠はアカウント共通なので1フロアだけが送る');
});

test('loadFloors: 実在らしいパス・範囲外の id は受け付けない', () => {
  const tmp = path.join(root, 'tests', `.tmp-floors-${process.pid}.json`);
  try {
    for (const bad of [{ id: 'demo-1', name: 'a', cwd: 'C:/Users/someone/x' }, { id: 'demo-9', name: 'a', cwd: 'C:/Users/example/x' }]) {
      fs.writeFileSync(tmp, JSON.stringify({ floors: [bad] }));
      assert.throws(() => loadFloors(tmp));
    }
  } finally { fs.rmSync(tmp, { force: true }); }
});

test('floorScenario: 担当を絞ると他の担当の動きが外れる', () => {
  const [, , f3] = loadFloors(floorsFile);
  const sc = floorScenario(scenario, f3);
  assert.ok(sc.steps.length > 0 && sc.steps.length < scenario.steps.length);
  for (const s of sc.steps) {
    assert.ok(!s.event.agentId || f3.agents.includes(s.event.agentId));
    assert.notEqual(s.event.kind, 'quota');
  }
  const starts = sc.steps.filter((s) => s.event.kind === 'subagent_start').map((s) => s.event.agentId);
  assert.deepEqual(starts.sort(), ['a-imp', 'a-qa']);
});

test('replayFloors: 3フロアが同時に動き、開始は offsetMs ずつずれる', async () => {
  const c = fakeClock();
  const ac = new AbortController();
  const sent = [];
  const floors = loadFloors(floorsFile);
  await replayFloors(scenario, floors, {
    send: (f, ev) => { sent.push({ id: f.id, at: c.t, ev }); if (c.t > 300_000) ac.abort(); },
    loop: false, signal: ac.signal, sleep: c.sleep, now: c.now,
  });
  const first = (id) => sent.find((x) => x.id === id && x.ev.kind === 'session_start').at;
  assert.equal(first('demo-1'), 0);
  assert.equal(first('demo-2'), 2500);
  assert.equal(first('demo-3'), 5000);
  // 同時: 第2フロアが始まったとき、第1フロアはまだ動いている(最後のイベントより前)
  const lastOf1 = Math.max(...sent.filter((x) => x.id === 'demo-1').map((x) => x.at));
  assert.ok(lastOf1 > 5000);
  for (const id of ['demo-1', 'demo-2', 'demo-3']) assert.ok(sent.some((x) => x.id === id && x.ev.kind === 'waiting'), id);
  assert.ok(sent.every((x) => x.ev.project === x.id), 'フロアの宣言が混ざらない');
  assert.ok(sent.every((x) => x.ev.cwd === floors.find((f) => f.id === x.id).cwd), '架空の cwd が伏せ字で壊れず届く');
});

test('フロアの設定・台本に、実在らしいユーザー名入りのパスや鍵が無い', () => {
  const text = fs.readFileSync(floorsFile, 'utf8');
  assert.ok(!/Users\/(?!example\/)/.test(text));
  assert.ok(!/sk-[A-Za-z0-9]{8,}|@/.test(text));
});

test('台本のツールの動きは、どれも読む・書く・実行・検索のどれかに数えられる(日報の棒が全部0回にならない)', async () => {
  const { toolKindOf } = await import('../lib/public-view.mjs');
  const tools = scenario.steps.filter((s) => s.event.kind === 'tool');
  assert.ok(tools.length > 0);
  for (const s of tools) assert.notEqual(toolKindOf(s.event.toolName), 'other', s.event.text);
  const kinds = new Set(tools.map((s) => toolKindOf(s.event.toolName)));
  assert.deepEqual([...kinds].sort(), ['read', 'run', 'search', 'write']);
});

test('loadFloors(file, count): 1〜8 の架空のフロア。4つ目以降も架空の名前とパスだけ', async () => {
  const { loadFloors } = await import('../lib/demo-replay.mjs');
  const file = new URL('../demo/floors.json', import.meta.url);
  const f8 = loadFloors(file, 8);
  assert.equal(f8.length, 8);
  assert.deepEqual(f8.map((f) => f.id), ['demo-1', 'demo-2', 'demo-3', 'demo-4', 'demo-5', 'demo-6', 'demo-7', 'demo-8']);
  assert.ok(f8.every((f) => f.cwd.startsWith('C:/Users/example/') && /^第[1-8]開発部$/.test(f.name)));
  assert.equal(loadFloors(file, 2).length, 2);
  assert.throws(() => loadFloors(file, 9), /1〜8/);
  assert.throws(() => loadFloors(file, 0), /1〜8/);
  assert.equal(loadFloors(file).length, 3);
});

test('askAtMs: 第2フロアだけ質問が早い時刻に出て、保つ間ほかの場面は後ろへずれる。質問は1回だけ', async () => {
  const { ASK_HOLD_MS } = await import('../lib/demo-replay.mjs');
  const [f1, f2] = loadFloors(floorsFile);
  const s2 = floorScenario(scenario, f2);
  const asks = s2.steps.filter((s) => s.event.kind === 'ask');
  assert.equal(asks.length, 1);
  assert.equal(asks[0].atMs, f2.askAtMs);
  assert.ok(f2.askAtMs >= scenario.loopFromMs, '2周目以降も質問が出る');
  const w = s2.steps.find((s) => s.event.kind === 'waiting');
  assert.ok(w && w.atMs >= asks[0].atMs);
  const next = s2.steps.find((s) => s.atMs > w.atMs && s.event.kind === 'tool');
  assert.ok(next.atMs - asks[0].atMs >= ASK_HOLD_MS - 1000, '確認待ちが数十秒は続く');
  assert.ok(s2.steps.every((s, i, a) => !i || a[i - 1].atMs <= s.atMs), '時刻順');
  assert.equal(floorScenario(scenario, f1).steps.find((s) => s.event.kind === 'ask').atMs, 210000, '他のフロアは台本のまま');
});
