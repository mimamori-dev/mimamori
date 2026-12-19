import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildMeeting, readMeetings, appendMeeting, toPublicView, toOwnView, weekOf, TAGS, TAG_TEXT, ROLE_FALLBACK } from '../lib/meetings.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meet-'));
const att = (over = {}) => ({ role: '設計担当', tag: 'do-value', stance: 'do', opinion: '役に立つと思います', ...over });
const input = (over = {}) => ({ kind: 'board', why: 'feature', attendees: [att(), att({ role: '実装担当', tag: 'reshape-scope', stance: 'reshape' })], decision: 'reshape', minutes: '範囲を絞る', ...over });
const now = new Date('2026-12-11T10:00:00Z');

test('固定文は12個', () => {
  assert.equal(TAGS.length, 12);
  assert.equal(new Set(Object.values(TAG_TEXT)).size, 12);
});

test('正しい入力は通る', () => {
  const r = buildMeeting(input(), { now });
  assert.equal(r.ok, true);
  assert.equal(r.entry.kind, 'board');
  assert.equal(r.entry.week, undefined);
});

test('総会は week を道具が計算する', () => {
  const r = buildMeeting(input({ kind: 'agm', decision: 'approve' }), { now: new Date(2026, 11, 12, 10, 0) }); // 土曜
  assert.equal(r.entry.week, '2026-12-11');
  assert.equal(buildMeeting(input({ decision: 'approve' }), { now }).ok, false); // 役員会議に承認は無い
});

test('週の境目: 金曜18時', () => {
  assert.equal(weekOf(new Date(2026, 11, 11, 17, 59)), '2026-12-04');
  assert.equal(weekOf(new Date(2026, 11, 11, 18, 0)), '2026-12-11');
  assert.equal(weekOf(new Date(2026, 11, 14, 9, 0)), '2026-12-11');
});

test('拒否: 形が違う入力', () => {
  for (const bad of [null, [], 'x', input({ kind: 'x' }), input({ decision: 'x' }), input({ attendees: [] }),
    input({ attendees: [att({ tag: 'nope' })] }), input({ attendees: [att({ tag: 'stop-cost' })] }), // stance と tag の不一致
    input({ attendees: [att({ opinion: 'あ'.repeat(201) })] }), input({ attendees: [att({ role: '' })] }), input({ minutes: 'あ'.repeat(601) })]) {
    assert.equal(buildMeeting(bad, { now }).ok, false);
  }
});

test('拒否: パス・URL・鍵・タグ入りの文(漏えい)', () => {
  const bads = ['C:\\Users\\x\\a.txt を見た', 'C:/work/a', '/home/user/proj/a.js', '~/proj/x', '../secret', '\\\\server\\share', 'https://example.com/a', 'www.example.com',
    'a@b.com', 'ghp_abcdefghijklmnop1234', '<task-notification>x</task-notification>', 'src\\lib\\a.js'];
  for (const b of bads) {
    assert.equal(buildMeeting(input({ attendees: [att({ opinion: b })] }), { now }).ok, false, `opinion: ${b}`);
    assert.equal(buildMeeting(input({ minutes: b }), { now }).ok, false, `minutes: ${b}`);
    assert.equal(buildMeeting(input({ why: b }), { now }).ok, false, `why: ${b}`);
  }
  assert.equal(buildMeeting(input({ attendees: [att({ opinion: '和/洋の2案で、100%/50%です' })] }), { now }).ok, true); // 普通のスラッシュは通す
});

test('エラー文に入力の中身を入れない', () => {
  const r = buildMeeting(input({ minutes: 'C:\\Users\\secret\\x' }), { now });
  assert.equal(r.ok, false);
  assert.ok(!r.error.includes('secret'));
});

test('読み書き: BOM・壊れた行・新しい順・無いファイル', () => {
  assert.deepEqual(readMeetings('Z:\\no\\such'), []);
  const d = tmp();
  const a = buildMeeting(input(), { now: new Date('2026-12-10T00:00:00Z'), id: 'a' }).entry;
  const b = buildMeeting(input(), { now: new Date('2026-12-11T00:00:00Z'), id: 'b' }).entry;
  fs.mkdirSync(path.join(d, '.mimamori'));
  fs.writeFileSync(path.join(d, '.mimamori', 'meetings.jsonl'), `\uFEFF${JSON.stringify(a)}\n{bad\n[]\n${JSON.stringify({ ...b, kind: 'zzz' })}\n`);
  appendMeeting(d, b);
  assert.deepEqual(readMeetings(d).map((m) => m.id), ['b', 'a']);
});

test('公開用: 意見・議事録・自由記述の why を出さない', () => {
  const e = buildMeeting(input({ why: '内緒の理由', minutes: 'ひみつの議事', attendees: [att({ role: '山田さん', opinion: '内緒の意見' })] }), { now }).entry;
  const pub = toPublicView([{ ...e, t: 0 }]);
  const text = JSON.stringify(pub);
  for (const w of ['内緒', 'ひみつ', '山田', 'opinion', 'minutes']) assert.ok(!text.includes(w), w);
  assert.equal(pub[0].attendees[0].role, ROLE_FALLBACK);
  assert.equal(pub[0].attendees[0].text, TAG_TEXT['do-value']);
  assert.equal(pub[0].why, '役員会議を開いた');
  const k = buildMeeting(input({ why: 'bug' }), { now }).entry;
  assert.equal(toPublicView([k])[0].why, '不具合の直しについて話した');
  assert.deepEqual(Object.keys(pub[0].attendees[0]).sort(), ['role', 'stance', 'text']);
});

test('自分用: 伏せ字の関数を通す。関数が無ければ例外', () => {
  const e = buildMeeting(input(), { now }).entry;
  const v = toOwnView([e], { redact: (s) => s.replace('役に立つ', '(伏せ字)') });
  assert.ok(v[0].attendees[0].opinion.includes('(伏せ字)'));
  assert.throws(() => toOwnView([e], {}));
});

test('道具: 日本語は標準入力の JSON。パス入りは断って書かない', () => {
  const d = tmp();
  const tool = path.join(import.meta.dirname, '..', 'tools', 'post-meeting.mjs');
  const run = (obj) => spawnSync(process.execPath, [tool, '--root', d], { input: JSON.stringify(obj), encoding: 'utf8' });
  const ok = run(input());
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^\[会議 id=/);
  const ng = run(input({ minutes: 'C:\\Users\\x\\y' }));
  assert.equal(ng.status, 1);
  assert.equal(readMeetings(d).length, 1);
  assert.equal(spawnSync(process.execPath, [tool, '--root', d], { input: 'not json', encoding: 'utf8' }).status, 2);
});
