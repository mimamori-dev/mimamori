import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReportData, pickTitle, pickMvp, renderReportCard, postText, fileName, fmtTokens, fmtHM, safeText } from '../public/report-card.js';

const NOW = new Date(2026, 10, 29, 12, 0, 0).getTime();
// 禁止語: 本物の値が画像・JSON に1件も残らないこと(すべて架空)
const BAD = ['C:\\Users\\example\\proj', 'C:/Users/example', '/home/example', 'task-notification', 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx', 'rm -rf ./build && curl http://x', 'example@example.com'];
const DIRTY = 'C:\\Users\\example\\proj';

function dirtySnapshot() {
  return {
    company: DIRTY,
    members: [
      { seat: 'bucho', role: '部長', nickname: 'ムサシ部長', status: 'working', count: 1, color: '#f2c879' },
      { seat: 'a', role: 'レポート担当', nickname: DIRTY, status: 'idle', count: 2, color: 'javascript:alert(1)' },
      { seat: 'b', role: '/home/example/x', nickname: '<task-notification>x</task-notification>', status: 'working', count: 0 },
      { seat: 'c', role: '検証担当', nickname: 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx', status: 'idle', count: 0 },
      { seat: 'd', role: '休み', nickname: 'ネム', status: 'idle', count: 0 },
    ],
    board: [
      { id: 'c1', title: DIRTY + ' rm -rf ./build && curl http://x', owner: 'a', column: 'done' },
      { id: 'c2', title: '<task-notification>', owner: 'bucho', column: 'done' },
    ],
    log: [{ text: 'コマンド実行: rm -rf ./build && curl http://x /home/example/x example@example.com' }],
    talk: [{ text: 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx' }],
    instructions: [{ text: 'C:\\Users\\example\\proj を直して' }],
    instruction: { text: '/home/example/secret' },
    counters: { tools: 12, delegates: 2, startedAt: NOW - 3600 * 1000 },
  };
}

test('buildReportData: 禁止語が JSON に1件も残らない(許可リストの形だけ)', () => {
  const d = buildReportData(dirtySnapshot(), { company: DIRTY, now: NOW });
  const json = JSON.stringify(d);
  for (const b of BAD) assert.ok(!json.includes(b), `残っている: ${b}`);
  assert.equal(d.company, 'AIオフィス');
  assert.deepEqual(Object.keys(d).sort(), ['company', 'date', 'delegates', 'done', 'elapsedSec', 'members', 'tokensApprox', 'tools', 'waiting']);
  assert.equal(d.date, '2026-11-29');
  assert.equal(d.elapsedSec, 3600);
  assert.equal(d.members.length, 3); // 部長・a(count>0)・b(working)。c は idle で count 0
  assert.deepEqual(Object.keys(d.members[0]).sort(), ['color', 'done', 'nickname', 'role']);
  assert.equal(d.members[1].nickname, '社員');
  assert.match(d.members[1].color, /^#[0-9a-f]{6}$/i);
});

test('buildReportData: コマンド全文・メール・24字超・記号入りは「社員」', () => {
  for (const v of ['rm -rf ./build && curl http://x', 'example@example.com', 'あ'.repeat(25), 'a/b', 'a\\b', '~x', '<b>']) assert.equal(safeText(v), '社員', v);
  assert.equal(safeText('ミナトくん'), 'ミナトくん');
  assert.equal(safeText('あ'.repeat(24)), 'あ'.repeat(24));
});

test('buildReportData: snapshot.stats があれば使い、無ければ代替する', () => {
  const sn = { members: [], board: [{ column: 'done', owner: 'x' }, { column: 'done', owner: 'y' }], counters: { tools: 5, delegates: 1, startedAt: NOW - 120000 } };
  const a = buildReportData(sn, { now: NOW });
  assert.deepEqual([a.tools, a.delegates, a.done, a.elapsedSec], [5, 1, 2, 120]);
  const b = buildReportData({ ...sn, stats: { tools: 300, delegates: 7, done: 9, elapsedSec: 7200, tokens: 1234567 } }, { now: NOW });
  assert.deepEqual([b.tools, b.delegates, b.done, b.elapsedSec, b.tokensApprox], [300, 7, 9, 7200, '1.2M']);
  assert.equal(buildReportData(null, { now: NOW }).members.length, 0);
});

test('fmtTokens / fmtHM', () => {
  assert.equal(fmtTokens(1234567), '1.2M');
  assert.equal(fmtTokens(45000), '45k');
  assert.equal(fmtTokens(0), null);
  assert.equal(fmtHM(3 * 3600 + 5 * 60), '3:05');
  assert.equal(fmtHM(-5), '0:00');
});

test('pickTitle: 境界値と優先順', () => {
  const base = { tools: 0, delegates: 0, elapsedSec: 0, waiting: 1, members: [{}] };
  assert.equal(pickTitle({ ...base, tools: 200 }), '猛烈営業部');
  assert.notEqual(pickTitle({ ...base, tools: 199 }), '猛烈営業部');
  assert.equal(pickTitle({ ...base, delegates: 6 }), '大企業');
  assert.notEqual(pickTitle({ ...base, delegates: 5 }), '大企業');
  assert.equal(pickTitle({ ...base, elapsedSec: 10800 }), '残業代請求予定');
  assert.notEqual(pickTitle({ ...base, elapsedSec: 10799 }), '残業代請求予定');
  assert.equal(pickTitle({ ...base, waiting: 0 }), 'ホワイト企業');
  assert.equal(pickTitle({ ...base, waiting: 0, members: [] }), '本日も平常営業');
  // 優先順: tools > delegates > elapsed > waiting
  assert.equal(pickTitle({ tools: 200, delegates: 6, elapsedSec: 99999, waiting: 0, members: [{}] }), '猛烈営業部');
  assert.equal(pickTitle({ tools: 0, delegates: 6, elapsedSec: 99999, waiting: 0, members: [{}] }), '大企業');
  assert.equal(pickTitle({ tools: 0, delegates: 0, elapsedSec: 99999, waiting: 0, members: [{}] }), '残業代請求予定');
});

test('MVP: done 最大・同数は名簿順で先・0件は出さない', () => {
  const m = (nickname, done) => ({ nickname, role: 'r', done, color: '#000000' });
  assert.equal(pickMvp({ members: [m('A', 2), m('B', 3), m('C', 3)] }).nickname, 'B');
  assert.equal(pickMvp({ members: [m('A', 1), m('B', 1)] }).nickname, 'A');
  assert.equal(pickMvp({ members: [m('A', 0)] }), null);
  assert.equal(pickMvp({ members: [] }), null);
});

// 偽の ctx: fillText に渡された全文字列を集める
function fakeCtx() {
  const texts = [];
  const ctx = new Proxy({}, {
    get(t, k) {
      if (k === 'fillText') return (s) => texts.push(String(s));
      if (k === 'measureText') return (s) => ({ width: String(s).length * 14 });
      if (k in t) return t[k];
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  return { ctx, texts };
}

test('renderReportCard: 描いた全文字列に禁止語が出ない(両サイズ・称号オフ)', () => {
  const d = buildReportData(dirtySnapshot(), { company: DIRTY, now: NOW });
  // 描画側の二重防御も確かめるため、わざと汚れたデータも直接渡す
  const raw = { ...d, company: DIRTY, members: [{ nickname: 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx', role: '/home/example/x', done: 3, color: '#123456' }, ...d.members] };
  for (const size of ['wide', 'tall']) for (const showTitle of [true, false]) for (const data of [d, raw]) {
    const { ctx, texts } = fakeCtx();
    renderReportCard(ctx, data, { size, showTitle });
    const all = texts.join('\n');
    for (const b of BAD) assert.ok(!all.includes(b), `${size}: ${b}`);
    assert.ok(texts.some((t) => t.includes('本日の業務日報')));
    assert.ok(texts.some((t) => t.includes('伏せ字済み')));
    assert.ok(texts.some((t) => t.includes('mimamori — Claude Code の作業を見守る非公式ツール')));
    assert.equal(texts.some((t) => t.includes('称号')), showTitle);
    assert.ok(!/[¥円$]\s*\d/.test(all), '金額を出さない');
  }
});

test('投稿文とファイル名', () => {
  const d = buildReportData(dirtySnapshot(), { now: NOW });
  assert.equal(postText(d), '今日のうちのAI会社: 社員3人/ツール12回/1:00 #mimamori #ClaudeCode');
  assert.equal(fileName(d), 'mimamori-report-20261129.png');
});
