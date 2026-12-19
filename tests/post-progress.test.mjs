import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, openSse, OWN } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'tools', 'post-progress.mjs');
const MIN = 60000;
const T0 = 1_700_000_000_000;

// 別ポートの試験用サーバーに、架空のデータだけを送る(ライブの 4317 には送らない)
function run(port, args, stdin, env = {}) {
  return new Promise((resolve) => {
    const e = { ...process.env, OFFICE_URL: `http://127.0.0.1:${port}`, ...env };
    delete e.OFFICE_PROJECT;
    const p = spawn(process.execPath, [tool, ...args], { env: e, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
    p.on('error', (x) => resolve({ code: -1, out, err: String(x?.code ?? x) }));
    p.stdin.on('error', () => {});
    p.stdin.end(stdin === undefined ? '' : Buffer.from(stdin, 'utf8'));
  });
}

const postEvent = (port, ev) => new Promise((resolve, reject) => {
  const body = Buffer.from(JSON.stringify(ev), 'utf8');
  const r = http.request({ host: '127.0.0.1', port, path: '/event', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (x) => { x.resume(); x.on('end', () => resolve(x.statusCode)); });
  r.on('error', reject);
  r.end(body);
});

async function members(s) {
  const sse = await openSse(s, { headers: OWN });
  const snap = await sse.snapshot();
  sse.close();
  return snap.members;
}

test('部長: 件数から作った一覧で、% と完了数と「あと約N分」が席に出る', async () => {
  let t = T0;
  const s = await startTestServer({ port: 0, now: () => t });
  try {
    const a = await run(s.port, ['--who', '部長', '--done', '0', '--total', '6', '--doing', '確認中', '--at', String(T0)]);
    assert.equal(a.code, 0, a.err);
    t = T0 + 10 * MIN;
    const b = await run(s.port, ['--done', '2', '--total', '6', '--doing', '確認中', '--at', String(t)]);
    assert.equal(b.code, 0, b.err);
    assert.match(b.out, /\[進み具合 2\/6\]/);
    const p = (await members(s)).find((m) => m.seat === 'bucho').progress;
    assert.equal(p.percent, 33);
    assert.deepEqual([p.done, p.total, p.current], [2, 6, '確認中']);
    assert.equal(p.etaMin, 20); // 10分で2件 → 残り4件
  } finally { await s.close(); }
});

test('担当: --who の名札で、席に着いている担当の席に載り、部長の席には載らない', async () => {
  let t = T0;
  const s = await startTestServer({ port: 0, now: () => t });
  try {
    const type = 'report-writer';
    await postEvent(s.port, { ts: T0, kind: 'delegate', text: 'd', title: '架空の依頼', targetType: type });
    await postEvent(s.port, { ts: T0, kind: 'subagent_start', agentId: 'a-test-1', agentType: type, text: '' });
    const a = await run(s.port, ['--who', 'レポート作成担当', '--done', '0', '--total', '4', '--at', String(T0)]);
    assert.equal(a.code, 0, a.err);
    t = T0 + 5 * MIN;
    const b = await run(s.port, ['--who', 'レポート作成担当', '--done', '1', '--total', '4', '--at', String(t)]);
    assert.equal(b.code, 0, b.err);
    const ms = await members(s);
    const seat = ms.find((m) => m.role === 'レポート作成担当');
    assert.deepEqual([seat.progress.percent, seat.progress.done, seat.progress.total, seat.progress.etaMin], [25, 1, 4, 15]);
    assert.notEqual(ms.find((m) => m.seat === 'bucho').progress?.percent, 25); // 部長の席には載らない(担当を1人出した数だけは出る: basis agents)
    assert.equal(ms.find((m) => m.seat === 'bucho').progress?.basis, 'agents');
  } finally { await s.close(); }
});

test('席に着いていない担当の名前は捨てる(部長の席に混ぜない)', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    const a = await run(s.port, ['--who', '動画作成担当', '--done', '1', '--total', '3']);
    assert.equal(a.code, 1); // 送信は受け付けられるが席には載らないので、載らなかったと知らせる(終了コード1)
    assert.match(a.err, /確かめられませんでした/);
    assert.equal((await members(s)).find((m) => m.seat === 'bucho').progress, null);
  } finally { await s.close(); }
});

test('標準入力(UTF-8の日本語)の JSON: todos と、done/total のどちらも受ける', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    const a = await run(s.port, [], JSON.stringify({ who: '部長', todos: [{ content: '調べる', status: 'completed' }, { content: '直す', activeForm: '直しています', status: 'in_progress' }, { content: '確かめる', status: 'pending' }] }));
    assert.equal(a.code, 0, a.err);
    let p = (await members(s)).find((m) => m.seat === 'bucho').progress;
    assert.deepEqual([p.percent, p.done, p.total, p.current], [33, 1, 3, '直しています']);
    const b = await run(s.port, [], JSON.stringify({ done: 3, total: 4, doing: '仕上げ' }));
    assert.equal(b.code, 0, b.err);
    p = (await members(s)).find((m) => m.seat === 'bucho').progress;
    assert.deepEqual([p.percent, p.current], [75, '仕上げ']);
  } finally { await s.close(); }
});

test('不正な指定は終了コード2で、何も送らない。ループバック以外の宛先は断る', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    assert.equal((await run(s.port, ['--done', '5', '--total', '3'])).code, 2);
    assert.equal((await run(s.port, ['--done', '1', '--total', '0'])).code, 2);
    assert.equal((await run(s.port, [], 'これはJSONではない')).code, 2);
    assert.equal((await run(s.port, ['--done', '1', '--total', '3'], undefined, { OFFICE_URL: 'http://example.com:4317' })).code, 2);
    assert.equal((await members(s)).find((m) => m.seat === 'bucho').progress, null);
  } finally { await s.close(); }
});

test('サーバーが無いときは終了コード1(作業は止めない側で握る)', async () => {
  const r = await run(1, ['--done', '1', '--total', '3']);
  assert.equal(r.code, 1);
});

// 社長の最優先の件: フロアは cwd で決まる。strict(ライブと同じ)で、部長の作業フォルダが別だと別のフロアに載る
import fs from 'node:fs';
import os from 'node:os';
async function floorMembers(s, alias) {
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${s.port}/events?project=${alias}`, { signal: ac.signal, headers: OWN });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const m = /data: (.*)\n\n/.exec(buf);
    if (m) { ac.abort(); return JSON.parse(m[1]).members; }
  }
  return [];
}
test('strict(ライブと同じ): --cwd で決めたフロアの部長の席に載り、載った先を確かめて % を出す。違う cwd は別のフロア', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-'));
  const mk = (n) => { const d = path.join(base, 'work', n); fs.mkdirSync(d, { recursive: true }); return d; };
  const a = mk('projA'); const b = mk('projB');
  const allowedRoot = path.join(base, 'cp'); fs.mkdirSync(allowedRoot);
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, dataDir: path.join(base, 'data'), projectsDir: path.join(base, 'pj'), snsFile: path.join(base, 'sns.json') });
  try {
    const r1 = await run(s.port, ['--who', '部長', '--done', '3', '--total', '8', '--cwd', a]);
    assert.equal(r1.code, 0, r1.err);
    assert.match(r1.out, /\[進み具合 3\/8\] 38%/);
    // 別の cwd(別フロア)に送っても、そこの部長に載り、最初のフロアは変わらない
    const r2 = await run(s.port, ['--who', '部長', '--done', '1', '--total', '4', '--cwd', b]);
    assert.equal(r2.code, 0, r2.err);
    const ids = JSON.parse((await (await fetch(`http://127.0.0.1:${s.port}/projects`)).text())).map((x) => x.id);
    const pcts = [];
    for (const id of ids) pcts.push((await floorMembers(s, id)).find((m) => m.seat === 'bucho').progress?.percent ?? null);
    assert.deepEqual(pcts.filter((x) => x !== null).sort(), [25, 38]);
    assert.equal(pcts[0], null); // 既定(demo)のフロアには載らない=ここだけを見ると null に見える
  } finally { await s.close(); fs.rmSync(base, { recursive: true, force: true }); }
});

test('一覧が無い席の「あと約N分(予想)」: 実績が無ければ既定15分、終えた作業があればその中央値。% は出さない', async () => {
  let t = T0;
  const s = await startTestServer({ port: 0, now: () => t });
  try {
    await postEvent(s.port, { ts: T0, kind: 'prompt', title: '架空の指示', body: '架空の指示' });
    t = T0 + 5 * MIN;
    let b = (await members(s)).find((m) => m.seat === 'bucho');
    assert.deepEqual(b.etaEstimate, { min: 10, basis: 'default' }); // 15 - 経過5
    assert.equal(b.progress, null);
    t = T0 + 20 * MIN;
    b = (await members(s)).find((m) => m.seat === 'bucho');
    assert.deepEqual(b.etaEstimate, { min: 10, basis: 'default', re: true, guess: true }); // 既定15分を超え履歴にも長いものが無い: 経過20分の半分=10分を残りとする再予想(目安)
    await postEvent(s.port, { ts: T0 + 20 * MIN, kind: 'stop' }); // 20分の実績を1件
    await postEvent(s.port, { ts: T0 + 21 * MIN, kind: 'prompt', title: '架空の指示2', body: '架空の指示2' });
    t = T0 + 24 * MIN;
    b = (await members(s)).find((m) => m.seat === 'bucho');
    assert.equal(b.etaEstimate.basis, 'history');
    assert.equal(b.etaEstimate.min, 17); // 20 - 経過3(履歴1件は全体の中央値を使う)
  } finally { await s.close(); }
});

test('一覧が無い席: 始めの約60秒は「準備中」、それより長いと「一覧なし」。% は推定しない', async () => {
  let t = T0;
  const s = await startTestServer({ port: 0, now: () => t });
  try {
    await postEvent(s.port, { ts: T0, kind: 'prompt', title: '架空の指示', body: '架空の指示' });
    t = T0 + 20_000;
    let b = (await members(s)).find((m) => m.seat === 'bucho');
    assert.equal(b.progress, null);
    assert.equal(b.progressState, 'preparing');
    t = T0 + 3 * MIN;
    b = (await members(s)).find((m) => m.seat === 'bucho');
    assert.equal(b.progress, null);
    assert.equal(b.progressState, 'none');
    assert.equal(b.workedMin, 3); // 作業開始からの実測(経過N分)
    // 一覧が載れば、状態は消えて % が出る
    const a = await run(s.port, ['--done', '1', '--total', '4', '--at', String(t)]);
    assert.equal(a.code, 0, a.err);
    b = (await members(s)).find((m) => m.seat === 'bucho');
    assert.equal(b.progress.percent, 25);
    assert.equal(b.progressState, undefined);
  } finally { await s.close(); }
});

test('部長に一覧が無くても、出した担当の数と終わった数から % が出る(basis: agents)。標準の表示にも % と目安が出て、一覧の文は出ない', async () => {
  let t = T0;
  const s = await startTestServer({ port: 0, now: () => t });
  try {
    await postEvent(s.port, { ts: T0, kind: 'prompt', title: '架空の指示', body: '架空の指示' });
    for (const [i, type] of ['report-writer', 'report-writer'].entries()) {
      await postEvent(s.port, { ts: T0, kind: 'delegate', text: 'd', title: `架空の依頼${i}`, targetType: type });
      await postEvent(s.port, { ts: T0, kind: 'subagent_start', agentId: `a-${i}`, agentType: type, text: '' });
    }
    t = T0 + 10 * MIN;
    await postEvent(s.port, { ts: t, kind: 'subagent_done', agentId: 'a-0', agentType: 'report-writer', text: 'ok' });
    const own = (await members(s)).find((m) => m.seat === 'bucho').progress;
    assert.deepEqual([own.percent, own.done, own.total, own.etaMin], [50, 1, 2, 10]);
    const sse = await openSse(s, {});
    const std = (await sse.snapshot()).members.find((m) => m.seat === 'bucho').progress;
    sse.close();
    assert.equal(std.percent, 50);
    assert.equal(std.etaMin, 10);
    assert.equal(std.todos, undefined);
  } finally { await s.close(); }
});

test('doing: 自分用の snapshot だけに出て、伏せ字を通す。標準(撮影・スマホ)には出ない', async () => {
  const s = await startTestServer({ port: 0, now: () => T0 });
  try {
    await postEvent(s.port, { ts: T0, kind: 'prompt', title: '架空の指示', body: '架空の指示 C:\\Users\\leakuser\\secret\\a.py を直す' });
    const own = (await members(s)).find((m) => m.seat === 'bucho');
    assert.ok(typeof own.doing === 'string' && own.doing.length > 0);
    assert.ok(!/leakuser/.test(own.doing), own.doing);
    const c = await openSse(s, {});
    try { const sn = await c.snapshot(); assert.ok(sn.members.every((m) => !('doing' in m))); assert.ok(!JSON.stringify(sn).includes('leakuser')); } finally { c.close(); }
  } finally { await s.close(); }
});
