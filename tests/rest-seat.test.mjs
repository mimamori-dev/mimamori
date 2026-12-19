import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.mjs';
import { createState, replaceRoster, snapshot as snapshotAny, applyEvent } from '../lib/state.mjs';
import { publicSnapshot } from '../lib/public-view.mjs';
import { rosterFromFolder } from '../lib/roster-from-folder.mjs';
import { cleanSchedule } from '../lib/schedule.mjs';
import { readReportFeed, numberMoves } from '../lib/report-feed.mjs';
import { restLabel, tagRestText, shelfMembers, shelfStatusText, reportModel } from '../public/rest-seat.js';

const snapshot = (s, o = {}) => snapshotAny(s, Date.now(), { local: true, ...o });
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-rest-'));
const agent = (root, file, fm) => {
  const dir = path.join(root, '.claude', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), `---\n${fm}\n---\n本文\n`);
};
const BASE = { company: 'b', members: [
  { type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル', color: '#f2c879' },
  { type: 'a1', nickname: 'x', name: 'A1', dept: '制作部', color: '#111' },
] };

test('PR-01 cleanSchedule: 短い日本語の次の出番だけ通す(パス・タグ・長すぎる文は通さない)', () => {
  assert.equal(cleanSchedule('金曜 21:00'), '金曜 21:00');
  assert.equal(cleanSchedule('金曜　２１：００'), '金曜 21:00');
  for (const bad of ['', '<b>金曜</b>', 'C:\\Users\\example_user', '/home/example_user', '金曜21:00'.repeat(5), null, 5]) assert.equal(cleanSchedule(bad), null, String(bad));
});

test('PR-02 名簿(.md の schedule)を持つ担当は、席が足りなくても先に席を取る。ほかの席に座れない担当は休み席へ', () => {
  const d = mk();
  try {
    for (let i = 0; i < 12; i++) agent(d, `m${String(i).padStart(2, '0')}.md`, `name: m${i}\ndescription: 担当${i}。説明`);
    agent(d, 'zz-pr.md', 'name: zz-pr\ndescription: 広報係。週1回\nschedule: 金曜 21:00');
    const r = rosterFromFolder(d, BASE, { keepNames: true });
    const pr = r.members.find((m) => m.type === 'zz-pr');
    assert.ok(pr, '定時の係は席に座る');
    assert.equal(pr.schedule, '金曜 21:00');
    assert.equal(pr.name, '広報係');
    assert.ok(r.restMembers.length > 0, '座りきれない担当は休み席へ');
    assert.ok(r.restMembers.every((m) => m.rest === true && m.dept === 'rest'));
    assert.equal(new Set([...r.members, ...r.restMembers].map((m) => m.type)).size, r.members.length + r.restMembers.length, '席と休み席で重ならない');
    assert.ok(!r.members.some((m) => m.rest));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('PR-03 不正な schedule・パスは名簿に入らない。report_dir は絶対パスだけ', () => {
  const d = mk();
  try {
    agent(d, 'x.md', 'name: x\ndescription: 係。説明\nschedule: <script>\nreport_dir: relative/dir');
    const r = rosterFromFolder(d, BASE, { keepNames: true });
    const m = r.members.find((x) => x.type === 'x');
    assert.ok(m && !('schedule' in m) && !('reportDir' in m));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('PR-04 席の snapshot: schedule・休み席の目印が載り、動いたら作業中になる。休み席は「空き席の貸し出し」に使われない', () => {
  const st = createState({ company: 'c', members: BASE.members, restMembers: [{ type: 'night', nickname: 'ナイト', name: '夜の係', dept: 'rest', color: '#222', rest: true, schedule: '金曜 21:00' }] });
  let snap = snapshot(st);
  const night = snap.members.find((m) => m.seat === 'night');
  assert.equal(night.status, 'idle');
  assert.equal(night.rest, true);
  assert.equal(night.schedule, '金曜 21:00');
  applyEvent(st, { ts: Date.now(), kind: 'subagent_start', agentId: 'a-1', agentType: 'night' });
  snap = snapshot(st);
  assert.equal(snap.members.find((m) => m.seat === 'night').status, 'working');
  assert.ok(!snap.members.find((m) => m.seat === 'a1').status.includes('working'));
});

test('PR-05 標準・撮影・スマホの表示(public-view): 席・休み席の目印・次の出番だけ。不正な文言は落とす', () => {
  const st = createState({ company: 'c', members: [...BASE.members, { type: 'pr', nickname: 'P', name: '広報係', dept: '制作部', color: '#333', schedule: '金曜 21:00' }] });
  const snap = { ...snapshot(st), reportFeed: { pr: { title: '秘密の題', at: 1, numbers: [{ label: 'スター', value: 9, diff: 1 }] } } };
  const out = publicSnapshot(snap);
  assert.equal(out.members.find((m) => m.schedule).schedule, '金曜 21:00');
  assert.ok(!('reportFeed' in out));
  assert.ok(!JSON.stringify(out).includes('秘密の題'));
  const bad = publicSnapshot({ ...snap, members: snap.members.map((m) => (m.seat === 'pr' ? { ...m, schedule: 'C:\\Users\\example_user' } : m)) });
  assert.ok(bad.members.every((m) => !('schedule' in m)));
});

test('PR-06 report-feed: 最新の週報の題・日時と、数字の動き(スター・いいね・npm)だけ。本文は読まない', () => {
  const d = mk();
  try {
    const rep = path.join(d, 'reports'); fs.mkdirSync(rep);
    fs.writeFileSync(path.join(rep, '20291225-2100_サンプル_週報.md'), '# 古い週報\n本文A\n');
    fs.writeFileSync(path.join(rep, '20300102-0503_別の報告.md'), '# 別の報告\n');
    fs.writeFileSync(path.join(rep, '20300101-2100_サンプル_週報.md'), '# サンプル週報 2030-01-01 21:00\n\n## 本文の見出し\nこれは本文なので出さない\n');
    const csv = path.join(d, 'n.csv');
    fs.writeFileSync(csv, '\uFEFF日時,項目,値\n2029-12-25 10:00:00,github_stars,1\n2029-12-25 10:00:00,npm_downloads_last_week,100\n2029-12-25 10:00:00,secret_internal,5\n2030-01-01 21:00:05,github_stars,1\n2030-01-01 21:00:05,npm_downloads_last_week,130\n2030-01-01 21:00:05,zenn_liked_記事1,1\n2030-01-01 21:00:05,secret_internal,6\n');
    const f = readReportFeed([{ seat: 'pr', type: 'pr', reportDir: rep, numbersCsv: csv, reportMatch: '_サンプル_週報' }, { seat: 'none', type: 'none' }]);
    assert.deepEqual(Object.keys(f), ['pr']);
    assert.equal(f.pr.title, 'サンプル週報 2030-01-01 21:00');
    assert.ok(f.pr.at > 0);
    assert.deepEqual(f.pr.numbers.map((n) => [n.label, n.value, n.diff]), [['スター', 1, 0], ['npmダウンロード', 130, 30], ['いいね(記事1)', 1, null]]);
    assert.ok(!JSON.stringify(f).includes('本文'));
    assert.deepEqual(readReportFeed([{ seat: 's', reportDir: path.join(d, 'nothing') }]), {});
    assert.deepEqual(numberMoves(''), []);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('PR-07 画面の部品: お休み中・次の出番・休み席の一覧・週報(自分用だけ)', () => {
  assert.equal(restLabel({}), 'お休み中');
  assert.equal(restLabel({ schedule: '金曜 21:00' }), 'お休み中・次の出番:金曜 21:00');
  assert.equal(tagRestText({ seat: 'bucho' }, 'idle'), '');
  assert.equal(tagRestText({ seat: 'x', schedule: '金曜 21:00' }, 'working'), '');
  assert.equal(tagRestText({ seat: 'x', schedule: '金曜 21:00' }, 'idle'), 'お休み中・次の出番:金曜 21:00');
  const ms = [{ seat: 'bucho' }, { seat: 'a' }, { seat: 'r1', rest: true, status: 'idle' }, { seat: 'r2', rest: true, status: 'working' }];
  assert.deepEqual(shelfMembers(ms, () => true).map((m) => m.seat), ['r1', 'r2']);
  assert.equal(shelfStatusText(ms[3]), '作業中');
  assert.equal(shelfStatusText(ms[2]), 'お休み中');
  const feed = { pr: { title: '題', at: 0, numbers: [{ label: 'スター', value: 1, diff: 0 }, { label: 'いいね', value: 3, diff: 2 }] } };
  assert.equal(reportModel(feed, 'pr', false), null);
  assert.equal(reportModel(feed, 'other', true), null);
  assert.deepEqual(reportModel(feed, 'pr', true).numbers.map((n) => n.text), ['1(±0)', '3(▲+2)']);
});

test('PR-08 サーバー: 自分用の画面だけ週報の題・数字が届く。標準の表示・スマホ向けには出ない。休み席が全員 snapshot に出る', async () => {
  const d = mk(); const data = mk();
  const root = path.join(d, 'example_project');
  for (let i = 0; i < 40; i++) agent(root, `w${String(i).padStart(2, '0')}.md`, `name: w${i}\ndescription: 担当${i}。説明`);
  const rep = path.join(d, 'reports'); fs.mkdirSync(rep);
  fs.writeFileSync(path.join(rep, '20300101-2100_x_週報.md'), '# 週報の題だけ\n本文は出さない\n');
  agent(root, 'pr.md', `name: pr\ndescription: 広報係。週1回\nschedule: 金曜 21:00\nreport_dir: ${rep}`);
  const s = await startTestServer({ port: 0, rootsFile: path.join(data, 'roots.json'), snsFile: path.join(data, 'sns.json'), estimatesFile: path.join(data, 'e.jsonl') });
  const read = async (headers) => {
    const ac = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${s.port}/events`, { signal: ac.signal, headers });
      const rd = res.body.getReader(); let b = '';
      for (;;) {
        const i = b.indexOf('\n\n');
        if (i >= 0) { const blk = b.slice(0, i); b = b.slice(i + 2); if (/^event: snapshot/m.test(blk)) return JSON.parse(/^data: (.*)$/m.exec(blk)[1]); continue; }
        const { value, done } = await rd.read(); if (done) throw new Error('closed'); b += new TextDecoder().decode(value);
      }
    } finally { ac.abort(); }
  };
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}/project-root`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root }) });
    assert.equal(r.status, 200);
    const own = await read({ Cookie: 'mimamori_view=own' });
    const pr = own.members.find((m) => m.schedule);
    assert.ok(pr, '定時の係は席に出る ' + own.members.map((m) => m.seat).join());
    assert.equal(pr.schedule, '金曜 21:00');
    assert.equal(Object.values(own.reportFeed)[0].title, '週報の題だけ');
    assert.ok(own.members.filter((m) => m.rest).length > 0, '座りきれない担当は休み席で出る');
    const std = await read({});
    assert.ok(!('reportFeed' in std));
    assert.ok(!JSON.stringify(std).includes('週報の題だけ'));
    assert.equal(std.members.find((m) => m.schedule)?.schedule, '金曜 21:00');
  } finally { await s.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); }
});
