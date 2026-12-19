import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speechText, turnsOf, frameAt, totalMs, createStageTracker, assignSeats, seatPlan, roomSeats, minutesRows, isOwnRow, GATHER_MS, TURN_MS, VERDICT_MS, ROOM_SEATS } from '../public/meeting-view.js';

// 0.3.5 段3: 会議・議事録の「画面の文字組み立て」と、上演の進行。値はすべて架空
const att = (o = {}) => ({ role: '設計担当', stance: 'do', text: '利用者の役に立つので、やります', ...o });
const own = (o = {}) => ({ id: 'm1', time: '2026-12-12T10:00:00.000Z', kind: 'board', week: null, decision: 'reshape', why: '新しい機能について話した', minutes: '範囲を絞る', attendees: [att({ opinion: '役に立つと思います' }), att({ role: '実装担当', stance: 'reshape', text: '範囲を絞れば、できます', opinion: '範囲を絞ります' })], ...o });
const pub = (o = {}) => ({ id: 'm1', t: Date.parse('2026-12-12T10:00:00Z'), kind: 'board', week: null, decision: 'reshape', why: '新しい機能について話した', attendees: [att(), att({ role: '実装担当', stance: 'reshape', text: '範囲を絞れば、できます' })], ...o });

test('speechText: 自分用は意見、標準・撮影・スマホは固定文(意見の文を持たない)', () => {
  assert.equal(speechText({ text: '固定', opinion: '意見' }, true), '意見');
  assert.equal(speechText({ text: '固定', opinion: '' }, true), '固定');
  assert.equal(speechText({ text: '固定', opinion: '意見' }, false), '固定');
  assert.equal(speechText({ text: '固定' }, false), '固定');
});

test('isOwnRow: minutes・opinion があれば自分用、固定文だけの行は標準', () => {
  assert.equal(isOwnRow(own()), true);
  assert.equal(isOwnRow(pub()), false);
  assert.equal(isOwnRow(null), false);
});

test('turnsOf: 役員会議は出席者の順。標準の行には意見の文が入らない', () => {
  const t = turnsOf(own());
  assert.deepEqual(t.map((x) => x.text), ['役に立つと思います', '範囲を絞ります']);
  const p = turnsOf(pub());
  assert.deepEqual(p.map((x) => x.text), ['利用者の役に立つので、やります', '範囲を絞れば、できます']);
  assert.ok(!JSON.stringify(p).includes('役に立つと思います'));
});

test('turnsOf: 株主総会は、部長の成績発表 → 出席者 → 社長(株主)の結論', () => {
  const t = turnsOf(pub({ kind: 'agm', decision: 'approve', week: '2026-12-11' }));
  assert.deepEqual(t.map((x) => x.who), ['bucho', 'att', 'att', 'president']);
  assert.match(t[0].text, /成績を発表/);
  assert.equal(t[3].text, '承認します');
  assert.equal(turnsOf(pub({ kind: 'agm', decision: 'stop' })).at(-1).text, '見送ります');
});

test('frameAt: 集まる(5秒)→1人4秒ずつ→判子(6秒)→終わり。境目', () => {
  const turns = turnsOf(pub()); // 2人
  assert.equal(frameAt(turns, 0).phase, 'gather');
  assert.equal(frameAt(turns, GATHER_MS - 1).phase, 'gather');
  const a = frameAt(turns, GATHER_MS);
  assert.deepEqual([a.phase, a.i], ['speak', 0]);
  assert.equal(frameAt(turns, GATHER_MS + TURN_MS - 1).i, 0);
  assert.equal(frameAt(turns, GATHER_MS + TURN_MS).i, 1);
  assert.equal(frameAt(turns, GATHER_MS + 2 * TURN_MS).phase, 'verdict');
  assert.equal(frameAt(turns, GATHER_MS + 2 * TURN_MS + VERDICT_MS - 1).phase, 'verdict');
  assert.equal(frameAt(turns, totalMs(turns)).phase, 'done');
  assert.equal(frameAt([], GATHER_MS).phase, 'verdict'); // 出席者ゼロでも壊れない
  assert.equal(frameAt(turns, -5).phase, 'gather');
  assert.equal(frameAt(turns, NaN).phase, 'gather');
});

test('10人でも1分以内(サーバーが stage を載せる60秒に収まる)', () => {
  const many = pub({ attendees: Array.from({ length: 10 }, () => att()) });
  assert.ok(totalMs(turnsOf(many)) <= 60_000);
});

test('createStageTracker: 同じ会議は一度だけ。終わったら二度と流さない・stage が消えたら null', () => {
  const tr = createStageTracker();
  const row = pub();
  const stage = { id: 'm1' };
  assert.equal(tr.frame(null, row, 0), null);
  assert.equal(tr.frame(stage, row, 1000).phase, 'gather');
  assert.equal(tr.frame(stage, row, 1000 + GATHER_MS + 100).phase, 'speak');
  assert.equal(tr.frame(stage, row, 1000 + totalMs(turnsOf(row)) + 1), null); // 終わり
  assert.equal(tr.frame(stage, row, 1000 + totalMs(turnsOf(row)) + 2000), null); // 再上演しない
  assert.equal(tr.frame({ id: 'm2' }, pub({ id: 'm2' }), 99999).phase, 'gather'); // 別の会議は流す
  assert.equal(tr.frame(stage, null, 5), null); // 行が無い
});

test('assignSeats: 役職が合う席・部長は bucho・合わない人は空き席(待機を先に)・席が足りなければ null', () => {
  const members = [
    { seat: 'bucho', role: '部長', status: 'working' },
    { seat: 'a', role: '設計担当', nickname: 'ミユ', status: 'working' },
    { seat: 'b', role: '画面・動き担当', nickname: 'ソラ', status: 'idle' },
    { seat: 'c', role: '検査担当', nickname: 'ハル', status: 'idle' },
  ];
  assert.deepEqual(assignSeats(['設計担当', '部長', '顧客役', '監査役', '判断役'], members), ['a', 'bucho', 'b', 'c', null]);
  assert.deepEqual(assignSeats([], members), []);
  assert.deepEqual(assignSeats(['設計担当'], null), [null]);
});

test('seatPlan・roomSeats: 部長・社長は会議室の立ち位置に入れず、重複なし・最大4', () => {
  const members = Array.from({ length: 8 }, (_, i) => ({ seat: `s${i}`, role: `担当${i}`, status: 'idle' }));
  const turns = turnsOf(pub({ kind: 'agm', decision: 'approve', attendees: Array.from({ length: 6 }, () => att({ role: '誰か' })) }));
  const plan = seatPlan(turns, members);
  assert.equal(plan.byTurn[0], 'bucho');
  assert.equal(plan.byTurn.at(-1), 'president');
  assert.equal(plan.room.length, ROOM_SEATS);
  assert.ok(!plan.room.includes('bucho') && !plan.room.includes('president'));
  assert.equal(new Set(plan.room).size, plan.room.length);
  assert.deepEqual(roomSeats(['bucho', 'x', 'x', 'y', null, 'president']), ['x', 'y']);
});

test('minutesRows: 新しい順。自分用だけ意見・議事録つき、標準は固定文だけ', () => {
  const rows = minutesRows([own({ id: 'old', time: '2026-12-10T10:00:00.000Z' }), own({ id: 'new', time: '2026-12-12T10:00:00.000Z' })]);
  assert.deepEqual(rows.map((r) => r.id), ['new', 'old']);
  assert.equal(rows[0].own, true);
  assert.equal(rows[0].minutes, '範囲を絞る');
  assert.equal(rows[0].attendees[0].text, '役に立つと思います');
  assert.equal(rows[0].decisionLabel, '形を変えてやる');
  const p = minutesRows([pub()]);
  assert.equal(p[0].own, false);
  assert.equal(p[0].minutes, '');
  assert.equal(p[0].attendees[0].text, '利用者の役に立つので、やります');
  assert.deepEqual(minutesRows('x'), []);
  assert.deepEqual(minutesRows([{ id: 5 }, null]), []);
});

import fsMt from 'node:fs';
test('右の欄: 議事録はデータが無くても欄を出し、空状態の文を出す。株価の欄・部品は無い(2026-12-12 社長の指示で退役)', () => {
  const src = fsMt.readFileSync(new URL('../public/meeting.js', import.meta.url), 'utf8');
  const view = fsMt.readFileSync(new URL('../public/meeting-view.js', import.meta.url), 'utf8');
  assert.ok(!/mtSec\.hidden/.test(src), '欄を隠さない');
  assert.ok(src.includes('まだ会議はありません'));
  assert.ok(!/株価|stock|st-notice/i.test(src + view), '画面に株価の欄・部品を残さない');
});
