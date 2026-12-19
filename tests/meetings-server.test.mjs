import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import { pickStage, STAGE_WINDOW_MS } from '../lib/floor.mjs';
import { publicSnapshot, publicMeetings } from '../lib/public-view.mjs';
import { buildMeeting, appendMeeting, TAG_TEXT } from '../lib/meetings.mjs';

// 0.3.5 段2: 役員会議の snapshot・/meetings・上演の判定。値はすべて架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-mt-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let seq = 0;
const newRoot = () => { const r = path.join(dir, `root${seq++}`); fs.mkdirSync(r, { recursive: true }); return r; };
const U = 'leakuser';
const LEAK = `C:\\Users\\${U}\\secret-proj\\a.py sk-ant-LEAKTOKEN0123456789abcdefABCDEF <task-notification>LEAKXML</task-notification>`;
const FORBIDDEN = [/leakuser/i, /LEAK/, /secret-proj/, /C:\\\\Users/i, /task-notification/, /sk-ant/];
// 自分用の表示はフォルダ名(secret-proj)が出てよい。標準・スマホは何も出ない
const OWN_FORBIDDEN = [/leakuser/i, /C:\\Users/i, /task-notification/, /LEAKXML/, /sk-ant/, /LEAKTOKEN/];
const scan = (label, v, list = FORBIDDEN) => {
  const hits = list.filter((re) => re.test(JSON.stringify(v))).map(String);
  assert.deepEqual(hits, [], `${label}: 漏れ ${hits.join(' ')}`);
};
const att = (o = {}) => ({ role: '設計担当', tag: 'do-value', stance: 'do', opinion: '役に立つと思います', ...o });
const meeting = (o = {}, now = new Date()) => {
  const r = buildMeeting({ kind: 'board', why: 'feature', attendees: [att(), att({ role: '実装担当', tag: 'reshape-scope', stance: 'reshape', opinion: '範囲を絞ります' })], decision: 'reshape', minutes: '範囲を絞る', ...o }, { now });
  assert.equal(r.ok, true);
  return r.entry;
};
// 保存済みの行は検証を通らない書き方もありうる(手で書き換えた・古い版)。漏れを確かめるため、生の行を書く
const writeRaw = (root, name, lines) => { fs.mkdirSync(path.join(root, '.mimamori'), { recursive: true }); fs.writeFileSync(path.join(root, '.mimamori', name), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'); };
const rawMeeting = (o = {}) => ({ time: new Date().toISOString(), id: 'mraw1', kind: 'board', why: `自由記述 ${LEAK}`, attendees: [{ role: `${U}さん`, tag: 'stop-risk', stance: 'stop', opinion: `危ない ${LEAK}` }], decision: 'stop', minutes: `議事 ${LEAK}`, ...o });
const snapOf = async (s, headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
const get = (s, p, headers = {}) => raw(s.port, p, { headers });
async function withServer(root, fn) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0 });
  try { await fn(s); } finally { await s.close(); }
}

test('pickStage: 10分以内で未上演の最新だけ。上演済み・古い・未来は選ばない', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const iso = (ms) => new Date(now + ms).toISOString();
  const list = [{ id: 'new', time: iso(-60_000) }, { id: 'old', time: iso(-STAGE_WINDOW_MS - 1) }, { id: 'fut', time: iso(60_000) }];
  assert.equal(pickStage(list, new Set(), now).id, 'new');
  assert.equal(pickStage(list, new Set(['new']), now), null);
  assert.equal(pickStage([{ id: 'edge', time: iso(-STAGE_WINDOW_MS) }], new Set(), now).id, 'edge');
  assert.equal(pickStage([{ id: 'bad', time: 'x' }, null, { time: iso(0) }], new Set(), now), null);
  assert.equal(pickStage('x', new Set(), now), null);
});

test('snapshot: 自分用は意見・議事録つき、標準(撮影)は固定文だけ。ファイルが無ければ何も載せない', async () => {
  const root = newRoot();
  await withServer(root, async (s) => {
    const none = await snapOf(s, OWN);
    assert.equal('meetings' in none, false);
  });
  appendMeeting(root, meeting());
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.equal(own.meetings.list.length, 1);
    assert.equal(own.meetings.list[0].attendees[0].opinion, '役に立つと思います');
    assert.equal(own.meetings.list[0].minutes, '範囲を絞る');
    const std = await snapOf(s);
    const m = std.meetings.list[0];
    assert.equal(m.why, '新しい機能について話した');
    assert.deepEqual(m.attendees.map((a) => a.text), [TAG_TEXT['do-value'], TAG_TEXT['reshape-scope']]);
    assert.ok(!JSON.stringify(std.meetings).includes('役に立つと思います'));
    assert.ok(!JSON.stringify(std.meetings).includes('範囲を絞る'));
    assert.equal('minutes' in m, false);
    assert.equal('time' in m, false);
    assert.equal(typeof m.t, 'number');
  });
});

test('漏えい: 実名・パス・鍵・XML入りの行は、自分用は伏せ字、標準・スマホ・/meetings は固定文で出ない', async () => {
  const root = newRoot();
  writeRaw(root, 'meetings.jsonl', [rawMeeting(), rawMeeting({ id: `C:\\Users\\${U}\\x`, time: `2026-12-12 ${LEAK}`, week: LEAK, kind: 'agm', decision: 'approve' })]);
  await withServer(root, async (s) => {
    scan('own snapshot', await snapOf(s, OWN), OWN_FORBIDDEN);
    const std = await snapOf(s);
    scan('std snapshot', std);
    assert.equal(std.meetings.list[0].attendees[0].role, '担当', '許可リストにない役職名は「担当」');
    assert.equal(std.meetings.list.length, 1, '安全でない id の行は出さない');
    scan('/meetings own', (await get(s, '/meetings', OWN)).text, OWN_FORBIDDEN);
    scan('/meetings std', (await get(s, '/meetings')).text);
    const out = JSON.parse((await get(s, '/meetings')).text);
    assert.equal(out.own, false);
    assert.ok(out.list.every((m) => !('minutes' in m) && m.attendees.every((a) => !('opinion' in a))));
  });
});

test('/meetings: 自分用は意見つき、それ以外は固定文。ファイルが無ければ空', async () => {
  const root = newRoot();
  appendMeeting(root, meeting());
  await withServer(root, async (s) => {
    const own = JSON.parse((await get(s, '/meetings', OWN)).text);
    assert.equal(own.own, true);
    assert.equal(own.list[0].attendees[0].opinion, '役に立つと思います');
    const std = JSON.parse((await get(s, '/meetings')).text);
    assert.equal(std.own, false);
    assert.equal(std.list[0].attendees[0].text, TAG_TEXT['do-value']);
    assert.equal(std.list[0].why, '新しい機能について話した');
  });
  await withServer(newRoot(), async (s) => {
    assert.deepEqual(JSON.parse((await get(s, '/meetings', OWN)).text).list, []);
    assert.equal((await get(s, '/meetings?project=nothing-here', OWN)).status, 404);
  });
});

test('株価は退役: /stock は無く、stock.jsonl があっても snapshot・公開側の出力に株価・STOCK_NOTICE が出ない', async () => {
  const root = newRoot();
  writeRaw(root, 'stock.jsonl', [{ date: '2026-12-10', tests: { runs: 5, fails: 3 }, done: 0 }]);
  writeRaw(root, 'evaluations.jsonl', [{ time: new Date().toISOString(), kind: 'staff', target: '実装担当', scores: { 正確さ: 8 }, total: 8, good: 'よい', improve: '', by: '部長', task: '作業' }]);
  await withServer(root, async (s) => {
    assert.notEqual((await get(s, '/stock', OWN)).status, 200);
    assert.notEqual((await get(s, '/stock')).status, 200);
    for (const sn of [await snapOf(s, OWN), await snapOf(s)]) {
      assert.equal('stock' in sn, false);
      assert.ok(!/株価|架空の会社の遊び/.test(JSON.stringify(sn)));
    }
  });
  const pub = publicSnapshot({ meetings: { list: [], stage: null }, stock: { notice: LEAK, series: [{ date: '2026-12-10', price: 1000 }] } });
  assert.equal('stock' in pub, false);
  assert.ok(!JSON.stringify(pub).includes(LEAK));
});

test('上演: 新しい会議は1回だけ。同じサーバーの間は続き、再起動したら二度目は上演しない', async () => {
  const root = newRoot();
  appendMeeting(root, meeting());
  let id1;
  await withServer(root, async (s) => {
    const a = await snapOf(s, OWN);
    assert.ok(a.meetings.stage, '新しい会議は上演');
    id1 = a.meetings.stage.id;
    assert.equal(typeof a.meetings.stage.startedAt, 'number');
    assert.equal(a.meetings.stage.reviewDeferred, false);
    const b = await snapOf(s);
    assert.equal(b.meetings.stage.id, id1, '上演の間は、どの画面にも同じ印');
    assert.deepEqual(Object.keys(b.meetings.stage).sort(), ['decision', 'id', 'kind', 'reviewDeferred', 'startedAt', 't']);
  });
  assert.ok(fs.existsSync(path.join(root, '.mimamori', 'meetings-shown.json')));
  await withServer(root, async (s) => {
    assert.equal((await snapOf(s, OWN)).meetings.stage, null, '再起動しても二重上演しない');
    assert.equal((await snapOf(s)).meetings.stage, null);
  });
  appendMeeting(root, meeting({}, new Date(Date.now() - 1000)));
  await withServer(root, async (s) => {
    const c = await snapOf(s, OWN);
    assert.ok(c.meetings.stage && c.meetings.stage.id !== id1, '別の新しい会議はまた上演');
  });
});

test('上演: 10分より古い会議は上演しない。GET /meetings は上演の印を消費しない', async () => {
  const root = newRoot();
  appendMeeting(root, meeting({}, new Date(Date.now() - STAGE_WINDOW_MS - 60_000)));
  await withServer(root, async (s) => { assert.equal((await snapOf(s, OWN)).meetings.stage, null); });
  const root2 = newRoot();
  appendMeeting(root2, meeting());
  await withServer(root2, async (s) => {
    await get(s, '/meetings', OWN);
    assert.ok((await snapOf(s, OWN)).meetings.stage, '見ただけでは上演済みにならない');
  });
});

test('上演: 会議の上演中にレビュー中なら reviewDeferred(会議を優先)', async () => {
  const root = newRoot();
  appendMeeting(root, meeting());
  await withServer(root, async (s) => {
    await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), kind: 'review', agentId: null, agentType: null, text: '', title: '' }) });
    const sn = await snapOf(s, OWN);
    assert.ok(sn.meetings.stage);
    assert.equal(sn.meetings.stage.reviewDeferred, Boolean(sn.reviewing));
  });
});

test('public-view: 壊れた入力でも落ちず、許可リストの形だけ返す', () => {
  for (const v of [undefined, null, 5, 'x', {}, { list: 'x' }, { list: [null, 1, { attendees: 'x' }] }, { list: [{ id: 'a b', attendees: [] }] }]) {
    const r = publicMeetings(v);
    assert.deepEqual(r.list, []);
    assert.equal(r.stage, null);
  }
  const snap = publicSnapshot({ meetings: { list: [], stage: { id: 'm1', kind: 'agm', decision: 'approve', t: 1, startedAt: 2, reviewDeferred: true, extra: LEAK } } });
  assert.deepEqual(snap.meetings.stage, { id: 'm1', kind: 'agm', decision: 'approve', t: 1, startedAt: 2, reviewDeferred: true });
  scan('public stage', snap);
  assert.equal(publicSnapshot({ members: [] }).meetings, undefined, '入力に無い項目は足さない');
});

test('CR2-4: 会議・評価ファイルの更新確認は階ごとに TTL で抑える(30階超×10回の定期確認で stat が階数×2回に収まる)', async () => {
  const allowedRoot = path.join(dir, 'cr24-claude'); fs.mkdirSync(allowedRoot, { recursive: true });
  const ticks = [];
  let clock = 1_800_000_000_000;
  const timers = { setTimeout, clearTimeout, clearInterval, setInterval: (fn, ms) => { const h = setInterval(fn, ms); h.unref?.(); if (ms === 3000) ticks.push(fn); return h; } };
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, dataDir: path.join(dir, 'cr24-data'), projectsDir: path.join(dir, 'cr24-projects'), timers, now: () => clock });
  const origStat = fs.statSync; let count = 0;
  try {
    for (let i = 0; i < 30; i++) {
      const d = path.join(dir, 'cr24-work', `p${i}`); fs.mkdirSync(path.join(d, '.git'), { recursive: true });
      const r = await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), kind: 'tool', agentId: null, agentType: null, text: 'x', toolName: 'Read', toolArg: 'a.md', cwd: d }) });
      assert.ok(r.status < 300, `階${i}を作れる`);
    }
    assert.ok(ticks.length >= 1, '定期確認を捕まえた');
    fs.statSync = (p, ...a) => { if (/(meetings|evaluations)\.jsonl$/.test(String(p))) count++; return origStat(p, ...a); };
    for (let k = 0; k < 10; k++) { clock += 3000; for (const fn of ticks) fn(); }
    assert.ok(count <= 32 * 2, `TTL 内の10回で ${count} 回(階数×2 以下)`);
    const before = count;
    clock += 31_000; for (const fn of ticks) fn();
    assert.ok(count > before && count <= before + 32 * 2, 'TTL を過ぎれば、もう一度だけ調べる');
  } finally { fs.statSync = origStat; await s.close(); }
});
