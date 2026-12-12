// 撮影モード(Cookie std・OFFICE_MASK_NAMES=1)では、設定した社名・フロア名を、サーバーが送らない(架空の名前にする)。金額・利用枠・トークン量は従来どおり出る。自分用(own)は実名。
// 社名・フロア名・数字はすべて架空(検索しやすい文字列)。確認はデモのフロア(架空のイベント)で行う
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';
import { DEFAULT_COMPANY } from '../lib/floor-registry.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shoot-mask-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const COMPANY = 'ZQXコーポ撮影検査';
const FLOOR = 'ZQXフロア撮影検査';
const OWN = 'mimamori_view=own';
const STD = 'mimamori_view=std';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safe = (t) => { try { return JSON.parse(t); } catch { return null; } };
let seq = 0;

async function readSse(port, p, headers = {}, ms = 300) {
  const ac = new AbortController();
  let buf = '';
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { signal: ac.signal, headers });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const t = setTimeout(() => ac.abort(), ms);
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); } } catch { /* 打ち切り */ }
  clearTimeout(t);
  return buf;
}

async function setup(fn, opts = {}) {
  const dataDir = path.join(tmp, `data-${seq++}`);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'building.json'), JSON.stringify({ salt: 'shoot-mask-test-salt-0123456789', company: COMPANY }));
  const s = await startTestServer({ port: 0, strictFloors: true, demo: true, dataDir, allowedRoot: path.join(tmp, 'claude'), projectsDir: path.join(tmp, 'projects'), openMinIntervalMs: 0, ...opts });
  try {
    const base = `http://127.0.0.1:${s.port}`;
    const r = await fetch(`${base}/`);
    await r.arrayBuffer();
    const ui = /office_local=[^;]+/.exec(r.headers.get('set-cookie') ?? '')?.[0];
    const named = await fetch(`${base}/floor-settings?floor=demo-1`, { method: 'POST', headers: { ...J, Cookie: ui, Origin: base, 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify({ name: FLOOR }) });
    assert.equal(named.status, 200, 'フロア名を設定できる');
    const t = Date.now();
    s.demoIngest('demo-1', { ts: t, kind: 'tool', toolName: 'Edit' });
    s.demoIngest('demo-1', { ts: t, kind: 'quota', text: '', fiveHour: { pct: 73, resetsAt: Math.floor(t / 1000) + 3600 }, sevenDay: { pct: 41, resetsAt: Math.floor(t / 1000) + 90000 } });
    await sleep(60);
    await fn(s);
  } finally { await s.close(); }
}

// 撮影モードで画面へ出る経路をすべて集める
async function surfaces(s, headers) {
  const out = {};
  out.html = (await raw(s.port, '/', { headers })).text;
  out.building = (await raw(s.port, '/building', { headers })).text;
  out.buildingSse = await readSse(s.port, '/building/events', headers);
  out.floorSse = await readSse(s.port, '/events?floor=demo-1', headers);
  out.floorShare = (await raw(s.port, '/share-snapshot?floor=demo-1', { headers })).text;
  out.dailyShare = (await raw(s.port, '/building/share-snapshot', { headers })).text;
  out.timeline = (await raw(s.port, '/building/timeline', { headers })).text;
  return out;
}
const leaks = (o) => Object.entries(o).flatMap(([k, t]) => [COMPANY, FLOOR].filter((w) => t.includes(w)).map((w) => `${k}:${w}`));

test('撮影モード(Cookie std): 設定した社名・フロア名がどの経路にも出ない。架空の名前になり、利用枠・トークン量は出て、金額は出ない', async () => {
  await setup(async (s) => {
    const o = await surfaces(s, { Cookie: STD });
    assert.deepEqual(leaks(o), []);
    const b = safe(o.building);
    assert.equal(b.company, DEFAULT_COMPANY);
    assert.equal(b.bar.usd, null, '金額は撮影モードに出さない(QT-05)'); assert.equal(b.bar.jpy, null);
    assert.equal(b.bar.quota.fiveHour.pct, 73, '利用枠も出る');
    assert.ok(b.bar.tokensTotal > 0, 'トークン量も出る');
    assert.ok(b.floors.every((f) => /^第\d+開発部$/.test(f.name)));
    assert.match(o.buildingSse, new RegExp(DEFAULT_COMPANY));
    const snap = safe(/event: snapshot\ndata: (.*)\n/.exec(o.floorSse)[1]);
    assert.equal(snap.company, DEFAULT_COMPANY);
    assert.match(snap.title, /^第\d+開発部$/);
    assert.equal(snap.quota.fiveHour.pct, 73);
    assert.equal(snap.usage.usd, null); assert.equal(snap.usage.jpy, null);
    const share = safe(o.floorShare);
    assert.equal(share.company, DEFAULT_COMPANY);
    assert.match(share.title, /^第\d+開発部$/);
    assert.equal(safe(o.dailyShare).company, DEFAULT_COMPANY);
    assert.ok(safe(o.timeline).floors.every((f) => /^第\d+開発部$/.test(f.name)));
  });
});

test('撮影モード: Cookie なし・他サイトの Origin 付きの own でも同じ(伏せたまま)', async () => {
  await setup(async (s) => {
    for (const headers of [{}, { Cookie: OWN, 'Sec-Fetch-Site': 'cross-site' }]) {
      const o = await surfaces(s, headers);
      assert.deepEqual(leaks(o), [], JSON.stringify(headers));
    }
  });
});

test('自分用(own): 設定した社名・フロア名が出る(金額・利用枠も今までどおり)', async () => {
  await setup(async (s) => {
    const o = await surfaces(s, { Cookie: OWN });
    const b = safe(o.building);
    assert.equal(b.company, COMPANY);
    assert.ok(b.floors.some((f) => f.name === FLOOR));
    assert.ok(b.bar.usd > 0 && b.bar.jpy > 0, '金額が出る');
    assert.equal(b.bar.quota.fiveHour.pct, 73);
    assert.ok(o.buildingSse.includes(COMPANY));
    const snap = safe(/event: snapshot\ndata: (.*)\n/.exec(o.floorSse)[1]);
    assert.equal(snap.title, FLOOR); // 左欄の社名はフロアの名簿の社名(従来どおり)で、設定した社名は看板・シェア画像側
    assert.equal(snap.quota.fiveHour.pct, 73);
    assert.ok(snap.usage.usd > 0);
    const share = safe(o.floorShare);
    assert.equal(share.company, COMPANY);
    assert.equal(share.title, FLOOR);
    assert.equal(safe(o.dailyShare).company, COMPANY);
    assert.ok(safe(o.timeline).floors.some((f) => f.name === FLOOR));
  });
});

test('OFFICE_MASK_NAMES=1(maskNames): Cookie が own でも伏せたまま', async () => {
  await setup(async (s) => {
    const o = await surfaces(s, { Cookie: OWN });
    assert.deepEqual(leaks(o), []);
    assert.equal(safe(o.building).company, DEFAULT_COMPANY);
  }, { maskNames: true });
});

test('QT-05: 金額(usd・jpy)は自分用の表示だけ。撮影・スマホの形では null、使用率は出る', async () => {
  const { publicBuilding } = await import('../lib/building-view.mjs');
  const { publicUsage } = await import('../lib/public-view.mjs');
  const b = { usd: 12.3, jpy: 1850, tokensTotal: 5, quota: { fiveHour: { pct: 40, resetsAt: 1 }, sevenDay: { pct: 10, resetsAt: 2 } }, floors: [] };
  assert.equal(publicBuilding(b, { own: true }).bar.jpy, 1850);
  for (const o of [{}, { phone: true }]) {
    const bar = publicBuilding(b, o).bar;
    assert.equal(bar.usd, null); assert.equal(bar.jpy, null); assert.equal(bar.quota.fiveHour.pct, 40);
  }
  const u = publicUsage({ tokens: { total: 9 }, usd: 3, jpy: 450 });
  assert.equal(u.usd, null); assert.equal(u.jpy, null); assert.equal(u.tokens.total, 9);
});
