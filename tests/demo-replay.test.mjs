import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadScenario, replay } from '../lib/demo-replay.mjs';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo', 'scenario-rush.json');

// 偽の時計: sleep は待たずに累計だけ進める
function fake() {
  const c = { t: 1_000_000, sent: [] };
  c.now = () => c.t;
  c.sleep = async (ms, signal) => { if (signal?.aborted) return false; c.t += ms; return true; };
  c.send = (ev) => { c.sent.push({ at: c.t, ev }); };
  return c;
}
const raw = [{ atMs: 2000, event: { kind: 'tool', text: 'b' } }, { atMs: 0, event: { kind: 'session_start', text: 'a' } }, { atMs: 5000, event: { kind: 'stop', text: 'c' } }];
const sorted = { steps: raw.slice().sort((x, y) => x.atMs - y.atMs) };

test('atMs の順に、間隔どおり送る', async () => {
  const c = fake();
  await replay(sorted, { send: c.send, sleep: c.sleep, now: c.now });
  assert.deepEqual(c.sent.map((x) => x.ev.kind), ['session_start', 'tool', 'stop']);
  assert.deepEqual(c.sent.map((x) => x.at - 1_000_000), [0, 2000, 5000]);
});

test('loadScenario は atMs で並べ替える', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-'));
  try {
    const f = path.join(dir, 's.json');
    fs.writeFileSync(f, JSON.stringify({ steps: raw }));
    assert.deepEqual(loadScenario(f).steps.map((s) => s.atMs), [0, 2000, 5000]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('speed 倍率で間隔が縮む', async () => {
  const c = fake();
  await replay(sorted, { send: c.send, sleep: c.sleep, now: c.now, speed: 2 });
  assert.deepEqual(c.sent.map((x) => x.at - 1_000_000), [0, 1000, 2500]);
});

test('loop は3秒空けて、2周目も session_start から始まる', async () => {
  const c = fake();
  const ac = new AbortController();
  const base = c.send;
  c.send = (ev) => { base(ev); if (c.sent.length === 4) ac.abort(); };
  await replay(sorted, { send: c.send, sleep: c.sleep, now: c.now, loop: true, signal: ac.signal });
  assert.deepEqual(c.sent.map((x) => x.ev.kind), ['session_start', 'tool', 'stop', 'session_start']);
  assert.equal(c.sent[3].at - c.sent[2].at, 3000);
});

test('signal で止まる(中断済みなら1件も送らない)', async () => {
  const c = fake();
  const ac = new AbortController();
  ac.abort();
  await replay(sorted, { send: c.send, sleep: c.sleep, now: c.now, loop: true, signal: ac.signal });
  assert.equal(c.sent.length, 0);
});

test('実際の待ちでも signal で即座に止まる', async () => {
  const ac = new AbortController();
  const sent = [];
  const p = replay({ steps: [{ atMs: 0, event: { kind: 'session_start' } }, { atMs: 60_000, event: { kind: 'stop' } }] }, { send: (e) => sent.push(e), signal: ac.signal });
  setTimeout(() => ac.abort(), 50);
  await p;
  assert.equal(sent.length, 1);
});

test('quota の resetsInSec は送る時点の resetsAt(秒)になる', async () => {
  const c = fake();
  await replay({ steps: [{ atMs: 0, event: { kind: 'quota', fiveHour: { pct: 1, resetsInSec: 60 } } }] }, { send: c.send, sleep: c.sleep, now: c.now });
  assert.equal(c.sent[0].ev.fiveHour.resetsAt, 1000 + 60);
  assert.equal(c.sent[0].ev.fiveHour.resetsInSec, undefined);
});

test('送る前に伏せ字を通す', async () => {
  const c = fake();
  await replay({ steps: [{ atMs: 0, event: { kind: 'say', text: 'mail me at someone@example.com' } }] }, { send: c.send, sleep: c.sleep, now: c.now });
  assert.ok(!c.sent[0].ev.text.includes('@'));
});

test('台本: 6人が1人ずつ出社し、パス・メール・トークン風の文字列を含まない', () => {
  const s = loadScenario(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const re of [/[A-Za-z]:\\/, /\/Users\//, /\/home\//, /@/, /<\/?task-notification/i, /sk-[A-Za-z0-9]{8,}/, /ghp_|xox[bp]-|AKIA[0-9A-Z]{8}|eyJ[A-Za-z0-9]{10}/, /[A-Za-z0-9_-]{32,}/]) {
    assert.ok(!re.test(text), `含まれてはいけない: ${re}`);
  }
  assert.equal(s.steps[0].event.kind, 'session_start');
  const starts = s.steps.filter((x) => x.event.kind === 'subagent_start');
  assert.equal(starts.length, 6);
  assert.ok(starts[0].atMs >= 3000);
  for (let i = 2; i < 6; i++) assert.ok(starts[i].atMs - starts[i - 1].atMs >= 30000);
  assert.equal(s.steps.filter((x) => x.event.kind === 'waiting').length, 1);
  const dones = s.steps.filter((x) => x.event.kind === 'subagent_done').map((x) => x.event.agentId).sort();
  // 実装担当は最後まで働き続ける(休みに落とさない)。ほかの5人は1人ずつ完了
  assert.deepEqual(dones, starts.map((x) => x.event.agentId).filter((a) => a !== 'a-imp').sort());
});

test('周回しても利用率は減らず、増えるだけ(デモの利用率が 51→38 と戻らない)', async () => {
  const c = fake();
  const ac = new AbortController();
  const steps = [{ atMs: 0, event: { kind: 'quota', fiveHour: { pct: 38, resetsInSec: 100 }, sevenDay: { pct: 12, resetsInSec: 100 } } }, { atMs: 10, event: { kind: 'quota', fiveHour: { pct: 51, resetsInSec: 100 }, sevenDay: { pct: 12, resetsInSec: 100 } } }];
  const base = c.send;
  c.send = (ev) => { base(ev); if (c.sent.length === 4) ac.abort(); };
  await replay({ steps }, { send: c.send, sleep: c.sleep, now: c.now, loop: true, signal: ac.signal });
  assert.deepEqual(c.sent.map((x) => x.ev.fiveHour.pct), [38, 51, 51, 51]);
});

test('同梱の台本: 人数は1回に1人・30秒以上の間隔で変わり、2周目は出社の場面を飛ばして休みに落とさない', async () => {
  const sc = loadScenario(file);
  assert.ok(sc.loopFromMs > 0);
  assert.ok(!sc.steps.some((s) => s.event.kind === 'stop'), 'stop があるとフロアが休みに落ちる');
  const changes = sc.steps.filter((s) => s.atMs >= sc.loopFromMs && (s.event.kind === 'subagent_start' || s.event.kind === 'subagent_done'));
  for (let i = 1; i < changes.length; i++) assert.ok(changes[i].atMs - changes[i - 1].atMs >= 30000, `${i} 番目の間隔`);
  const c = fake();
  const ac = new AbortController();
  const total = sc.steps.length + sc.steps.filter((s) => s.atMs >= sc.loopFromMs).length;
  const base = c.send;
  c.send = (ev) => { base(ev); if (c.sent.length === total) ac.abort(); };
  await replay(sc, { send: c.send, sleep: c.sleep, now: c.now, loop: true, signal: ac.signal });
  assert.equal(c.sent.filter((x) => x.ev.kind === 'session_start').length, 1);
  assert.equal(c.sent.filter((x) => x.ev.kind === 'prompt').length, 1);
});
