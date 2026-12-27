import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, OWN } from './helpers.mjs';
import { bandModel, rowModel, hhmm, isStale, createDoneTracker, DONE_SHOW_MS, BAND_FULL_MAX } from '../public/pc-jobs-view.js';
import { floorStatus } from '../lib/building.mjs';
import { publicTile, publicBuilding } from '../lib/building-view.mjs';
import { checkFloorTile, checkBuildingSummary } from '../lib/building-contract.mjs';
import { STALE_MS, FILE_MAX } from '../lib/pc-jobs.mjs';

// 段階A: フロアの上の帯(書き出し中・完了・止まっているかも)と、ビルの窓の印。値はすべて架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-pcband-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T0 = Date.parse('2026-12-24T03:00:00.000Z');
const J = (o = {}) => ({ id: 'mv-export', title: 'MVの書き出し', worker: 'ミナトくん(レポート作成担当)', percent: 44, remainingMin: 12, startedAt: T0 - 60_000, updatedAt: T0, stale: false, ...o });

test('帯の行: 作業ごとに1行。題・率・あと分・担当。あと分が無ければ「あと〜分」を省く。「ほか〇件」は出さない', () => {
  const m = bandModel([J()]);
  assert.equal(m.state, 'run');
  assert.equal(m.rows[0].text, 'MVの書き出し\u300044%\u3000あと12分\u3000担当:ミナトくん(レポート作成担当)');
  assert.equal(m.rows[0].percent, 44);
  assert.ok(!bandModel([J({ remainingMin: null })]).rows[0].text.includes('あと'));
  assert.equal(bandModel([]), null);
  assert.equal(bandModel(undefined), null);
  const four = bandModel([J({ id: 'a' }), J({ id: 'b', title: 'B' }), J({ id: 'c', title: 'C' }), J({ id: 'd', title: 'D' })]);
  assert.equal(four.rows.length, 4); assert.equal(four.visible.length, 4); assert.equal(four.overflow, false, '4件は全部を帯に出す');
  assert.ok(four.rows.every((r) => !/ほか/.test(r.text)));
  const seven = bandModel(Array.from({ length: 7 }, (_, i) => J({ id: 'j' + i, title: 'T' + i })));
  assert.equal(seven.rows.length, 7); assert.equal(seven.visible.length, 3); assert.equal(seven.overflow, true);
  assert.equal(BAND_FULL_MAX, 4);
});

test('止まっているかも: その行だけ。帯の地は動作中のまま(全部止まりでも)。時刻が壊れていても止まっているかも(最後の更新は不明)', () => {
  const t = Date.parse('2026-12-24T03:50:00+09:00');
  assert.equal(hhmm(t), '03:50');
  const r = rowModel(J({ stale: true, updatedAt: t }));
  assert.equal(r.stale, true);
  assert.match(r.text, /止まっているかも\(最後の更新 03:50\)$/);
  const mixed = bandModel([J({ stale: true, updatedAt: t }), J({ id: 'b' })]);
  assert.equal(mixed.state, 'run'); assert.equal(mixed.rows[0].stale, true); assert.equal(mixed.rows[1].stale, false);
  assert.equal(bandModel([J({ stale: true })]).state, 'run', '全部止まりでも帯の地は動作中');
  assert.match(rowModel(J({ updatedAt: null, stale: false })).text, /最後の更新 不明/);
  assert.equal(isStale(J({ updatedAt: null })), true);
  assert.equal(isStale(J({ updatedAt: 'x' })), true);
  assert.equal(isStale(J()), false);
  assert.equal(hhmm(NaN), '不明');
});

test('止まっているかもの基準は10分(サーバーの定数1か所)。ちょうど10分で止まり、9分59秒では動いている', async () => {
  assert.equal(STALE_MS, 600_000);
  const { withStale } = await import('../lib/pc-jobs.mjs');
  const j = [{ id: 'a', updatedAt: T0, startedAt: T0, percent: 1, remainingMin: null, title: '', worker: '', detail: '' }];
  assert.equal(withStale(j, T0 + 599_000)[0].stale, false);
  assert.equal(withStale(j, T0 + 600_000)[0].stale, true);
  assert.equal(withStale([{ ...j[0], updatedAt: null }], T0)[0].stale, true);
});

test('遠隔の帯: 率・あと分・状態だけ。題と担当は出さない(作業N)', () => {
  const m = bandModel([J({ title: '秘密の題', worker: '秘密の担当' })], { remote: true, doneJobs: [J({ id: 'z', title: '秘密の完了題' })] });
  assert.equal(m.rows[0].text, '作業1\u300044%\u3000あと12分');
  assert.ok(!JSON.stringify(m).includes('秘密'));
  assert.match(m.rows[1].text, /完了$/);
});

test('完了: 最初の snapshot は基準にするだけ(再読み込みでは出さない)。件ごとに、あった作業が消えたときだけ gone', () => {
  const t = createDoneTracker();
  assert.deepEqual(t.update([]), { gone: [], back: [] }, '開いたときに空でも完了にしない');
  const u = createDoneTracker();
  assert.equal(u.update([J()]).gone.length, 0, '開いたときに作業中でも完了にしない');
  assert.equal(u.update([J({ percent: 90 }), J({ id: 'b' })]).back.join(), 'b');
  const e = u.update([J({ id: 'b' })]);
  assert.equal(e.gone.length, 1); assert.equal(e.gone[0].percent, 90, '消えた行は直前の姿');
  assert.equal(u.update([J({ id: 'b' })]).gone.length, 0, '二重に完了にしない');
  assert.equal(u.update([]).gone[0].id, 'b');
  assert.equal(u.update([J({ id: 'b' })]).back.join(), 'b');
  assert.ok(DONE_SHOW_MS === 4000);
});

test('ビルの窓: floorStatus の pc は run/stale/なし。パスや題は持ち出さない', () => {
  const base = { snap: { members: [{ status: 'working' }], pcJobs: [J()] }, errorSince: null, lastEventAt: 0, approvalsHere: 0 };
  assert.equal(floorStatus(base, 1000).pc, 'run');
  assert.equal(floorStatus({ ...base, snap: { ...base.snap, pcJobs: [J({ stale: true })] } }, 1000).pc, 'stale');
  assert.equal(floorStatus({ ...base, snap: { ...base.snap, pcJobs: [] } }, 1000).pc, undefined);
  assert.equal(floorStatus({ ...base, snap: { members: [] } }, 1000).pc, undefined);
  assert.ok(!JSON.stringify(floorStatus(base, 1000)).includes('MVの書き出し'));
});

test('契約: FloorTile の pc は run/stale だけ許可。ほかの値・題・担当は落ちる', () => {
  const t = publicTile({ key: 'demo-1', name: 'A', staff: 1, status: 'working', alert: null, alertCount: 0, idleSec: 3, pc: 'run', title: '秘密の題', worker: '秘密', detail: 'x' });
  assert.equal(t.pc, 'run');
  assert.deepEqual(checkFloorTile(t), []);
  assert.deepEqual(Object.keys(t).sort(), ['alert', 'alertCount', 'idleSec', 'key', 'name', 'pc', 'staff', 'status']);
  assert.ok(!JSON.stringify(t).includes('秘密'));
  assert.equal(publicTile({ key: 'demo-1', name: 'A', pc: 'stale' }).pc, 'stale');
  assert.ok(!('pc' in publicTile({ key: 'demo-1', name: 'A', pc: '<b>x</b>' })));
  assert.ok(!('pc' in publicTile({ key: 'demo-1', name: 'A' })));
  assert.ok(checkFloorTile({ ...t, pc: 'busy' }).length > 0);
  assert.ok(checkFloorTile({ ...t, pcTitle: 'x' }).length > 0);
  const b = publicBuilding({ ts: 1, company: 'C', floors: [{ key: 'demo-1', name: 'A', staff: 0, status: 'idle', alert: null, alertCount: 0, idleSec: 0, pc: 'stale' }] });
  assert.deepEqual(checkBuildingSummary(b), []);
  assert.equal(b.floors[0].pc, 'stale');
});

// ---- サーバー(別ポート・一時フォルダの架空データ) ----
const clock = { t: T0 };
let seq = 0;
const newRoot = () => { const r = path.join(dir, `r${seq++}`); fs.mkdirSync(path.join(r, '.ai_office'), { recursive: true }); return r; };
const put = (root, body) => fs.writeFileSync(path.join(root, '.ai_office', 'pc_jobs.json'), typeof body === 'string' ? body : JSON.stringify(body));
const raw1 = { id: 'mv-export', title: 'MVの書き出し', worker: 'ミナトくん', percent: 44, remaining_min: 12, detail: '内緒', started_at: new Date(T0 - 60_000).toISOString(), updated_at: new Date(T0).toISOString() };
async function withServer(root, fn, extra = {}) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0, pcJobsCheckMs: 0, now: () => clock.t, ...extra });
  try { await fn(s); } finally { await s.close(); }
}
const snapOf = async (s, headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };

test('サーバー: ファイル無し・壊れた JSON・巨大ファイルでも落ちず、pcJobs のキーが無い', async () => {
  clock.t = T0;
  const none = newRoot(); fs.rmSync(path.join(none, '.ai_office'), { recursive: true });
  const broken = newRoot(); put(broken, '{ "version": 1, "jobs": [');
  const big = newRoot(); put(big, `{"version":1,"jobs":[],"pad":"${'x'.repeat(FILE_MAX + 10)}"}`);
  for (const r of [none, broken, big]) await withServer(r, async (s) => { assert.ok(!('pcJobs' in await snapOf(s, OWN))); });
});

test('サーバー: 自分用には題・担当、標準には率と状態、detail はどちらにも出ない', async () => {
  clock.t = T0 + 30_000;
  const root = newRoot(); put(root, { version: 1, jobs: [raw1] });
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.equal(own.pcJobs[0].percent, 44); assert.equal(own.pcJobs[0].stale, false);
    const std = await snapOf(s);
    assert.ok(!JSON.stringify(std.pcJobs).includes('内緒'));
    clock.t = T0 + STALE_MS - 1_000;
    assert.equal((await snapOf(s, OWN)).pcJobs[0].stale, false, '9分59秒は動いている');
    clock.t = T0 + STALE_MS;
    assert.equal((await snapOf(s, OWN)).pcJobs[0].stale, true, 'ちょうど10分は止まっているかも');
  });
});

test('サーバー: 遠隔(スマホ)の snapshot には率・残り分・状態だけ。題・担当・一言・席・パスは出ない', { timeout: 60_000 }, async () => {
  clock.t = T0 + 30_000;
  const root = newRoot();
  put(root, { version: 1, jobs: [{ ...raw1, title: 'ヒミツの題XYZ', worker: 'ヒミツの担当ABC', detail: 'ヒミツの一言QQQ' }] });
  await withServer(root, async (s) => {
    const TOKEN = 'test-token-0123456789abcdef'; // 架空の合言葉
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const rp = s.remotePort();
    const txt = await new Promise((resolve, reject) => {
      let buf = '';
      const req = http.get({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: `office_key=${TOKEN}` } }, (res) => {
        res.setEncoding('utf8'); res.on('data', (c) => { buf += c; }); res.on('error', () => {});
      });
      req.on('error', reject);
      setTimeout(() => { req.destroy(); resolve(buf); }, 700);
    });
    assert.ok(txt.includes('event: snapshot'), '遠隔の snapshot が届く');
    const data = JSON.parse(/^data: (.*)$/m.exec(txt.slice(txt.indexOf('event: snapshot')))[1]);
    assert.equal(data.pcJobs.length, 1);
    assert.equal(data.pcJobs[0].percent, 44);
    assert.equal(data.pcJobs[0].remainingMin, 12);
    assert.equal(data.pcJobs[0].stale, false);
    // 標準の許可リストは title・worker・seat のキーを持つが、遠隔では中身が空(題 ''・担当は決まり文句・席 null)
    assert.equal(data.pcJobs[0].title, ''); assert.equal(data.pcJobs[0].worker, '担当'); assert.equal(data.pcJobs[0].seat, null); assert.ok(!('detail' in data.pcJobs[0]));
    for (const w of ['ヒミツの題', 'ヒミツの担当', 'ヒミツの一言', dir.replaceAll('\\', '\\\\'), 'office-pcband']) assert.ok(!txt.includes(w), `遠隔に出た: ${w}`);
  }, { remoteAllowed: true });
});

test('サーバー: 別名の項目名(name/who/pct/etaMin/note)でも、遠隔(スマホ)の snapshot には率・残り分・状態だけ。題・担当・一言・席・パスは出ない', { timeout: 60_000 }, async () => {
  clock.t = T0 + 30_000;
  const root = newRoot();
  put(root, { version: 1, jobs: [{ name: 'ヒミツの題XYZ', who: 'ヒミツの担当ABC', note: 'ヒミツの一言QQQ', pct: 0.44, etaMin: 12, updatedAt: new Date(T0).toISOString() }] });
  await withServer(root, async (s) => {
    const TOKEN = 'test-token-0123456789abcdef'; // 架空の合言葉
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const rp = s.remotePort();
    const txt = await new Promise((resolve, reject) => {
      let buf = '';
      const req = http.get({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: `office_key=${TOKEN}` } }, (res) => {
        res.setEncoding('utf8'); res.on('data', (c) => { buf += c; }); res.on('error', () => {});
      });
      req.on('error', reject);
      setTimeout(() => { req.destroy(); resolve(buf); }, 700);
    });
    assert.ok(txt.includes('event: snapshot'), '遠隔の snapshot が届く');
    const data = JSON.parse(/^data: (.*)$/m.exec(txt.slice(txt.indexOf('event: snapshot')))[1]);
    assert.equal(data.pcJobs.length, 1);
    assert.equal(data.pcJobs[0].percent, 44);
    assert.equal(data.pcJobs[0].remainingMin, 12);
    assert.equal(data.pcJobs[0].stale, false);
    // 標準の許可リストは title・worker・seat のキーを持つが、遠隔では中身が空(題 ''・担当は決まり文句・席 null)
    assert.equal(data.pcJobs[0].title, ''); assert.equal(data.pcJobs[0].worker, '担当'); assert.equal(data.pcJobs[0].seat, null); assert.ok(!('detail' in data.pcJobs[0]));
    for (const w of ['ヒミツの題', 'ヒミツの担当', 'ヒミツの一言', dir.replaceAll('\\', '\\\\'), 'office-pcband']) assert.ok(!txt.includes(w), `遠隔に出た: ${w}`);
  }, { remoteAllowed: true });
});

test('窓の印の文: describeFloor が固定の2語だけを返す(サーバーの文字・不正な値は入れない)', async () => {
  const { describeFloor } = await import('../public/building.js');
  const base = { key: 'demo-1', name: 'A', staff: 1, status: 'working', alert: null, alertCount: 0 };
  assert.equal(describeFloor({ ...base, pc: 'run' }, 1).pcText, '🎬 書き出し中');
  assert.equal(describeFloor({ ...base, pc: 'stale' }, 1).pcText, '🎬 止まっているかも');
  assert.equal(describeFloor({ ...base, pc: '<img onerror=x>' }, 1).pc, undefined);
  assert.equal(describeFloor(base, 1).pcText, undefined);
});

test('題に機密名を入れても、標準・遠隔の snapshot には出ない(自分用だけ題を出す)。標準の帯は「作業N」で読める', async () => {
  clock.t = T0 + 30_000;
  const root = newRoot(); put(root, { version: 1, jobs: [{ ...raw1, title: 'ACMECORP-SECRETPROJ' }] });
  await withServer(root, async (s) => {
    assert.equal((await snapOf(s, OWN)).pcJobs[0].title, 'ACMECORP-SECRETPROJ');
    const std = await snapOf(s);
    assert.ok(!JSON.stringify(std).includes('SECRETPROJ'));
    assert.equal(std.pcJobs[0].title, '');
    assert.match(bandModel(std.pcJobs).rows[0].text, /^作業1\u3000/);
  });
});
