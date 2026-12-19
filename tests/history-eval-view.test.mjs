import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import { publicSnapshot, createViewPolicy, EXCHANGE_TEXT, EVAL_LABELS } from '../lib/public-view.mjs';
import { readEvaluations, latestByTarget, bossReport } from '../lib/evaluations.mjs';
import { DEFAULT_PROJECT } from '../lib/projects.mjs';

// 0.3.5 段2-B: やりとり履歴と評価の表示の安全。値はすべて架空
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-hev-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const TOKEN = 'test-token-0123456789abcdef';
const U = 'leakuser';
const LEAKS = [
  `C:\\Users\\${U}\\secret-proj\\main.py`, `/home/${U}/plan.md`, `/Users/${U}/x.txt`,
  '<task-notification>LEAKXML</task-notification>', 'sk-ant-LEAKTOKEN0123456789abcdefABCDEF', 'ghp_LEAKTOKEN0123456789abcdefABCDEF',
];
const LEAK_TEXT = `報告 ${LEAKS.join(' ')}`;
const FORBIDDEN = [/leakuser/i, /LEAK/, /secret-proj/, /C:\\\\Users/i, /\/home\//, /\/Users\//, /task-notification/, /sk-ant/, /ghp_/];
const scan = (label, v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  const hits = FORBIDDEN.filter((re) => re.test(s)).map(String);
  assert.deepEqual(hits, [], `${label}: 伏せ忘れ ${hits.join(' ')}`);
};
// 自分用の表示: フォルダ名・普通の語は出てよい。ユーザー名入りのパス・XML・トークンは出ない
const OWN_FORBIDDEN = [/C:\\\\Users/i, /\/home\//, /\/Users\//, /task-notification/, /LEAKXML/, /sk-ant/, /ghp_/, /LEAKTOKEN/];
const scanOwn = (label, v) => {
  const s = JSON.stringify(v);
  const hits = OWN_FORBIDDEN.filter((re) => re.test(s)).map(String);
  assert.deepEqual(hits, [], `${label}: 伏せ忘れ ${hits.join(' ')}`);
};
// 標準の表示の評価に出てよい文字列: 決まった項目名か「項目N」だけ(あとは数値・真偽・席の識別子)
const evalStringsOk = (e) => {
  const bad = [];
  const walk = (v, k) => {
    if (typeof v === 'string') { if (!(k === 'seat' ? /^[A-Za-z0-9_-]{1,64}$/.test(v) : k === 'label' && (EVAL_LABELS.has(v) || /^項目\d{1,3}$/.test(v)))) bad.push(`${k}=${v}`); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, k)); return; }
    if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) walk(x, kk);
  };
  walk(e, '');
  return bad;
};

const evLine = (o) => JSON.stringify({ time: '2026-12-10T10:00:00Z', kind: 'staff', target: 'implementer', scores: { 正確さ: 8, [`${U}の項目`]: 7 }, total: 7.5, good: `良い ${LEAK_TEXT}`, improve: `直す ${LEAK_TEXT}`, by: `${U}-boss`, task: `作業 ${LEAK_TEXT}`, ...o });
const bossLine = (time, v) => evLine({ time, kind: 'boss', target: 'boss', scores: { 目的への貢献: v, 判断の質: v, 報告の正確さ: 5, 利用枠の使い方: v }, total: v });
const writeEvals = (root, lines) => { fs.mkdirSync(path.join(root, '.mimamori'), { recursive: true }); fs.writeFileSync(path.join(root, '.mimamori', 'evaluations.jsonl'), lines.join('\n') + '\n'); };
let seq = 0;
const newRoot = () => { const r = path.join(dir, `root${seq++}`); fs.mkdirSync(r, { recursive: true }); return r; };
const post = (s, p, body) => raw(s.port, p, { method: 'POST', headers: J, body: JSON.stringify(body) });
const ev = (kind, o = {}) => ({ ts: Date.now(), kind, agentId: null, agentType: null, text: '', ...o });

// ---- 許可リスト(単体) ----
test('許可リスト: 履歴の要約文は標準の表示に出ず、向きで決まる固定文だけになる', () => {
  const snap = { members: [{ seat: 'implementer', nickname: '担当', status: 'idle', history: [{ t: 1, dir: 'to', text: LEAK_TEXT, source: 'message' }, { t: 2, dir: 'back', text: LEAK_TEXT, source: 'transcript' }, { t: 3, dir: 'evil', text: 'x' }] }] };
  const out = publicSnapshot(snap, createViewPolicy());
  assert.deepEqual(out.members[0].history, [{ t: 1, dir: 'to', text: EXCHANGE_TEXT.to }, { t: 2, dir: 'back', text: EXCHANGE_TEXT.back }, { t: 3, dir: 'to', text: EXCHANGE_TEXT.to }]);
  scan('publicSnapshot.history', out);
  // 入力に履歴が無ければ項目を足さない(遠隔の snapshot は元から履歴を持たない)
  assert.ok(!('history' in publicSnapshot({ members: [{ seat: 'implementer', status: 'idle' }] }).members[0]));
});

test('許可リスト: 評価は点数・差・印・時刻(数値)だけ。文・担当名・自由な項目名は出ない', () => {
  const root = newRoot();
  writeEvals(root, [evLine({ time: '2026-12-09T00:00:00Z', total: 6.5 }), evLine({}), evLine({ target: `${U}-impl`, total: 4 }), bossLine('2026-12-09T00:00:00Z', 6), bossLine('2026-12-10T00:00:00Z', 8)]);
  const es = readEvaluations(root);
  const staff = latestByTarget(es).filter((s) => s.kind === 'staff').map((s) => ({ ...s, seat: s.target === 'implementer' ? 'implementer' : null }));
  const out = publicSnapshot({ evaluations: { staff, bossReport: bossReport(es) } }, createViewPolicy({ rosters: [{ members: [{ type: 'implementer' }] }] })).evaluations;
  scan('publicSnapshot.evaluations', out);
  assert.deepEqual(evalStringsOk(out), []);
  const impl = out.staff.find((s) => s.seat === 'implementer');
  assert.equal(impl.total, 7.5);
  assert.equal(impl.diffTotal, 1);
  assert.equal(typeof impl.t, 'number');
  assert.deepEqual(impl.items.map((i) => i.label), ['正確さ', '項目2']);
  assert.equal(out.staff.find((s) => s.seat === null).low, true);
  assert.equal(out.boss.total, 8);
  assert.equal(out.boss.totalDiff, 2);
  assert.deepEqual(out.boss.items.map((i) => [i.label, i.low]), [['目的への貢献', false], ['判断の質', false], ['報告の正確さ', true], ['利用枠の使い方', false]]);
  assert.deepEqual(out.boss.history.map((h) => h.total), [6, 8]);
  for (const k of ['good', 'improve', 'task', 'by', 'target']) assert.ok(!JSON.stringify(out).includes(`"${k}"`), k);
});

// ---- サーバー経由 ----
async function withServer(root, fn, opts = {}) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0, remoteAllowed: true, ...opts });
  try { await fn(s); } finally { await s.close(); }
}
const snapOf = async (s, headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };

test('サーバー: 評価ファイルが無ければ、どの表示の snapshot にも evaluations は無い', async () => {
  await withServer(newRoot(), async (s) => {
    assert.ok(!('evaluations' in await snapOf(s, OWN)));
    assert.ok(!('evaluations' in await snapOf(s)));
  });
});

test('サーバー: 壊れた行は飛ばし、自分用は全文(伏せ字済み)・撮影は点数だけ。席と結ぶ', async () => {
  const root = newRoot();
  writeEvals(root, ['{not json', 'null', evLine({ scores: { a: 'x' } }), evLine({}), bossLine('2026-12-10T00:00:00Z', 7)]);
  await withServer(root, async (s) => {
    const own = (await snapOf(s, OWN)).evaluations;
    assert.equal(own.staff.length, 1);
    assert.equal(own.staff[0].seat, 'implementer');
    assert.match(own.staff[0].latest.good, /^良い 報告/);
    assert.equal(own.bossReport.total, 7);
    scanOwn('自分用の評価', own);
    const shoot = (await snapOf(s)).evaluations;
    assert.deepEqual(evalStringsOk(shoot), []);
    assert.equal(shoot.staff[0].seat, 'implementer');
    assert.equal(shoot.staff[0].total, 7.5);
    assert.equal(shoot.boss.total, 7);
    assert.ok(!/良い|直す|作業/.test(JSON.stringify(shoot)));
    // シェア画像の元データには評価を入れない
    assert.ok(!/evaluations/.test((await raw(s.port, '/share-snapshot', { headers: OWN })).text));
  });
});

test('サーバー: 評価は間隔ごとにだけ読み直し、更新時刻・大きさが変わったら読み直す', async () => {
  const root = newRoot();
  writeEvals(root, [evLine({ total: 5 })]);
  await withServer(root, async (s) => {
    assert.equal((await snapOf(s, OWN)).evaluations.staff[0].latest.total, 5);
    writeEvals(root, [evLine({ total: 5 }), evLine({ time: '2026-12-11T00:00:00Z', total: 9 })]);
    assert.equal((await snapOf(s, OWN)).evaluations.staff[0].latest.total, 5, '間隔の内はキャッシュ');
  }, { evalCheckMs: 60_000 });
  await withServer(root, async (s) => {
    assert.equal((await snapOf(s, OWN)).evaluations.staff[0].latest.total, 9);
    writeEvals(root, [evLine({ time: '2026-12-12T00:00:00Z', total: 3 })]);
    assert.equal((await snapOf(s, OWN)).evaluations.staff[0].latest.total, 3, '変わったら読み直す');
    fs.rmSync(path.join(root, '.mimamori'), { recursive: true });
    assert.ok(!('evaluations' in await snapOf(s, OWN)), '消えたら出さない');
  });
});

test('サーバー: 履歴・評価に秘密を入れても、撮影・スマホの JSON 全体に出ず、自分用は伏せ字済みで出る', async () => {
  const root = newRoot();
  writeEvals(root, [evLine({}), bossLine('2026-12-10T00:00:00Z', 8)]);
  await withServer(root, async (s) => {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    // 1往復目は秘密なし(自分用に要約文が出ることを見る)、2往復目は秘密入り
    const PLAIN_TO = 'まとめ作業をお願いします';
    const PLAIN_FROM = '表を3つ作りました';
    await post(s, '/event', ev('delegate', { title: PLAIN_TO, body: PLAIN_TO, targetType: 'implementer' }));
    await post(s, '/event', ev('subagent_start', { agentId: 'a0', agentType: 'implementer' }));
    await post(s, '/event', ev('subagent_done', { agentId: 'a0', agentType: 'implementer', reply: PLAIN_FROM, replySource: 'message' }));
    await post(s, '/event', ev('delegate', { title: LEAK_TEXT, body: LEAK_TEXT, targetType: 'implementer' }));
    await post(s, '/event', ev('subagent_start', { agentId: 'a1', agentType: 'implementer' }));
    await post(s, '/event', ev('subagent_done', { agentId: 'a1', agentType: 'implementer', reply: LEAK_TEXT, replySource: 'message' }));
    const own = await snapOf(s, OWN);
    const hist = own.members.find((m) => m.seat === 'implementer').history;
    assert.deepEqual(hist.map((h) => h.dir), ['to', 'back', 'to', 'back']);
    assert.deepEqual(hist.slice(0, 2).map((h) => h.text), [PLAIN_TO, PLAIN_FROM], '自分用は要約文が出る');
    scanOwn('自分用 snapshot の履歴・評価', { history: hist, evaluations: own.evaluations });
    const shoot = await snapOf(s);
    assert.deepEqual(shoot.members.find((m) => m.seat === 'implementer').history.map((h) => h.text), [EXCHANGE_TEXT.to, EXCHANGE_TEXT.back, EXCHANGE_TEXT.to, EXCHANGE_TEXT.back]);
    assert.ok(!/まとめ作業|表を3つ|報告 /.test(JSON.stringify(shoot)));
    scan('撮影 snapshot', shoot);
    const phone = await openSse({ port: s.remotePort() }, { headers: { Cookie: `office_key=${TOKEN}` } });
    try {
      const p = await phone.snapshot();
      scan('スマホ snapshot', p);
      assert.ok(!/まとめ作業|表を3つ|報告 |良い|直す/.test(JSON.stringify(p)));
      assert.ok(p.members.every((m) => !m.history || m.history.every((h) => Object.values(EXCHANGE_TEXT).includes(h.text))));
      assert.deepEqual(evalStringsOk(p.evaluations), []);
    } finally { phone.close(); }
  });
});

// ---- 待ち受けの重複排除 ----
// 架空のサーバー: 渡す id の順を決めておき、届いた要求の URL を記録する
async function fakeServer(ids) {
  const urls = [];
  const srv = http.createServer((req, res) => {
    urls.push(req.url);
    const id = ids.shift();
    if (!id) { res.writeHead(204); res.end(); return; }
    res.writeHead(200, J); res.end(JSON.stringify({ id, text: `指示 ${id}` }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, urls, close: () => new Promise((r) => srv.close(r)) };
}
const runWait = (port, seenFile, floor = null) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(here, '..', 'tools', 'wait-instruction.mjs')], { env: { ...process.env, OFFICE_PORT: String(port), OFFICE_WAIT_SEC: '0.1', OFFICE_RETRY_MS: '50', OFFICE_WAIT_SEEN_FILE: seenFile, ...(floor ? { OFFICE_FLOOR: floor } : {}) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  p.stdout.on('data', (c) => { out += c; });
  const timer = setTimeout(() => p.kill(), 15_000);
  p.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
});

test('待ち受け: 同じ id の再配達は出さず、次の要求で ack を付ける', { timeout: 40_000 }, async () => {
  const seenFile = path.join(dir, 'seen.json');
  const f = await fakeServer(['id-1', 'id-1', 'id-1', 'id-2']);
  try {
    const r1 = await runWait(f.port, seenFile);
    assert.equal(r1.code, 0);
    assert.equal(r1.out, '[Mimamori経由の社長の指示 id=id-1]\n指示 id-1\n');
    assert.ok(!/ack=[^&]/.test(f.urls[0]), '最初の要求の ack は空(ack= だけ付けて、確認が来るまで消さない動きにする)');
    const r2 = await runWait(f.port, seenFile);
    assert.equal(r2.code, 0);
    assert.equal(r2.out, '[Mimamori経由の社長の指示 id=id-2]\n指示 id-2\n', '再配達の id-1 は出さない');
    assert.match(f.urls[1], /[?&]ack=id-1(&|$)/, '前回受け取った id を ack で知らせる');
    assert.ok(f.urls.length === 4);
    const saved = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
    assert.deepEqual(saved.seen, ['id-1', 'id-2']);
    assert.ok(!JSON.stringify(saved).includes('指示'), '記録ファイルに本文を書かない');
  } finally { await f.close(); }
});

test('待ち受け: 記録ファイルが壊れていても落ちずに受け取る', { timeout: 20_000 }, async () => {
  const seenFile = path.join(dir, 'seen-broken.json');
  fs.writeFileSync(seenFile, '{broken');
  const f = await fakeServer(['id-9']);
  try {
    const r = await runWait(f.port, seenFile);
    assert.equal(r.code, 0);
    assert.equal(r.out, '[Mimamori経由の社長の指示 id=id-9]\n指示 id-9\n');
  } finally { await f.close(); }
});

test('待ち受け: 本物のサーバーでも ack 付きの要求を受けて、同じ指示を二度渡さない', { timeout: 30_000 }, async () => {
  await withServer(newRoot(), async (s) => {
    const seenFile = path.join(dir, 'seen-real.json');
    // 階の決まり(設計書 11章): 画面の指示も待ち受けも階キーを付ける。キー無しは断られる
    const key = DEFAULT_PROJECT; // 起動直後に1つだけある階(demo)の階キー
    const { id } = JSON.parse((await raw(s.port, `/instruction?floor=${encodeURIComponent(key)}`, { method: 'POST', headers: { ...J, ...OWN }, body: JSON.stringify({ text: '本物の指示' }) })).text);
    const r = await runWait(s.port, seenFile, key);
    assert.equal(r.out, `[Mimamori経由の社長の指示 id=${id}]\n本物の指示\n`);
    assert.equal((await raw(s.port, `/instruction/next?floor=${encodeURIComponent(key)}&wait=0.05&ack=${id}`)).status, 204);
  });
});

test('RM-13: スマホ・撮影の評価は数字と固定のラベルだけ(理由・良かった点・直す点・対象名の文を入れても出ない)', async () => {
  const { publicEvaluations } = await import('../lib/public-view.mjs');
  const SECRET = 'SECRET-reason-text';
  const out = publicEvaluations({
    staff: [],
    bossReport: {
      latest: { time: '2026-12-10T00:00:00Z', total: 7, good: SECRET, improve: SECRET, task: SECRET },
      total: 7, totalDiff: -1, totalLow: false,
      items: [{ name: '判断の質', score: 7, previous: 8, diff: -1, low: false, improve: SECRET }, { name: SECRET, score: 6, previous: 6, diff: 0, low: false }],
      history: [{ time: '2026-12-09T00:00:00Z', total: 8, good: SECRET, improve: SECRET, task: SECRET }],
    },
    reviews: [],
  });
  assert.ok(!JSON.stringify(out).includes(SECRET));
  assert.equal(out.boss.items[0].label, '判断の質');
  assert.equal(out.boss.items[1].label, '項目2');
  assert.deepEqual(Object.keys(out.boss.history[0]).sort(), ['t', 'total']);
});
