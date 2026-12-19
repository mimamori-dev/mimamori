import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createState, applyEvent } from '../lib/state.mjs';
import { readStaff } from '../lib/staff-roster.mjs';
import { staffView } from '../lib/staff-view.mjs';
import { staffBoardModel } from '../public/staff-board.js';

const roster = JSON.parse(readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
let t = 1000;
const ev = (kind, o = {}) => ({ ts: ++t, kind, agentId: null, agentType: null, text: '', transcriptPath: null, agentTranscriptPath: null, ...o });
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-staff-'));
const put = (root, body) => { fs.mkdirSync(path.join(root, '.mimamori'), { recursive: true }); fs.writeFileSync(path.join(root, '.mimamori', 'staff.json'), body); };
const STAFF = [
  { name: '担当C', role: '段取り', note: 'サンプルの説明' },
  { name: '担当A', role: '専門家（サンプル）', note: 'サンプルの説明' },
  { name: '担当Aの目', role: 'レビュー', note: 'サンプルの説明' },
  { name: '担当B', role: '顧客役', note: 'サンプルの説明' },
];

test('名簿あり: 全員が席に座り(働いていない人は灰色)、島に分かれる。担当を呼ぶと先頭が一致する社員だけ光る', () => {
  const s = createState(roster);
  const view0 = staffView(STAFF, s.staffRuns, 5000);
  const m0 = staffBoardModel(view0);
  assert.equal(m0.count, 4);
  assert.deepEqual(m0.islands.map((i) => i.title), ['段取り', '専門家', 'レビュー', '顧客役']);
  assert.ok(m0.islands.flatMap((i) => i.members).every((m) => m.state === 'idle'));
  // 「担当Aの目」は「担当A」でも始まるが、長いほうの名前に付く
  applyEvent(s, ev('delegate', { text: 'x', title: '担当Aの目: 画面を見る', targetType: 'general-purpose' }));
  applyEvent(s, ev('delegate', { text: 'x', title: '見知らぬ担当の作業', targetType: 'general-purpose' }));
  const m1 = staffBoardModel(staffView(STAFF, s.staffRuns, 5000));
  const by = (n) => m1.islands.flatMap((i) => i.members).find((m) => m.name === n);
  assert.equal(by('担当Aの目').state, 'working');
  assert.equal(by('担当A').state, 'idle');
  assert.equal(m1.temp.length, 1); // 一致しない担当は「臨時」の席
  assert.equal(m1.temp[0].working, 1);
  // 終わったら灰色に戻り、最後に働いた時刻が残る
  applyEvent(s, ev('subagent_start', { agentId: 'a1', agentType: 'general-purpose' }));
  applyEvent(s, ev('subagent_done', { agentId: 'a1', agentType: 'general-purpose', reply: 'ok' }));
  const m2 = staffBoardModel(staffView(STAFF, s.staffRuns, 5000));
  assert.equal(m2.islands.flatMap((i) => i.members).filter((m) => m.state === 'working').length, 0);
  assert.ok(m2.islands.flatMap((i) => i.members).find((m) => m.name === '担当Aの目').lastAt > 0);
});

test('名簿なし: staff は null のまま(従来どおり。何も出さない)', () => {
  assert.equal(staffView(null, [], 1), null);
  assert.equal(staffView([], [], 1), null);
  assert.equal(staffBoardModel(null), null);
  const root = mk();
  assert.equal(readStaff(root), null);
  assert.equal(readStaff(null), null);
});

test('名簿の読み込みに失敗しても止まらない(壊れた JSON・形違い・長すぎる項目)', () => {
  const root = mk();
  put(root, '{ これは壊れている');
  assert.equal(readStaff(root), null);
  put(root, '{"a":1}');
  assert.equal(readStaff(root), null);
  put(root, JSON.stringify([{ name: 'A', role: 'r', note: 'x'.repeat(500) }, { role: 'noname' }, 5, { name: 'B' }]));
  const list = readStaff(root);
  assert.equal(list.length, 2);
  assert.ok(list[0].note.length <= 120);
  assert.equal(list[1].role, '');
});

test('名簿の席は自分用の snapshot にだけ載り、標準・撮影の表示(public-view)には出ない', async () => {
  const { publicSnapshot } = await import('../lib/public-view.mjs');
  const { createViewPolicy } = await import('../lib/public-view.mjs');
  const snap = { members: [], staff: { members: [{ name: '担当A', role: 'x', note: 'ひみつ', working: 0, lastAt: null }], temp: [] } };
  const out = publicSnapshot(snap, createViewPolicy({ rosters: [roster], salt: 's' }));
  assert.equal(JSON.stringify(out).includes('ひみつ'), false);
  assert.equal('staff' in out, false);
});
