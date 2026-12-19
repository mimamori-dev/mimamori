import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';
import { checkBuildingSummary, checkBuildingDaily, checkTimeline } from '../lib/building-contract.mjs';
import { claudeDirName } from '../lib/projects.mjs';

// ビル(複数フロア)の取り込み・集計・設定の確認。値はすべて架空(パスは一時フォルダの下)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bld-srv-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const proj = (name) => { const d = path.join(tmp, 'work', name); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const emptyProjects = () => { const d = path.join(tmp, `projects-${seq++}`); fs.mkdirSync(d, { recursive: true }); return d; };

async function withServer(fn, opts = {}) {
  const allowedRoot = path.join(tmp, `claude-${seq++}`);
  fs.mkdirSync(allowedRoot, { recursive: true });
  const dataDir = path.join(tmp, `data-${seq++}`);
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, dataDir, projectsDir: emptyProjects(), openMinIntervalMs: 0, ...opts });
  try { await fn(s, { allowedRoot, dataDir }); } finally { await s.close(); }
}
const evPost = (s, cwd, o = {}) => raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'tool', agentId: null, agentType: null, text: 'x', toolName: 'Read', toolArg: 'a.md', cwd, ...o }) });
const safe = (t) => { try { return JSON.parse(t); } catch { return null; } };
const get = async (s, p, headers = {}) => { const r = await raw(s.port, p, { headers }); return { status: r.status, json: r.text ? safe(r.text) : null, text: r.text }; };
const OWN = { Cookie: 'mimamori_view=own' };
const prompt = { kind: 'prompt', text: 'p', title: 'p', body: 'p' };

// フロアの SSE / ビルの SSE を読む
async function sse(s, p, headers = {}) {
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${s.port}${p}`, { signal: ac.signal, headers });
  const events = [];
  if (res.status !== 200) return { events, status: res.status, close: () => ac.abort() };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const name = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (name && data) events.push({ name, data: JSON.parse(data), raw: data });
        }
      }
    } catch { /* 閉じた */ }
  })();
  return { events, status: res.status, close: () => ac.abort() };
}

// 画面と同じ Cookie(office_local)をもらう
async function uiCookie(s) {
  const r = await fetch(`http://127.0.0.1:${s.port}/`);
  await r.arrayBuffer();
  return /office_local=[^;]+/.exec(r.headers.get('set-cookie') ?? '')?.[0];
}

test('Claude Code が動くプロジェクトを自動で見つけてフロアにする(同じプロジェクトは1つ。フロア名は架空の初期値)', async () => {
  await withServer(async (s) => {
    const a = proj('client-secret-alpha'); const b = proj('beta-internal');
    assert.equal((await evPost(s, a)).status, 204);
    assert.equal((await evPost(s, path.join(a, 'sub'))).status, 204, 'サブフォルダから来ても同じフロア');
    assert.equal((await evPost(s, b)).status, 204);
    const { json, text } = await get(s, '/building');
    assert.deepEqual(checkBuildingSummary(json), []);
    assert.equal(json.floors.length, 2);
    assert.deepEqual(json.floors.map((f) => f.name).sort(), ['第1開発部', '第2開発部']);
    assert.ok(!/client-secret-alpha|beta-internal|bld-srv|[\\/]work[\\/]/.test(text), 'フォルダ名・パスは標準の表示に出ない');
    assert.equal(json.company, 'ミマモリ・サンプル商事');
    assert.equal(json.bar.floorCount, 2);
    // 自分用の表示でだけ、フロアにフォルダ名が付く(それ以外は同じ)
    const own = (await get(s, '/building', OWN)).json;
    assert.deepEqual(checkBuildingSummary(own, { own: true }), []);
    assert.deepEqual(own.floors.map((f) => f.folderName).sort(), ['beta-internal', 'client-secret-alpha']);
  });
});

test('決められないイベントは捨てる(相対パス 400、読む場所の外の transcript 400、食い違い 409、demo 宛て 404)', async () => {
  await withServer(async (s, { allowedRoot }) => {
    const a = proj('only-a'); const b = proj('only-b');
    assert.equal((await evPost(s, 'relative/dir')).status, 204, '相対パスは階の判定に使わず「フロア不明」へ');
    assert.equal((await evPost(s, undefined)).status, 400, 'cwd も transcript も無い');
    assert.equal((await evPost(s, a, { transcriptPath: path.join(tmp, 'outside', 's.jsonl') })).status, 400);
    assert.equal((await evPost(s, a, { transcriptPath: path.join(allowedRoot, claudeDirName(b), 's.jsonl') })).status, 204, 'cwd(④)は transcript の名前(⑤)より強い。食い違っても cwd の階に入る(設計書 1章)');
    assert.equal((await evPost(s, a, { project: 'demo' })).status, 404, '従来のサンプルには流さない');
    assert.equal((await evPost(s, a, { project: 'demo-1' })).status, 404);
    assert.equal((await evPost(s, a, { project: 'nonexistent' })).status, 404);
    const fl = (await get(s, '/building')).json.floors;
    assert.equal(fl.length, 2, '捨てたイベントでフロアは増えない(増えるのは「フロア不明」と、cwd の階の2つだけ)');
    assert.ok(fl.some((f) => f.name === 'フロア不明'));
    assert.equal((await evPost(s, a, { transcriptPath: path.join(allowedRoot, claudeDirName(a), 's.jsonl') })).status, 204);
  });
});

test('状態の色: 作業中・確認待ち・エラー・休み。確認待ち・エラーだけ alert が付き、並び順は状態で変わらない', async () => {
  await withServer(async (s) => {
    const w = proj('w'); const q = proj('q'); const e = proj('e'); const i = proj('i');
    await evPost(s, i, prompt);
    await evPost(s, i, { kind: 'stop', text: 's' });
    await evPost(s, w, prompt);
    await evPost(s, q, prompt);
    await evPost(s, q, { kind: 'waiting', message: 'needs permission', notifType: 'permission_prompt' });
    await evPost(s, e, prompt);
    await evPost(s, e, { kind: 'waiting', message: 'Tool failed with error', notifType: 'other' });
    await sleep(50);
    const { json } = await get(s, '/building');
    assert.deepEqual(checkBuildingSummary(json), []);
    assert.deepEqual(json.floors.map((f) => f.status).sort(), ['error', 'idle', 'waiting', 'working']);
    const floorOf = (k) => json.floors.find((f) => f.status === k);
    assert.equal(floorOf('working').alert, null);
    assert.equal(floorOf('waiting').alert, 'waiting');
    assert.equal(floorOf('error').alert, 'error');
    assert.equal(floorOf('idle').alert, null);
    assert.equal(floorOf('idle').staff, 0);
    assert.equal(json.bar.waitingCount, 1);
    assert.equal(json.bar.activeFloors, 3);
    // 並び順は状態で入れ替えない(クリックの直前に入れ替わると、別のフロアに入ってしまう)
    const order = json.floors.map((f) => f.key);
    // 次の作業が始まればエラーは解ける。並び順はそのまま
    await evPost(s, e, { kind: 'tool' });
    await sleep(30);
    const after = (await get(s, '/building')).json;
    assert.equal(after.floors.some((f) => f.status === 'error'), false);
    assert.deepEqual(after.floors.map((f) => f.key), order);
  });
});

test('ビルの SSE は1秒に1回までにまとめる(偽の時計と偽のタイマー)', async () => {
  let clock = 1_800_000_000_000;
  const q = new Map(); let id = 0;
  const timers = {
    setTimeout: (fn, ms) => { const h = { id: ++id, fn, at: clock + ms, unref() {} }; q.set(h.id, h); return h; },
    clearTimeout: (h) => { if (h) q.delete(h.id); },
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  };
  const advance = (ms) => { clock += ms; for (const h of [...q.values()]) if (h.at <= clock) { q.delete(h.id); h.fn(); } };
  await withServer(async (s) => {
    const a = proj('clk-a');
    const b = await sse(s, '/building/events');
    await sleep(60);
    assert.equal(b.events.length, 1, '接続直後に1通');
    assert.equal(b.events[0].name, 'building');
    assert.deepEqual(checkBuildingSummary(b.events[0].data), []);
    for (let k = 0; k < 6; k++) await evPost(s, a, { kind: 'tool' });
    await sleep(120);
    const mid = b.events.length;
    assert.ok(mid <= 2, `1秒の間は先頭の1通だけ(${mid}通)`);
    assert.equal(q.size, 1, '残りは1秒後の1回にまとめる予約');
    advance(999);
    await sleep(40);
    assert.equal(b.events.length, mid, '1秒たつ前は増えない');
    advance(1);
    await sleep(80);
    assert.equal(b.events.length, mid + 1, '1秒後にまとめて1通');
    assert.ok(b.events.every((e) => e.raw.length < 1200), '数百バイトの小さな通知');
    b.close();
  }, { now: () => clock, timers });
});

test('フロア同士は混ざらない: フロアの SSE・シェア用 snapshot・ビルに、別フロアの名前・文は出ない', async () => {
  await withServer(async (s) => {
    const a = proj('floor-a'); const b = proj('floor-b');
    await evPost(s, a, { kind: 'prompt', text: 'ALPHA-SECRET 指示', title: 'ALPHA-SECRET', body: 'ALPHA-SECRET' });
    await evPost(s, b, { kind: 'prompt', text: 'BRAVO-SECRET 指示', title: 'BRAVO-SECRET', body: 'BRAVO-SECRET' });
    await evPost(s, a, { kind: 'tool', toolName: 'Edit', toolArg: 'alpha-only.ts', text: 'alpha-only.ts' });
    await sleep(80);
    const keys = (await get(s, '/building')).json.floors.map((f) => f.key);
    assert.equal(keys.length, 2);
    const grab = async (k, headers) => {
      const f1 = await sse(s, `/events?floor=${k}`, headers);
      await sleep(80);
      const share = await get(s, `/share-snapshot?floor=${k}`, headers);
      f1.close();
      return JSON.stringify(f1.events.map((e) => e.data)) + share.text;
    };
    for (const headers of [{}, OWN]) {
      const [x, y] = [await grab(keys[0], headers), await grab(keys[1], headers)];
      assert.ok(!(/ALPHA-SECRET/.test(x) && /BRAVO-SECRET/.test(x)), 'フロアの出力に、別フロアの指示が混ざらない');
      assert.ok(!(/ALPHA-SECRET/.test(y) && /BRAVO-SECRET/.test(y)));
      if (!headers.Cookie) assert.ok(!/SECRET|alpha-only|floor-a|floor-b/.test(x + y), '標準の表示は、どちらの文もフォルダ名も出さない');
    }
    // ビル全体にも文は出ない(自分用の表示でも)
    for (const headers of [{}, OWN]) assert.ok(!/SECRET|alpha-only/.test((await get(s, '/building', headers)).text));
    assert.equal((await raw(s.port, '/events?floor=fl-0000000000')).status, 404, '存在しない鍵は 404');
    // フロアの SSE は、そのフロアの名前だけを title に持つ
    const f0 = await sse(s, `/events?floor=${keys[0]}`);
    await sleep(60);
    assert.match(f0.events[0].data.title, /^第\d開発部$/);
    assert.equal(f0.events[0].data.company, 'ミマモリ・サンプル商事');
    f0.close();
  });
});

test('設定: フロア名・社名は画面の Cookie と同一オリジンが必要。実在の名前は断り、設定はフロアごとに別のファイルへ', async () => {
  await withServer(async (s, { dataDir }) => {
    const a = proj('real-folder-name'); const b = proj('other-one');
    await evPost(s, a); await evPost(s, b);
    const [fa, fb] = (await get(s, '/building')).json.floors.map((f) => f.key);
    const base = `http://127.0.0.1:${s.port}`;
    const post = (p, body, headers = {}) => fetch(`${base}${p}`, { method: 'POST', headers: { ...J, ...headers }, body: JSON.stringify(body) });
    assert.equal((await fetch(`${base}/floor-settings?floor=${fa}`)).status, 403, 'Cookie なしは GET も 403');
    const cookie = await uiCookie(s);
    assert.ok(cookie);
    const same = { Cookie: cookie, Origin: base, 'Sec-Fetch-Site': 'same-origin' };
    const g = await fetch(`${base}/floor-settings?floor=${fa}`, { headers: { Cookie: cookie } });
    assert.equal(g.status, 200);
    const gj = await g.json();
    assert.match(gj.name, /^第\d開発部$/);
    assert.equal(gj.hint, 'スクショやシェア画像に表示されます。実在の名前は入れないでください');
    assert.equal((await (await fetch(`${base}/building-settings`, { headers: { Cookie: cookie } })).json()).hint, 'スクショやシェア画像に表示されます。実在の会社名は入れないでください');
    assert.equal((await post(`/floor-settings?floor=${fa}`, { name: '企画部' }, { Cookie: cookie })).status, 403, 'Origin なし');
    assert.equal((await post(`/floor-settings?floor=${fa}`, { name: '企画部' }, { ...same, Origin: 'http://evil.example' })).status, 403);
    assert.equal((await post(`/floor-settings?floor=${fa}`, { name: '企画部' }, { Origin: base, 'Sec-Fetch-Site': 'same-origin' })).status, 403, 'Cookie なし');
    const bad = await post(`/floor-settings?floor=${fa}`, { name: 'real-folder-name 部' }, same);
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'real-name');
    const empty = await post(`/floor-settings?floor=${fa}`, { name: '' }, same); // 空は「付けた名前を外す」(架空の名前に戻る)
    assert.equal(empty.status, 200);
    assert.match((await empty.json()).name, /^第\d開発部$/);
    assert.equal((await post(`/floor-settings?floor=${fa}`, { name: '   ' }, same)).status, 400, '空白だけは断る');
    assert.equal((await post('/building-settings', { company: 'x'.repeat(40) }, same)).status, 400);
    const ok = await post(`/floor-settings?floor=${fa}`, { name: '企画部' }, same);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).name, '企画部');
    assert.equal((await post('/building-settings', { company: 'ひまわり商店' }, same)).status, 200);
    const sum = (await get(s, '/building', OWN)).json;
    assert.equal(sum.company, 'ひまわり商店');
    assert.equal(sum.floors.find((f) => f.key === fa).name, '企画部');
    assert.notEqual(sum.floors.find((f) => f.key === fb).name, '企画部', '他のフロアは変わらない');
    const f = await sse(s, `/events?floor=${fa}`);
    await sleep(60);
    assert.match(f.events[0].data.title, /^第\d+開発部$/, '撮影モードのフロア名は架空');
    assert.equal(f.events[0].data.company, 'ミマモリ・サンプル商事', '撮影モードの社名は架空');
    f.close();
    const files = fs.readdirSync(path.join(dataDir, 'floors'));
    assert.equal(files.length, 2, 'フロアごとに別のファイル(1つの project.json を共有しない)');
    // 場所は root の項目にだけ持つ(再起動のあとに階を戻すため。dataDir の中だけ)。ほかの項目(名前・番号・色)にフォルダ名・パスを入れない
    for (const x of files) assert.ok(!/real-folder-name|other-one|[A-Za-z]:[\\/]/.test(JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dataDir, 'floors', x), 'utf8')), root: '' })), '保存ファイルの root 以外にフォルダ名・パスを入れない');
    assert.equal((await post('/floor-settings?floor=nonexistent', { name: '企画部' }, same)).status, 404);
    // 付けた名前を空欄で外すと、ビルの名前も架空の名前に戻る
    assert.equal((await post(`/floor-settings?floor=${fa}`, { name: '' }, same)).status, 200);
    assert.match((await get(s, '/building')).json.floors.find((x) => x.key === fa).name, /^第\d開発部$/);
  });
});

test('日報とタイムラプスの元データ: 偽の時計で1日の稼働が決まり、契約に合う(自分用の表示でも許可リスト版)', async () => {
  let clock = new Date(2026, 11, 1, 9, 5, 0).getTime();
  await withServer(async (s) => {
    const a = proj('daily-a'); const b = proj('daily-b');
    for (let k = 0; k < 6; k++) await evPost(s, a, { kind: 'tool', toolName: 'Edit' });
    await evPost(s, a, { kind: 'tool', toolName: 'Read' });
    await evPost(s, b, { kind: 'tool', toolName: 'Bash' });
    clock = new Date(2026, 11, 1, 13, 40, 0).getTime();
    await evPost(s, b, { kind: 'tool', toolName: 'Grep' });
    await sleep(80);
    for (const headers of [{}, OWN]) {
      const d = (await get(s, '/building/share-snapshot', headers)).json;
      assert.deepEqual(checkBuildingDaily(d), []);
      assert.equal(d.date, '2026-12-01');
      assert.deepEqual([d.toolRuns, d.tools.write, d.tools.read, d.tools.run, d.tools.search, d.activeFloors], [9, 6, 1, 1, 1, 2]);
      assert.equal(d.mvp.toolRuns, 7);
      assert.ok(!/daily-a|daily-b|folderName/.test(JSON.stringify(d)));
      const tl = (await get(s, '/building/timeline', headers)).json;
      assert.deepEqual(checkTimeline(tl), []);
      assert.equal(tl.floors.length, 2);
      assert.ok(tl.floors.some((f) => f.slots[54] === 2), '9:05 のスロット(54)に、ツール実行が5回以上のフロアの濃さ2');
      assert.ok(tl.floors.some((f) => f.slots[82] === 1), '13:40 のスロット(82)に動きあり');
    }
  }, { now: () => clock });
});

test('デモ: 架空の3フロアが同時に動く。実際のイベントは受けず、流し込みはデモの経路だけ', async () => {
  await withServer(async (s) => {
    const { json } = await get(s, '/building');
    assert.deepEqual(json.floors.map((f) => f.key).sort(), ['demo-1', 'demo-2', 'demo-3']);
    assert.deepEqual(json.floors.map((f) => f.name).sort(), ['第1開発部', '第2開発部', '第3開発部']);
    assert.equal((await evPost(s, proj('real'))).status, 404, '実際のイベントはデモに流さない');
    s.demoIngest('demo-1', { ts: Date.now(), kind: 'prompt', text: 'x', title: 'x', body: 'x' });
    s.demoIngest('demo-2', { ts: Date.now(), kind: 'tool', toolName: 'Edit' });
    s.demoIngest('demo-3', { ts: Date.now(), kind: 'tool', toolName: 'Grep' });
    assert.throws(() => s.demoIngest('fl-0000000000', { ts: 1, kind: 'tool' }));
    await sleep(60);
    const j2 = (await get(s, '/building')).json;
    assert.deepEqual(checkBuildingSummary(j2), []);
    assert.equal(j2.bar.activeFloors, 3);
    const r = await raw(s.port, '/demo-event?floor=demo-2', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'tool', toolName: 'Read' }) });
    assert.equal(r.status, 204);
    const bad = await raw(s.port, '/demo-event?floor=demo-2', { method: 'POST', headers: { ...J, Origin: 'http://evil.example' }, body: '{}' });
    assert.equal(bad.status, 403);
    const f = await sse(s, '/events?floor=demo-1');
    await sleep(60);
    assert.equal(f.events[0].data.title, '第1開発部');
    f.close();
  }, { demo: true });
});

test('デモ: 動きに応じてトークン量と金額の目安が増え続け(次の指示でも減らない)、利用枠は全フロア同じ値', async () => {
  await withServer(async (s) => {
    const tok = async () => (await get(s, '/building', OWN)).json.bar; // 金額は自分用の表示だけ(撮影・スマホは null)
    assert.equal((await get(s, '/building')).json.bar.jpy, null, '撮影モードには金額を出さない');
    assert.equal((await tok()).tokensTotal, 0);
    s.demoIngest('demo-1', { ts: Date.now(), kind: 'tool', toolName: 'Edit' });
    await sleep(40);
    const a = await tok();
    assert.ok(a.tokensTotal > 0, 'トークン量が増える');
    assert.ok(a.jpy > 0 && a.usd > 0, '金額の目安も増える');
    s.demoIngest('demo-2', { ts: Date.now(), kind: 'tool', toolName: 'Read' });
    s.demoIngest('demo-1', { ts: Date.now(), kind: 'prompt', text: 'x', title: 'x', body: 'x' }); // 新しいターンでも積み上げが消えない
    await sleep(40);
    const b = await tok();
    assert.ok(b.tokensTotal > a.tokensTotal);
    // 利用枠を送るのは demo-1 だけ。フロアの中の画面(demo-2・demo-3)にも同じ値が出る
    s.demoIngest('demo-1', { ts: Date.now(), kind: 'quota', text: '', fiveHour: { pct: 51, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, sevenDay: { pct: 12, resetsAt: Math.floor(Date.now() / 1000) + 90000 } });
    await sleep(40);
    const top = (await tok()).quota;
    assert.equal(top.fiveHour.pct, 51);
    for (const k of ['demo-1', 'demo-2', 'demo-3']) {
      const snap = (await get(s, `/share-snapshot?floor=${k}`)).json;
      assert.equal(snap.quota?.fiveHour?.pct, 51, `${k} の利用枠が上の帯と同じ`);
    }
  }, { demo: true });
});

test('デモ: /projects は隠したサンプルを返さず、/building のフロア数と一致する', async () => {
  await withServer(async (s) => {
    const pr = (await get(s, '/projects')).json;
    const b = (await get(s, '/building')).json;
    assert.equal(pr.length, 3);
    assert.equal(pr.length, b.floors.length);
  }, { demo: true });
});

// 窓の明かりの動画用: デモのときだけ、架空の1日分(朝に点き、昼過ぎが最大、夜に消える)を足す
test('デモ: /building/timeline は架空の1日で光り、朝・昼・夜で強さが変わる。毎回同じ', async () => {
  await withServer(async (s) => {
    const tl = (await get(s, '/building/timeline')).json;
    assert.deepEqual(checkTimeline(tl), []);
    assert.equal(tl.floors.length, 3);
    for (const f of tl.floors) {
      assert.ok(f.slots.filter((v) => v > 0).length >= 40, `${f.key}: 144枠のうち光る枠が十分ある`);
      assert.ok(f.slots.slice(0, 44).every((v) => v === 0), `${f.key}: 朝8時前は消えている`);
      assert.ok(f.slots.slice(136).every((v) => v === 0), `${f.key}: 深夜は消えている`);
    }
    const lit = (f, a, b) => f.slots.slice(a, b).filter((v) => v > 0).length;
    const sum = (f, a, b) => f.slots.slice(a, b).reduce((x, y) => x + y, 0);
    for (const f of tl.floors) {
      assert.ok(lit(f, 48, 60) > 0, `${f.key}: 8時台〜に点き始める`);
      assert.ok(sum(f, 78, 96) > sum(f, 48, 66) && sum(f, 78, 96) > sum(f, 114, 132), `${f.key}: 昼過ぎがいちばん明るい`);
    }
    assert.ok(tl.floors.some((f) => f.slots.includes(3)), '昼過ぎに確認待ち(3)が少し入る');
    assert.notDeepEqual(tl.floors[0].slots, tl.floors[1].slots, 'フロアごとにずらす');
    assert.deepEqual((await get(s, '/building/timeline')).json.floors, tl.floors, '毎回同じ');
  }, { demo: true });
});

test('デモ: 実際の(デモの)イベントで埋まった枠は、架空の値より優先する', async () => {
  const clock = new Date(2026, 11, 1, 3, 5).getTime(); // 3:05(スロット18)。架空の1日は 8 時前は 0
  await withServer(async (s) => {
    s.demoIngest('demo-1', { ts: clock, kind: 'tool', toolName: 'Edit' });
    await sleep(60);
    const tl = (await get(s, '/building/timeline')).json;
    assert.equal(tl.floors.find((f) => f.key === 'demo-1').slots[18], 1);
  }, { demo: true, now: () => clock });
});

test('ふつうの起動: 架空の1日は入らない(何も動いていなければ全部 0)', async () => {
  await withServer(async (s) => {
    const tl = (await get(s, '/building/timeline')).json;
    assert.ok(tl.floors.every((f) => f.slots.every((v) => v === 0)));
  });
  const { demoDaySlots, createDailyTracker } = await import('../lib/building.mjs');
  const t = createDailyTracker();
  assert.ok(t.timeline([{ id: 'a', key: 'fl-a', name: 'a' }]).floors[0].slots.every((v) => v === 0));
  assert.ok(demoDaySlots(0).some((v) => v > 0), '部品そのものは値を作れるが、demoFill なしでは使われない');
});

test('フロアの色: 許可した id と空文字だけ受け、許可外は 400。/building に id だけ付き、未設定は省略。遠隔でも id 以外は出ない', async () => {
  await withServer(async (s) => {
    const a = proj('color-a'); const b = proj('color-b');
    await evPost(s, a); await evPost(s, b);
    const [fa, fb] = (await get(s, '/building')).json.floors.map((f) => f.key);
    const base = `http://127.0.0.1:${s.port}`;
    const cookie = await uiCookie(s);
    const same = { ...J, Cookie: cookie, Origin: base, 'Sec-Fetch-Site': 'same-origin' };
    const post = (floor, body) => fetch(`${base}/floor-settings?floor=${floor}`, { method: 'POST', headers: same, body: JSON.stringify(body) });
    assert.ok(!('color' in (await get(s, '/building')).json.floors[0]), '未設定は省略');
    for (const bad of ['red', '#ff0000', 'Mint', 5, null, 'mint '])
      assert.equal((await post(fa, { color: bad })).status, 400, `許可外 ${JSON.stringify(bad)}`);
    const ok = await post(fa, { color: 'sakura' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).color, 'sakura');
    assert.equal((await (await fetch(`${base}/floor-settings?floor=${fa}`, { headers: { Cookie: cookie } })).json()).color, 'sakura');
    const sum = (await get(s, '/building')).json;
    assert.deepEqual(checkBuildingSummary(sum), []);
    assert.equal(sum.floors.find((f) => f.key === fa).color, 'sakura');
    assert.ok(!('color' in sum.floors.find((f) => f.key === fb)), '他のフロアは変わらない');
    assert.equal((await post(fa, { name: '企画部' })).status, 200);
    assert.equal((await get(s, '/building')).json.floors.find((f) => f.key === fa).color, 'sakura', '名前を変えても色は残る');
    assert.equal((await post(fa, { color: '' })).status, 200, '空文字=おまかせ');
    assert.ok(!('color' in (await get(s, '/building')).json.floors.find((f) => f.key === fa)));
    await post(fa, { color: 'mint' });
    const std = (await get(s, '/building')).json; // 標準の表示(自分用の Cookie なし)でも id は出る
    assert.equal(std.floors.find((f) => f.key === fa).color, 'mint');
    assert.deepEqual(Object.keys(std.floors.find((f) => f.key === fa)).sort(), ['alert', 'alertCount', 'color', 'idleSec', 'key', 'name', 'staff', 'status']);
  });
});
