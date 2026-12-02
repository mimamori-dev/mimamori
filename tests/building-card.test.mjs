import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBuildingCardData, renderBuildingCard, buildingPostText, buildingFileName } from '../public/building-card.js';
import { sanitizeTimeline, drawTimelapseFrame, exportTimelapse, isLit, clockLabel, SLOTS } from '../public/timelapse.js';

const daily = { date: '2026-12-01', company: '架空商事', activeFloors: 3, staffTotal: 9, toolRuns: 120, tools: { read: 50, write: 30, run: 30, search: 10 }, mvp: { key: 'demo-2', name: '第2開発部', toolRuns: 70 }, tokensTotal: 1500000 };

// 描いた文字を全部集める見本の ctx
function fakeCtx() {
  const texts = [];
  const ctx = new Proxy({ texts }, {
    get(t, k) { if (k in t) return t[k]; if (k === 'measureText') return (s) => ({ width: String(s).length * 10 }); if (k === 'fillText') return (s) => texts.push(String(s)); return () => {}; },
    set(t, k, v) { t[k] = v; return true; },
  });
  return ctx;
}

test('日報データは許可した項目だけを新しく組み立てる', () => {
  const d = buildBuildingCardData({ ...daily, cwd: 'C:/Users/example/proj', transcript: 'secret', mvp: { key: 'fl-abc', name: '第2開発部', toolRuns: 70, path: 'C:/Users/example/x' } });
  assert.deepEqual(Object.keys(d).sort(), ['activeFloors', 'company', 'date', 'mvp', 'staffTotal', 'tokens', 'toolRuns', 'tools']);
  assert.deepEqual(Object.keys(d.mvp).sort(), ['name', 'toolRuns']);
  assert.equal(d.company, '架空商事'); assert.equal(d.tokens, '1.5M'); assert.equal(d.mvp.name, '第2開発部');
});

test('フロア名・社名にパスやタグが入っていても描かない', () => {
  const bad = { ...daily, company: 'C:/Users/example/proj', mvp: { name: '<task-notification>x', toolRuns: 5 } };
  const d = buildBuildingCardData(bad);
  assert.equal(d.company, 'AIオフィス'); assert.equal(d.mvp.name, '開発部');
  const ctx = fakeCtx(); renderBuildingCard(ctx, d, { size: 'tall' });
  assert.ok(!ctx.texts.some((s) => /Users|<|task-notification/.test(s)));
});

test('壊れた入力でも0件・空として描ける(NaN・負数・文字列)', () => {
  const d = buildBuildingCardData({ date: 'x', activeFloors: -3, staffTotal: 'many', toolRuns: NaN, tools: null, mvp: { name: 'a', toolRuns: 0 } });
  assert.equal(d.activeFloors, 0); assert.equal(d.staffTotal, 0); assert.equal(d.mvp, null); assert.equal(d.date, '');
  const ctx = fakeCtx(); renderBuildingCard(ctx, d); assert.ok(ctx.texts.some((s) => s.includes('まだ稼働がありません')));
  assert.doesNotThrow(() => buildBuildingCardData(null));
});

test('描かれる文字に、許可した項目以外の文字列が無い', () => {
  const d = buildBuildingCardData({ ...daily, extra: 'SECRET-TEXT', commit: 'fix: leak' });
  const ctx = fakeCtx(); renderBuildingCard(ctx, d);
  const all = ctx.texts.join('\n');
  assert.ok(!/SECRET-TEXT|fix: leak/.test(all));
  assert.ok(all.includes('第2開発部') && ctx.texts.includes('120') && all.includes('3'));
  assert.match(buildingPostText(d), /今日動いたのは3フロア\/同時に働いた最大9人\/ツール120回/);
  assert.equal(buildingFileName(d), 'mimamori-building-20261201.png');
});

test('タイムラインは144個の0〜3の整数にそろえ、フロア名を関門に通す', () => {
  const tl = sanitizeTimeline({ date: '2026-12-01', floors: [{ key: 'fl-x', name: '第1開発部', slots: [9, -1, 'a', 2.4], path: 'C:/Users/example' }, { name: 'C:/Users/example/p', slots: [] }, null] });
  assert.equal(tl.floors.length, 3); assert.equal(tl.floors[0].slots.length, SLOTS);
  assert.deepEqual(tl.floors[0].slots.slice(0, 5), [3, 0, 0, 2, 0]);
  assert.equal(tl.floors[1].name, '第2開発部'); assert.deepEqual(Object.keys(tl.floors[0]).sort(), ['name', 'slots']);
  assert.deepEqual(sanitizeTimeline('x'), { date: '', floors: [] });
});

test('窓の明かりは強さで増え、同じ窓はいつも同じ', () => {
  const lit = (lv) => Array.from({ length: 12 }, (_, w) => isLit(lv, 0, w)).filter(Boolean).length;
  assert.equal(lit(0), 0); assert.equal(lit(3), 12); assert.ok(lit(1) <= lit(2) && lit(2) < 12);
  assert.equal(isLit(2, 1, 5), isLit(2, 1, 5)); assert.equal(clockLabel(0), '00:00'); assert.equal(clockLabel(143), '23:50');
});

test('1フレームの絵に、フロア名と時刻だけが文字として出る', () => {
  const tl = sanitizeTimeline({ date: '2026-12-01', floors: [{ name: '第1開発部', slots: Array(144).fill(3) }] });
  const ctx = fakeCtx(); drawTimelapseFrame(ctx, tl, 0.5);
  assert.ok(ctx.texts.includes('12:00') && ctx.texts.includes('第1開発部'));
});

// 偽の時計と偽の録画器で、書き出しの流れを確かめる
test('exportTimelapse: 偽の時計を fps x seconds 回進めると webm の Blob が返る', async () => {
  let tick = null, cleared = false, drawn = 0, started = false;
  const canvas = { width: 1280, height: 720, getContext: () => new Proxy({}, { get: (_, k) => (k === 'fillText' ? () => { drawn++; } : k === 'measureText' ? () => ({ width: 1 }) : () => {}), set: () => true }), captureStream: () => ({}) };
  class Rec { constructor() { this.chunks = []; } start() { started = true; } stop() { this.ondataavailable({ data: new Blob(['x']) }); this.onstop(); } static isTypeSupported() { return true; } }
  const p = exportTimelapse({ date: '2026-12-01', floors: [{ name: '第1開発部', slots: Array(144).fill(2) }] }, { fps: 10, seconds: 2, deps: { canvas, MediaRecorder: Rec, setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { cleared = true; } } });
  await Promise.resolve();
  assert.ok(started);
  for (let i = 0; i < 20; i++) tick();
  const blob = await p;
  assert.ok(cleared); assert.equal(blob.type, 'video/webm'); assert.ok(blob.size > 0); assert.ok(drawn > 0);
});

test('exportTimelapse: MediaRecorder が無い環境ではエラーにする', async () => {
  await assert.rejects(() => exportTimelapse({}, { deps: { MediaRecorder: null, canvas: {} } }), /書き出せません/);
});
