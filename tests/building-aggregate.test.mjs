import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, floorStatus, createDailyTracker, orderFloors, localDate, slotOf, looksLikeError } from '../lib/building.mjs';
import { publicBuilding, publicDaily, publicTimeline } from '../lib/building-view.mjs';
import { checkBuildingSummary, checkBuildingDaily, checkTimeline } from '../lib/building-contract.mjs';

const member = (status) => ({ seat: 's', status });
const baseSnap = () => ({ members: [member('working'), member('idle')], waiting: null, decisions: [], usage: { tokens: { input: 100, output: 20, total: 150 }, usd: 0.5, jpy: 75 }, quota: null });
const entry = (id, { snap = {}, ...over } = {}) => ({
  id, key: id.startsWith('demo') ? id : `fl-${id.padEnd(10, '0').slice(0, 10)}`, name: `第${id.slice(-1)}開発部`, folderName: `real-folder-${id}`,
  snap: { ...baseSnap(), ...snap }, errorSince: null, lastEventAt: 1_000_000, ...over,
});

test('トークン・金額は合計し、利用枠は足さずに更新が最新の1件を採る', () => {
  const a = entry('demo-1', { snap: { quota: { fiveHour: { pct: 10, resetsAt: 1 }, sevenDay: null, updatedAt: 100 } } });
  const b = entry('demo-2', { snap: { quota: { fiveHour: { pct: 40, resetsAt: 2 }, sevenDay: { pct: 5, resetsAt: 3 }, updatedAt: 200 } } });
  const s = summarize([a, b], 1_010_000, { company: '社' });
  assert.equal(s.tokensIn, 200);
  assert.equal(s.tokensOut, 40);
  assert.equal(s.tokensTotal, 300);
  assert.equal(s.usd, 1);
  assert.equal(s.quota.fiveHour.pct, 40, '足し算ではなく最新の1件');
  assert.equal(s.quota.sevenDay.pct, 5);
});

test('状態: エラー > 確認待ち > 作業中 > 休み。休みは社員0人', () => {
  const t = 2_000_000;
  const err = floorStatus({ snap: { members: [member('working')] }, errorSince: 5, lastEventAt: t }, t);
  assert.deepEqual([err.status, err.alert], ['error', 'error']);
  const wait = floorStatus({ snap: { members: [member('waiting')], waiting: { kind: 'permission' } }, lastEventAt: t }, t);
  assert.deepEqual([wait.status, wait.alert, wait.staff], ['waiting', 'waiting', 1]);
  const idlePrompt = floorStatus({ snap: { members: [member('waiting')], waiting: { kind: 'idle' } }, lastEventAt: t }, t);
  assert.equal(idlePrompt.alert, null, '次の指示待ちは確認待ちに数えない');
  const dec = floorStatus({ snap: { members: [member('working')], decisions: [{ status: 'pending' }, { status: 'answered' }] }, lastEventAt: t }, t);
  assert.deepEqual([dec.alert, dec.alertCount], ['waiting', 1]);
  const work = floorStatus({ snap: { members: [member('working'), member('working')] }, lastEventAt: t }, t + 4000);
  assert.deepEqual([work.status, work.staff, work.idleSec], ['working', 2, 4]);
  const idle = floorStatus({ snap: { members: [member('idle')] }, lastEventAt: null }, t);
  assert.deepEqual([idle.status, idle.staff, idle.alert], ['idle', 0, null]);
});

test('承認待ちは階ごと: その階のカードの数だけがその階に出て、ビル全体の件数は階ごとの和になる', () => {
  const a = entry('demo-1', { lastEventAt: 10 });
  const b = entry('demo-2', { lastEventAt: 99, approvalsHere: 2 });
  const s = summarize([a, b], 100, {});
  assert.equal(s.waitingCount, 2);
  assert.equal(s.floors.find((f) => f.id === 'demo-2').alert, 'approval');
  assert.equal(s.floors.find((f) => f.id === 'demo-2').alertCount, 2);
  assert.equal(s.floors.find((f) => f.id === 'demo-1').alert, null);
  const t = summarize([entry('demo-1', { approvalsHere: 1 }), entry('demo-2', { approvalsHere: 1 })], 100, {});
  assert.equal(t.waitingCount, 2); assert.deepEqual(t.floors.map((f) => f.alertCount), [1, 1]);
});

test('稼働フロア数・確認待ち件数・並び順(確認待ち・エラー → 作業中 → 休み)', () => {
  const a = entry('demo-1');
  const b = entry('demo-2', { snap: { members: [member('waiting')], waiting: { kind: 'question' } } });
  const c = entry('demo-3', { snap: { members: [member('idle')] } });
  const s = summarize([a, b, c], 1_001_000, {});
  assert.equal(s.activeFloors, 2);
  assert.equal(s.floorCount, 3);
  assert.equal(s.waitingCount, 1);
  assert.deepEqual(orderFloors(s.floors).map((f) => f.status), ['waiting', 'working', 'idle']);
});

test('許可リストを通した値は契約に合い、フォルダ名は標準の表示に出ない', () => {
  const s = summarize([entry('demo-1'), entry('demo-2')], 1_001_000, { company: '社名' });
  const std = publicBuilding(s);
  assert.deepEqual(checkBuildingSummary(std), []);
  assert.ok(!JSON.stringify(std).includes('real-folder'));
  const own = publicBuilding(s, { own: true });
  assert.deepEqual(checkBuildingSummary(own, { own: true }), []);
  assert.ok(own.floors.every((f) => f.folderName.startsWith('real-folder')));
  // 内部の余計な項目(snap・id・パス)は型の組み立てで落ちる
  const dirty = { ...s, extra: 'C:/Users/example/secret', floors: s.floors.map((f) => ({ ...f, path: 'C:/Users/example/x', snap: { a: 1 } })) };
  assert.ok(!JSON.stringify(publicBuilding(dirty)).includes('example'));
});

test('日報・タイムライン: 偽の時計で日付とスロットが決まり、日をまたぐと数え直す', () => {
  let t = new Date(2026, 11, 1, 9, 30, 0).getTime();
  const tr = createDailyTracker({ now: () => t });
  assert.equal(localDate(t), '2026-12-01');
  assert.equal(slotOf(t), 57);
  const entries = [{ id: 'demo-1', key: 'demo-1', name: '第1開発部' }, { id: 'demo-2', key: 'demo-2', name: '第2開発部' }];
  for (let i = 0; i < 6; i++) tr.record('demo-1', { toolKind: 'write' });
  tr.record('demo-1', { toolKind: 'read' });
  tr.record('demo-2', { toolKind: 'run' });
  tr.record('demo-2', { alert: true });
  tr.noteStaff(5); tr.noteStaff(3);
  const d = tr.daily(entries);
  assert.deepEqual([d.toolRuns, d.tools.write, d.tools.read, d.tools.run, d.activeFloors, d.staffPeak, d.mvp.key], [8, 6, 1, 1, 2, 5, 'demo-1']);
  const pub = publicDaily(d, { company: '社', staffTotal: 2, tokensTotal: 1234 });
  assert.deepEqual(checkBuildingDaily(pub), []);
  const tl = publicTimeline(tr.timeline(entries));
  assert.deepEqual(checkTimeline(tl), []);
  assert.equal(tl.floors[0].slots[57], 2);
  assert.equal(tl.floors[1].slots[57], 3);
  t = new Date(2026, 11, 2, 0, 5, 0).getTime();
  assert.equal(tr.daily(entries).toolRuns, 0, '日付が変わったら数え直す');
  assert.equal(tr.timeline(entries).date, '2026-12-02');
});

test('エラーらしい通知の文を見分ける', () => {
  assert.ok(looksLikeError('Tool failed with error'));
  assert.ok(!looksLikeError('Claude needs your permission to use Bash'));
});

test('質問1つは、ビルでも1件と数える(snapshot.waiting にも同じ質問が出るため二重に数えない)', () => {
  const q = entry('demo-1', { snap: { members: [member('waiting')], waiting: { kind: 'question' }, decisions: [{ status: 'pending' }] } });
  const s = summarize([q, entry('demo-2')], 1_001_000, {});
  assert.equal(s.waitingCount, 1);
  assert.equal(s.floors.find((f) => f.id === 'demo-1').alertCount, 1);
});
