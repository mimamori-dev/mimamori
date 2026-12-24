import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WEIGHTS, weightedTokens, createCalibration, estimateWindow, todayLeftPct, fmtMan, todayLeftEnabled, todayLeftLine, TODAY_LEFT_KEY } from '../public/quota-estimate.js';

const NOW = Date.UTC(2026, 11, 20, 3, 0, 0); // 固定の「今」(ms)
const sec = (ms) => Math.floor(ms / 1000);

test('重み付き: 入力1・出力5・書き込み1.25・読み込み0.1(読み込みをそのまま足さない)', () => {
  assert.deepEqual(WEIGHTS, { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 });
  assert.equal(weightedTokens({ input: 100, output: 10, cacheWrite: 80, cacheRead: 1000 }), 100 + 50 + 100 + 100);
  // 読み込みが100万あっても、そのまま足した100万にはならない
  assert.ok(weightedTokens({ input: 0, output: 0, cacheWrite: 0, cacheRead: 1_000_000 }) <= 100_000);
  assert.equal(weightedTokens(null), 0);
  assert.equal(weightedTokens({ input: 'x', output: -5 }), 0);
});

test('%が取れないとき(null・NaN・resetsAT なし)は目安を出さず ok:false', () => {
  for (const w of [null, undefined, {}, { pct: null, resetsAt: 1 }, { pct: 10 }, { pct: NaN, resetsAt: 5 }]) {
    const r = estimateWindow({ win: w, kind: 'week', nowMs: NOW, calib: null });
    assert.equal(r.ok, false);
    assert.equal(r.remainingTokens, undefined);
    assert.equal(r.pace, undefined);
  }
});

test('残りトークン = 使ったトークン(重み付き) ÷ 進んだ% × 残り%', () => {
  const cal = createCalibration(null);
  cal.update('week', { pct: 40, resetsAt: sec(NOW) + 86400 }, { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW);
  cal.update('week', { pct: 40, resetsAt: sec(NOW) + 86400 }, { input: 1_000_000, output: 200_000, cacheWrite: 0, cacheRead: 50_000_000 }, NOW);
  // 重み付き = 1,000,000 + 1,000,000 + 5,000,000 = 7,000,000。pct は 40→50 に進んだとする
  const w = { pct: 50, resetsAt: sec(NOW) + 86400 };
  const r = estimateWindow({ win: w, kind: 'week', nowMs: NOW, calib: cal.get('week', w) });
  assert.equal(r.ok, true);
  assert.equal(Math.round(r.remainingTokens), 35_000_000); // 7,000,000 ÷ 10 × 50
});

test('1%も進んでいない・トークンが0 のときは残りトークンを作らない(ok だが remainingTokens は null)', () => {
  const cal = createCalibration(null);
  const w = { pct: 40, resetsAt: sec(NOW) + 3600 };
  cal.update('five', w, { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW);
  cal.update('five', w, { input: 5000, output: 100, cacheWrite: 0, cacheRead: 0 }, NOW);
  const r = estimateWindow({ win: w, kind: 'five', nowMs: NOW, calib: cal.get('five', w) });
  assert.equal(r.ok, true);
  assert.equal(r.remainingTokens, null);
});

test('ターンでトークンが 0 に戻っても累計は減らない。枠が切り替わると数え直す', () => {
  const cal = createCalibration(null);
  const w = { pct: 10, resetsAt: sec(NOW) + 3600 };
  cal.update('five', w, { input: 100, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW);
  cal.update('five', w, { input: 300, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW);
  cal.update('five', w, { input: 50, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW); // ターンが変わった
  assert.equal(cal.get('five', w).w, 200 + 50);
  const w2 = { pct: 3, resetsAt: sec(NOW) + 3600 + 5 * 3600 };
  assert.equal(cal.get('five', w2), null);
  cal.update('five', w2, { input: 60, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW);
  assert.equal(cal.get('five', w2).pct0, 3);
});

test('保存した値の読み書き(壊れた値は捨てる)', () => {
  const cal = createCalibration(null);
  const w = { pct: 10, resetsAt: sec(NOW) + 3600 };
  cal.update('five', w, { input: 10, output: 0, cacheWrite: 0, cacheRead: 0 }, NOW);
  const back = createCalibration(JSON.parse(JSON.stringify(cal.dump())));
  assert.equal(back.get('five', w).pct0, 10);
  assert.doesNotThrow(() => createCalibration('xx'));
  assert.doesNotThrow(() => createCalibration({ five: { pct0: 'a' } }));
});

test('戻る日時まで持つか: 週の半分で60%使ったら金曜までに届く / 20%なら持つ', () => {
  const resetsAt = sec(NOW) + 3.5 * 86400;
  const hot = estimateWindow({ win: { pct: 60, resetsAt }, kind: 'week', nowMs: NOW, calib: null });
  assert.equal(hot.pace.willReach, true);
  // 開始から3.5日で60% → 100% は5.83日目(開始+5.83日 = 今+2.33日)
  assert.ok(Math.abs(hot.pace.reachAtMs - (NOW + 2.3333 * 86400_000)) < 60_000);
  const cool = estimateWindow({ win: { pct: 20, resetsAt }, kind: 'week', nowMs: NOW, calib: null });
  assert.equal(cool.pace.willReach, false);
});

test('5時間枠も同じ式。経過が短すぎる・0%のときはペースを作らない(持つ扱いにもしない)', () => {
  const resetsAt = sec(NOW) + 2 * 3600; // 開始は3時間前
  const r = estimateWindow({ win: { pct: 90, resetsAt }, kind: 'five', nowMs: NOW, calib: null });
  assert.equal(r.pace.willReach, true);
  const early = estimateWindow({ win: { pct: 5, resetsAt: sec(NOW) + 5 * 3600 - 30 }, kind: 'five', nowMs: NOW, calib: null });
  assert.equal(early.pace, null);
  const zero = estimateWindow({ win: { pct: 0, resetsAt }, kind: 'five', nowMs: NOW, calib: null });
  assert.equal(zero.pace.willReach, false);
});

test('今日の残り: 戻る日時から数えた1日ごとに 100÷7 ずつの累計を目安にする', () => {
  // 戻りまで 3.5日 → 4日目(残り日数 ceil=4 → 今日は 7-4+1=4日目)。4日目終わりの累計 = 100*4/7 = 57.14
  const resetsAt = sec(NOW) + 3.5 * 86400;
  assert.ok(Math.abs(todayLeftPct({ pct: 30, resetsAt, nowMs: NOW }) - (400 / 7 - 30)) < 0.01);
  assert.equal(todayLeftPct({ pct: 80, resetsAt, nowMs: NOW }), 0); // 超えていたら 0
  assert.equal(todayLeftPct({ pct: null, resetsAt, nowMs: NOW }), null);
  assert.equal(todayLeftPct({ pct: 10, resetsAt: sec(NOW) - 5, nowMs: NOW }), null);
});

test('今日の残り: 設定が無ければ出ない。設定でオンにすると出る', () => {
  const resetsAt = sec(NOW) + 3.5 * 86400;
  const est = estimateWindow({ win: { pct: 30, resetsAt }, kind: 'week', nowMs: NOW, calib: null });
  const store = (v) => ({ getItem: (k) => (k === TODAY_LEFT_KEY ? v : null) });
  assert.equal(todayLeftEnabled(store(null)), false, '既定はオフ');
  assert.equal(todayLeftEnabled({ getItem() { throw new Error('x'); } }), false, '読めなくてもオフ');
  assert.equal(todayLeftEnabled(store('0')), false);
  assert.equal(todayLeftEnabled(store('1')), true);
  assert.equal(todayLeftLine(est, todayLeftEnabled(store(null))), null, '既定では「今日の残り」を出さない');
  assert.match(todayLeftLine(est, todayLeftEnabled(store('1'))), /^今日の残り 約\d+%分$/);
  const used = estimateWindow({ win: { pct: 80, resetsAt }, kind: 'week', nowMs: NOW, calib: null });
  assert.match(todayLeftLine(used, true), /使い切りました/);
  // 残りトークンと「持つか」は設定に関わらず計算に残る
  assert.ok(est.pace && 'remainingTokens' in est);
});

test('今日の残り: office.js は設定の判定を通してだけ出し、残りトークン・持つかの行は設定に左右されない', async () => {
  const fs = await import('node:fs');
  const js = fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  assert.ok(js.includes('todayLeftLine(est, todayLeftEnabled(globalThis.localStorage, serverTodayLeft))'));
  assert.ok(!js.includes('est.todayLeftPct'), '設定を通さず直接出していない');
  assert.ok(js.includes('残りトークン: 計測中') && js.includes('戻る日時まで持ちます'));
});

test('万トークンの丸め', () => {
  assert.equal(fmtMan(35_000_000), '3500万');
  assert.equal(fmtMan(123_456), '12万');
  assert.equal(fmtMan(4_000), '0.4万');
  assert.equal(fmtMan(120_000_000), '1.2億');
});

test('画面と文書がつながっている(office.js が部品を使い、文書がある)', () => {
  const office = fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  assert.ok(office.includes("from './quota-estimate.js'"));
  assert.ok(fs.existsSync(new URL('../docs/quota-estimate.md', import.meta.url)));
  assert.ok(office.includes('複数の階や画面の外の作業は数えないため、少なめに出ます'));
  assert.ok(fs.readFileSync(new URL('../docs/quota-estimate.md', import.meta.url), 'utf8').includes('複数の階や画面の外の作業は数えないため、少なめに出ます'));
});

test('札は画面上部の中央(top 指定・bottom なし・手前)', () => {
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const all = [...css.matchAll(/\.quota-notice\s*\{([^}]*)\}/g)].map((m) => m[1]).join(';');
  assert.match(all, /top:\s*calc\(var\(--bar-real,\s*var\(--bar-h\)\)\s*\+\s*6px\)/); // 上の帯の真下(.building-toast と同じ)
  assert.doesNotMatch(all, /bottom:/);
  assert.doesNotMatch(css, /@media[^{]*\{\s*\.quota-notice/);
  assert.match(all, /left:\s*50%/);
  assert.ok(Number(/z-index:\s*(\d+)/.exec(all)?.[1]) >= 100);
});

