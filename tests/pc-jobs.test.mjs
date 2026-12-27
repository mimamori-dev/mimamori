import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, OWN } from './helpers.mjs';
import { readPcJobs, withStale, STALE_MS, FILE_MAX } from '../lib/pc-jobs.mjs';
import { publicSnapshot } from '../lib/public-view.mjs';

// 束B: 各階の .ai_office/pc_jobs.json を安全に読み、snapshot の pcJobs に載せる。値はすべて架空
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-pcj-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let seq = 0;
const newRoot = () => { const r = path.join(dir, `root${seq++}`); fs.mkdirSync(r, { recursive: true }); return r; };
const T0 = Date.parse('2026-12-24T03:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const job = (o = {}) => ({ id: 'mv-export', title: 'MVの書き出し', worker: 'ミナトくん(レポート作成担当)', percent: 44, remaining_min: 12, detail: '720p 2パス目', started_at: iso(T0 - 600_000), updated_at: iso(T0 - 10_000), ...o });
const write = (root, body, sub = '.ai_office') => { fs.mkdirSync(path.join(root, sub), { recursive: true }); fs.writeFileSync(path.join(root, sub, 'pc_jobs.json'), typeof body === 'string' ? body : JSON.stringify(body)); };
const doc = (jobs, version = 1) => ({ version, jobs });
const clean = (s, n) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const read = (root) => readPcJobs(root, { clean, nowMs: T0 });
const view = (root, now = T0) => withStale(read(root), now);
const clock = { t: T0 };
async function withServer(root, fn) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0, pcJobsCheckMs: 0, now: () => clock.t });
  try { await fn(s); } finally { await s.close(); }
}
const snapOf = async (s, headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };

test('表示: 正しい作業が形どおりに出る(自分用の項目)', () => {
  const root = newRoot(); write(root, doc([job()]));
  const [j] = view(root);
  assert.deepEqual(j, { id: 'mv-export', title: 'MVの書き出し', worker: 'ミナトくん(レポート作成担当)', percent: 44, remainingMin: 12, detail: '720p 2パス目', startedAt: T0 - 600_000, updatedAt: T0 - 10_000, stale: false });
});

test('ファイルが無い・jobs が空・読めない形 -> 空', () => {
  const root = newRoot();
  assert.deepEqual(read(root), []);
  write(root, doc([])); assert.deepEqual(read(root), []);
  write(root, '[1,2]'); assert.deepEqual(read(root), []);
  write(root, doc('x')); assert.deepEqual(read(root), []);
  assert.deepEqual(read(path.join(root, 'nothing')), []);
  assert.deepEqual(readPcJobs(null, { clean }), []);
});

test('更新: ファイルを書き換えると新しい値になる(同じ id は上書き)', () => {
  const root = newRoot(); write(root, doc([job()]));
  assert.equal(view(root)[0].percent, 44);
  write(root, doc([job({ percent: 80, remaining_min: 3 })]));
  const v = view(root); assert.equal(v.length, 1); assert.equal(v[0].percent, 80); assert.equal(v[0].remainingMin, 3);
  write(root, doc([job({ percent: 10 }), job({ percent: 20 })]));
  assert.equal(view(root).length, 1, '同じ id は1件'); assert.equal(view(root)[0].percent, 20, '後の行が勝つ');
});

test('止まっているかも: updated_at から10分以上で stale(偽の時計で10分進める)', () => {
  const root = newRoot(); write(root, doc([job({ updated_at: iso(T0) })]));
  assert.equal(view(root, T0 + STALE_MS - 1)[0].stale, false);
  assert.equal(view(root, T0 + STALE_MS)[0].stale, true);
  assert.equal(STALE_MS, 10 * 60_000);
  write(root, doc([job({ updated_at: 'not-a-date' })]));
  assert.equal(view(root)[0].updatedAt, null); assert.equal(view(root)[0].stale, true);
});

test('未来の updated_at は現在時刻に切り詰める(その時刻を使わない)', () => {
  const root = newRoot(); write(root, doc([job({ updated_at: iso(T0 + 3_600_000), started_at: iso(T0 + 7_200_000) })]));
  const [j] = view(root, T0);
  assert.equal(j.updatedAt, T0); assert.equal(j.startedAt, T0); assert.equal(j.stale, false);
  assert.equal(view(root, T0 + STALE_MS)[0].stale, true, '未来にして止まったまま隠すことはできない');
});

test('消える: 作業が空になる・ファイルが消える -> 空に戻る', () => {
  const root = newRoot(); write(root, doc([job()]));
  assert.equal(read(root).length, 1);
  write(root, doc([])); assert.equal(read(root).length, 0);
  write(root, doc([job()])); fs.rmSync(path.join(root, '.ai_office'), { recursive: true });
  assert.equal(read(root).length, 0);
});

test('壊れた JSON は捨てる / version は 1 だけ / BOM は許す', () => {
  const root = newRoot();
  write(root, '{ "version": 1, "jobs": [ {'); assert.deepEqual(read(root), []);
  write(root, doc([job()], 2)); assert.deepEqual(read(root), []);
  write(root, { jobs: [job()] }); assert.deepEqual(read(root), []);
  write(root, '\uFEFF' + JSON.stringify(doc([job()]))); assert.equal(read(root).length, 1);
});

test('64KB 超は読まない(ちょうど上限は読める大きさの別形式で確かめる)', () => {
  const root = newRoot();
  const pad = ' '.repeat(FILE_MAX + 10);
  write(root, JSON.stringify(doc([job()])) + pad);
  assert.deepEqual(read(root), []);
  write(root, JSON.stringify(doc([job()])));
  assert.equal(read(root).length, 1);
  assert.equal(FILE_MAX, 64 * 1024);
});

test('13件以上は12件まで(上限は安全のため。7件までは全部届く)。不正な id・値の作業は捨て、値は範囲に収める', () => {
  const root = newRoot();
  write(root, doc(Array.from({ length: 15 }, (_, i) => job({ id: `j${i}` }))));
  assert.deepEqual(read(root).map((j) => j.id), Array.from({ length: 12 }, (_, i) => `j${i}`));
  write(root, doc([job({ id: 'bad id/..\\x' }), job({ id: 'x'.repeat(65) }), job({ id: 5 }), job({ id: 'ok1', percent: 'x' }), job({ id: 'ok2', percent: 250, remaining_min: 99999 }), job({ id: 'ok3', percent: -5, remaining_min: -4 }), job({ id: 'ok4', remaining_min: null }), job({ id: 'ok5', remaining_min: 'soon' }), null, 'x']));
  const v = read(root);
  assert.deepEqual(v.map((j) => j.id), ['ok2', 'ok3', 'ok4', 'ok5']);
  assert.deepEqual([v[0].percent, v[0].remainingMin, v[1].percent, v[1].remainingMin, v[2].remainingMin, v[3].remainingMin], [100, 999, 0, 0, null, null]);
});

test('文字数: title 24・worker 30・detail 40 で切り、伏せ字を通す(パスを出さない)', () => {
  const root = newRoot();
  const L = 'あ'.repeat(100);
  write(root, doc([job({ title: L, worker: L, detail: L })]));
  const [j] = read(root);
  assert.equal([...j.title].length, 24); assert.equal([...j.worker].length, 30); assert.equal([...j.detail].length, 40);
  const seen = []; const redacting = (s, n) => { seen.push(n); return `R:${clean(s, n)}`; };
  const [k] = readPcJobs(root, { clean: redacting });
  assert.ok(k.title.startsWith('R:') && k.worker.startsWith('R:') && k.detail.startsWith('R:'));
  assert.deepEqual(seen.slice(0, 3).sort((a, b) => a - b), [24, 30, 40]);
});

test('本物の伏せ字: パス・鍵が title/detail に入っていても自分用の snapshot に出ない', async () => {
  const root = newRoot();
  write(root, doc([job({ title: 'C:\\Users\\leakuser\\x\\a.mp4 sk-ant-LEAKTOKEN0123456789abcdefABCDEF', detail: 'sk-ant-LEAKTOKEN0123456789abcdefABCDEF' })]));
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.equal(own.pcJobs.length, 1);
    const txt = JSON.stringify(own.pcJobs);
    assert.ok(!/leakuser|LEAKTOKEN|sk-ant/i.test(txt), txt);
  });
});

test('リンク: .ai_office が junction/シンボリックリンクなら読まない(Windows の junction で確かめる)', () => {
  const root = newRoot();
  const outside = newRoot(); write(outside, doc([job()]), 'real');
  fs.symlinkSync(path.join(outside, 'real'), path.join(root, '.ai_office'), 'junction');
  assert.equal(fs.lstatSync(path.join(root, '.ai_office')).isSymbolicLink(), true, 'junction が作れていること');
  assert.deepEqual(read(root), [], '外のフォルダへのリンク');
  const root2 = newRoot(); write(root2, doc([job()]), 'real');
  fs.symlinkSync(path.join(root2, 'real'), path.join(root2, '.ai_office'), 'junction');
  assert.deepEqual(read(root2), [], 'root の中を指すリンクでも読まない');
});

test('リンク: pc_jobs.json がシンボリックリンクなら読まない(作れない環境ではフォルダ側のリンクで代える)', () => {
  const root = newRoot();
  const outside = newRoot(); write(outside, doc([job()]), 'x'); const target = path.join(outside, 'x', 'pc_jobs.json');
  fs.mkdirSync(path.join(root, '.ai_office'), { recursive: true });
  let made = true;
  try { fs.symlinkSync(target, path.join(root, '.ai_office', 'pc_jobs.json'), 'file'); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e; made = false; }
  if (made) { assert.deepEqual(read(root), []); return; }
  // Windows の一般権限ではファイルのシンボリックリンクを作れない。同じ「リンク越しに外を読まない」を、フォルダの junction で確かめる
  fs.rmSync(path.join(root, '.ai_office'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'x'), path.join(root, '.ai_office'), 'junction');
  assert.deepEqual(read(root), []);
});

test('ファイルでない(pc_jobs.json がフォルダ)なら読まない', () => {
  const root = newRoot(); fs.mkdirSync(path.join(root, '.ai_office', 'pc_jobs.json'), { recursive: true });
  assert.deepEqual(read(root), []);
});

test('別の階を読まない: 親・子フォルダの pc_jobs.json は読まない。階ごとの root だけ', async () => {
  const parent = newRoot(); write(parent, doc([job({ id: 'parent-job' })]));
  const root = path.join(parent, 'floorA'); fs.mkdirSync(root);
  const child = path.join(root, 'nested'); write(child, doc([job({ id: 'child-job' })]));
  assert.deepEqual(read(root), []);
  const other = newRoot(); write(other, doc([job({ id: 'other-floor' })]));
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.ok(!('pcJobs' in own), '自分の階にファイルが無ければ載せない');
  });
  write(root, doc([job({ id: 'mine' })]));
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.deepEqual(own.pcJobs.map((j) => j.id), ['mine']);
  });
});

test('サーバー: 自分用に名前・detail、標準では別名・detail なし。stale は偽の時計で変わる', async () => {
  const root = newRoot(); clock.t = T0;
  write(root, doc([job({ worker: '秘密の本名さん(MV編集役)', detail: '内緒の説明' })]));
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.equal(own.pcJobs[0].worker, '秘密の本名さん(MV編集役)');
    assert.equal(own.pcJobs[0].detail, '内緒の説明');
    assert.equal(own.pcJobs[0].stale, false);
    const std = await snapOf(s);
    const txt = JSON.stringify(std.pcJobs);
    assert.equal(std.pcJobs.length, 1);
    assert.ok(!txt.includes('秘密の本名'), txt);
    assert.ok(!txt.includes('内緒の説明') && !('detail' in std.pcJobs[0]), txt);
    assert.equal(std.pcJobs[0].worker, '担当');
    assert.equal(std.pcJobs[0].percent, 44);
    clock.t = T0 + STALE_MS;
    assert.equal((await snapOf(s, OWN)).pcJobs[0].stale, true);
    assert.equal((await snapOf(s)).pcJobs[0].stale, true);
  });
  clock.t = T0;
});

test('サーバー: 名簿の社員が分かれば seat がつき、標準では愛称(許可名)のまま。知らない人は null', async () => {
  const root = newRoot(); clock.t = T0;
  write(root, doc([job({ worker: 'ミナト(レポート作成担当)' }), job({ id: 'b', worker: '誰か' })]));
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.equal(typeof own.pcJobs[0].seat, 'string');
    assert.equal(own.pcJobs[1].seat, null);
    const std = await snapOf(s);
    assert.equal(std.pcJobs[0].worker, 'ミナトくん');
    assert.equal(std.pcJobs[0].seat, own.pcJobs[0].seat);
    assert.equal(std.pcJobs[1].worker, '担当');
  });
});

test('サーバー: 変わったとき・止まっているかもに変わったとき・消えたときに snapshot が届く', async () => {
  const root = newRoot(); clock.t = T0;
  write(root, doc([job({ updated_at: iso(T0) })]));
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0, pcJobsCheckMs: 0, now: () => clock.t });
  const c = await openSse(s, { headers: OWN });
  try {
    const first = await c.snapshot();
    assert.equal(first.pcJobs[0].percent, 44);
    await new Promise((r) => setTimeout(r, 150)); // 見張りが最初の中身を覚えてから書き換える
    write(root, doc([job({ updated_at: iso(T0), percent: 7 })]));
    const upd = await Promise.race([c.snapshot(), new Promise((_, r) => setTimeout(() => r(new Error('更新の snapshot が来ない')), 5000))]);
    assert.equal(upd.pcJobs[0].percent, 7);
    clock.t = T0 + STALE_MS;
    const stale = await Promise.race([c.snapshot(), new Promise((_, r) => setTimeout(() => r(new Error('止まっているかもの snapshot が来ない')), 5000))]);
    assert.equal(stale.pcJobs[0].stale, true);
    write(root, doc([]));
    const gone = await Promise.race([c.snapshot(), new Promise((_, r) => setTimeout(() => r(new Error('消えた snapshot が来ない')), 5000))]);
    assert.ok(!gone.pcJobs || gone.pcJobs.length === 0);
  } finally { c.close(); await s.close(); clock.t = T0; }
});

test('public-view: 許可リスト。detail・本名・未知の項目は出さない', () => {
  const snap = { pcJobs: [{ id: 'a', title: 'T', worker: '本名', seat: 'bucho', percent: 5, remainingMin: null, detail: 'D', startedAt: 1, updatedAt: 2, stale: false, path: 'C:\\x' }], members: [] };
  const out = publicSnapshot(snap);
  assert.deepEqual(Object.keys(out.pcJobs[0]).sort(), ['id', 'percent', 'remainingMin', 'seat', 'stale', 'startedAt', 'title', 'updatedAt', 'worker'].sort());
  assert.equal(out.pcJobs[0].worker, '担当');
  assert.ok(!JSON.stringify(out).includes('本名') && !JSON.stringify(out).includes('C:'));
  assert.ok(!('pcJobs' in publicSnapshot({ members: [] })));
});

// 古い・別の書き方(別名の項目名)も読める。共通の名前が先。値はすべて架空
test('別名: name/who/etaMin/pct(0〜1)/startedAt(ms・秒)/updatedAt を共通の形に読む', () => {
  const root = newRoot();
  write(root, doc([
    { id: 'a1', name: '別名の題', who: '別名の担当', pct: 0.45, etaMin: 7.4, message: '2パス目', startedAt: T0 - 600_000, updatedAt: iso(T0 - 5_000) },
    { id: 'a2', name: '秒の時刻', progress: 60, startedAt: Math.floor((T0 - 120_000) / 1000), updated_at: iso(T0 - 1_000) },
  ]));
  const [a, b] = view(root);
  assert.deepEqual(a, { id: 'a1', title: '別名の題', worker: '別名の担当', percent: 45, remainingMin: 7, detail: '2パス目', startedAt: T0 - 600_000, updatedAt: T0 - 5_000, stale: false });
  assert.equal(b.percent, 60); assert.equal(b.startedAt, Math.floor((T0 - 120_000) / 1000) * 1000); assert.equal(b.remainingMin, null);
});

test('別名: id が無ければ題から同じ id を作る(同じ題は1件にまとまる)。題も id も無ければ捨てる', () => {
  const root = newRoot();
  write(root, doc([{ name: 'MV 4K', pct: 10 }, { name: 'MV 4K', pct: 20 }, { name: '別の題', pct: 5 }, { pct: 50 }]));
  const v = read(root);
  assert.equal(v.length, 2); assert.equal(v[0].percent, 20, '同じ題は後の行が勝つ');
  assert.ok(/^[A-Za-z0-9_-]{1,64}$/.test(v[0].id)); assert.notEqual(v[0].id, v[1].id);
  write(root, doc([{ name: 'MV 4K', pct: 99 }])); assert.equal(read(root)[0].id, v[0].id, '次に読んでも同じ id');
});

test('別名: updated_at も updatedAt も無ければファイルの更新時刻で代用(古ければ止まっているかも)', () => {
  const root = newRoot(); write(root, doc([{ id: 'm1', name: 'x', pct: 1 }]));
  const f = path.join(root, '.ai_office', 'pc_jobs.json');
  fs.utimesSync(f, new Date(T0 - 3_600_000), new Date(T0 - 3_600_000));
  let [j] = view(root, T0); assert.equal(j.updatedAt, T0 - 3_600_000); assert.equal(j.stale, true);
  fs.utimesSync(f, new Date(T0 - 1_000), new Date(T0 - 1_000));
  [j] = view(root, T0); assert.equal(j.stale, false);
  write(root, doc([{ id: 'm2', name: 'x', pct: 1, updated_at: 'bad' }]));
  assert.equal(view(root)[0].updatedAt, null, '書いてあるが壊れているときは代用しない(従来どおり止まっているかも)');
});

test('別名: 共通の名前と別名が両方あれば共通を使う', () => {
  const root = newRoot();
  write(root, doc([{ id: 'b1', title: '共通', name: '別名', worker: '共通担当', who: '別名担当', percent: 30, pct: 90, remaining_min: 5, etaMin: 50, detail: '共通詳細', note: '別名詳細', started_at: iso(T0 - 2000), startedAt: T0 - 9000, updated_at: iso(T0 - 1000), updatedAt: iso(T0 - 8000) }]));
  assert.deepEqual(view(root)[0], { id: 'b1', title: '共通', worker: '共通担当', percent: 30, remainingMin: 5, detail: '共通詳細', startedAt: T0 - 2000, updatedAt: T0 - 1000, stale: false });
});

test('別名: 型が違う・壊れた値は無視して落ちない', () => {
  const root = newRoot();
  write(root, doc([
    { id: 'c1', name: 5, who: {}, pct: '50%', etaMin: 'soon' }, // percent が数でない -> 捨てる
    { id: 'c2', name: ['x'], who: null, pct: 20, etaMin: NaN, startedAt: 'nope', updatedAt: [] , note: 9 },
    { id: 5, name: 'y', pct: 1 }, { id: 'bad id', name: 'y', pct: 1 }, // id が書いてあって不正 -> 捨てる
  ]));
  const v = read(root);
  assert.deepEqual(v.map((j) => j.id), ['c2']);
  assert.deepEqual([v[0].title, v[0].worker, v[0].detail, v[0].remainingMin, v[0].startedAt, v[0].updatedAt], ['', '', '', null, null, null]);
});

test('別名: 字数制限と伏せ字は別名でも同じ(題24・担当30・詳細40。パス・鍵を出さない)', async () => {
  const root = newRoot(); const L = 'あ'.repeat(100);
  write(root, doc([{ id: 'd1', name: L, who: L, status: L, pct: 10 }]));
  const [j] = read(root);
  assert.equal([...j.title].length, 24); assert.equal([...j.worker].length, 30); assert.equal([...j.detail].length, 40);
  write(root, doc([{ id: 'd2', name: 'C:\\Users\\leakuser\\x\\a.mp4 sk-ant-LEAKTOKEN0123456789abcdefABCDEF', who: 'sk-ant-LEAKTOKEN0123456789abcdefABCDEF', note: 'sk-ant-LEAKTOKEN0123456789abcdefABCDEF', pct: 0.5, etaMin: 3 }]));
  await withServer(root, async (s) => {
    const own = await snapOf(s, OWN);
    assert.equal(own.pcJobs.length, 1);
    assert.ok(!/leakuser|LEAKTOKEN|sk-ant/i.test(JSON.stringify(own.pcJobs)));
    const std = await snapOf(s); // 標準(自分用でない)
    assert.equal(std.pcJobs[0].percent, 50); assert.equal(std.pcJobs[0].remainingMin, 3);
    assert.ok(!/leakuser|LEAKTOKEN|sk-ant/i.test(JSON.stringify(std.pcJobs))); assert.ok(!('detail' in std.pcJobs[0]));
  });
});
