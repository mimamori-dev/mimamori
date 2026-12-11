import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, OWN } from './helpers.mjs';

// 「スマホで見る」ボタン(POST /remote/enable・/remote/disable)と、保存・次回起動からのオン
delete process.env.OFFICE_REMOTE;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-rbtn-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const NOTICE = '同じネットワークの人も URL を知れば見られます。URL を人に見せないでください';

async function boot(dataDir, tokenDir) {
  return startTestServer({ port: 0, allowedRoot: root, dataDir, remoteDir: tokenDir, remoteFindIp: () => '127.0.0.1', remoteListenPort: 0 });
}
const post = (s, p, { headers = {}, origin = `http://127.0.0.1:${s.port}` } = {}) =>
  fetch(`http://127.0.0.1:${s.port}${p}`, { method: 'POST', headers: { ...OWN, ...(origin ? { Origin: origin } : {}), ...headers } });
const snapOf = async (s, headers) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
const dirs = (n) => { const d = fs.mkdtempSync(path.join(root, `${n}-`)); const t = fs.mkdtempSync(path.join(root, `${n}-tok-`)); return [d, t]; };

test('既定はオフ: 自分用は enabled:false で押せる(canToggle)、URL・QR は無い', async () => {
  const [d, t] = dirs('def');
  const s = await boot(d, t);
  try {
    const snap = await snapOf(s, OWN);
    assert.equal(snap.remote.enabled, false);
    assert.equal(snap.remote.canToggle, true);
    assert.ok(!snap.remote.qrSvg);
    assert.equal(s.remotePort(), null);
    assert.equal(fs.existsSync(path.join(d, 'remote-setting.json')), false);
  } finally { await s.close(); }
});

test('POST /remote/enable で有効化: 応答と自分用の snapshot に URL・QR・警告文、設定は 0600 で保存', async () => {
  const [d, t] = dirs('on');
  const s = await boot(d, t);
  try {
    const r = await post(s, '/remote/enable');
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.remote.enabled, true);
    assert.equal(j.remote.notice, NOTICE);
    assert.match(j.remote.url, /^http:\/\/127\.0\.0\.1:\d+\/\?k=[A-Za-z0-9_-]{16,}$/);
    assert.match(j.remote.qrSvg, /^<svg[\s\S]*<\/svg>$/);
    assert.ok(s.remotePort());
    const snap = await snapOf(s, OWN);
    assert.equal(snap.remote.enabled, true);
    assert.equal(snap.remote.notice, NOTICE);
    assert.equal(typeof snap.remote.qrSvg, 'string');
    assert.ok(!('url' in snap.remote), 'SSE の snapshot に URL は載せない(伏せ字で壊れるため)');
    const info = await (await fetch(`http://127.0.0.1:${s.port}/remote-info`, { headers: OWN })).json();
    assert.match(info.url, /\?k=[A-Za-z0-9_-]{16,}$/);
    const f = path.join(d, 'remote-setting.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { enabled: true });
    if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  } finally { await s.close(); }
});

test('保存すると、次の起動から最初からオン(押さなくても URL・QR が出る)', async () => {
  const [d, t] = dirs('next');
  const a = await boot(d, t);
  try { assert.equal((await post(a, '/remote/enable')).status, 200); } finally { await a.close(); }
  const b = await boot(d, t);
  try {
    for (let i = 0; i < 50 && !b.remotePort(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(b.remotePort(), '起動だけで遠隔の口が開く');
    const snap = await snapOf(b, OWN);
    assert.equal(snap.remote.enabled, true);
    assert.equal(typeof snap.remote.qrSvg, 'string');
  } finally { await b.close(); }
});

test('POST /remote/disable でオフに戻り、保存も戻る(次の起動はオフ)', async () => {
  const [d, t] = dirs('off');
  const a = await boot(d, t);
  try {
    await post(a, '/remote/enable');
    const r = await post(a, '/remote/disable');
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.remote.enabled, false);
    assert.equal(j.remote.url, null);
    assert.equal(a.remotePort(), null);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'remote-setting.json'), 'utf8')), { enabled: false });
  } finally { await a.close(); }
  const b = await boot(d, t);
  try {
    assert.equal((await snapOf(b, OWN)).remote.enabled, false);
    assert.equal(b.remotePort(), null);
  } finally { await b.close(); }
});

test('撮影(標準)・スマホでは URL・QR・警告文が出ない(enabled の真偽だけ)', async () => {
  const [d, t] = dirs('hide');
  const s = await boot(d, t);
  try {
    await post(s, '/remote/enable');
    const std = await snapOf(s, {}); // Cookie なし = 標準の表示
    assert.deepEqual(std.remote, { enabled: true });
    const text = JSON.stringify(std);
    assert.ok(!/\?k=|qrSvg|<svg|同じネットワーク/.test(text));
    const phone = await snapOf(s, { Cookie: 'mimamori_view=std' });
    assert.deepEqual(phone.remote, { enabled: true });
    // 実際のスマホ(遠隔の口・合言葉つき)
    const info = JSON.parse(await (await fetch(`http://127.0.0.1:${s.port}/remote-info`, { headers: OWN })).text());
    const k = new URL(info.url).searchParams.get('k');
    const rp = s.remotePort();
    const cookie = `office_key=${k}`;
    const sse = await new Promise((resolve, reject) => {
      const r = http.get({ host: '127.0.0.1', port: rp, path: '/events', headers: { Host: `127.0.0.1:${rp}`, Cookie: cookie } }, (x) => {
        let buf = '';
        x.on('data', (c) => { buf += c; if (buf.includes('\n\n')) { x.destroy(); resolve(buf); } });
      });
      r.on('error', reject);
    });
    const body = JSON.parse(/^data: (.*)$/m.exec(sse)[1]);
    assert.deepEqual(body.remote, { enabled: true });
    assert.ok(!sse.includes(k), '合言葉がスマホ側の snapshot に出ない');
    // /share-snapshot も同じ
    const share = await (await fetch(`http://127.0.0.1:${s.port}/share-snapshot`, { headers: OWN })).text();
    assert.ok(!/\?k=|<svg/.test(share));
  } finally { await s.close(); }
});

test('有効化・無効化は loopback の自分用の画面だけ: 他サイト・Origin なし・Cookie なし・スマホは通らない', async () => {
  const [d, t] = dirs('guard');
  const s = await boot(d, t);
  try {
    assert.equal((await post(s, '/remote/enable', { origin: 'http://evil.example' })).status, 403);
    assert.equal((await post(s, '/remote/enable', { origin: null })).status, 403);
    assert.equal((await post(s, '/remote/enable', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    const noCookie = await fetch(`http://127.0.0.1:${s.port}/remote/enable`, { method: 'POST', headers: { Origin: `http://127.0.0.1:${s.port}` } });
    assert.equal(noCookie.status, 403);
    assert.equal(s.remotePort(), null);
    assert.equal(fs.existsSync(path.join(d, 'remote-setting.json')), false);
    // 有効化したあと、遠隔の口(スマホ)からは合言葉があっても有効化・無効化できない
    assert.equal((await post(s, '/remote/enable')).status, 200);
    const info = await (await fetch(`http://127.0.0.1:${s.port}/remote-info`, { headers: OWN })).json();
    const k = new URL(info.url).searchParams.get('k');
    const rp = s.remotePort();
    for (const p of ['/remote/enable', '/remote/disable']) {
      const st = await new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port: rp, path: p, method: 'POST', headers: { Host: `127.0.0.1:${rp}`, Origin: `http://127.0.0.1:${rp}`, Cookie: `office_key=${k}` } }, (x) => { x.resume(); x.on('end', () => resolve(x.statusCode)); });
        r.on('error', reject); r.end();
      });
      assert.equal(st, 403);
    }
    assert.ok(s.remotePort(), 'スマホからの無効化は効かない');
    // Host を偽っても(DNS rebinding)通らない
    const h = await new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: s.port, path: '/remote/disable', method: 'POST', headers: { Host: 'evil.example', Origin: 'http://evil.example', ...OWN } }, (x) => { x.resume(); x.on('end', () => resolve(x.statusCode)); });
      r.on('error', reject); r.end();
    });
    assert.equal(h, 403);
    assert.ok(s.remotePort());
  } finally { await s.close(); }
});

test('合言葉の置き場(remoteDir)が無い起動では有効にしない(409)', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: root, dataDir: fs.mkdtempSync(path.join(root, 'nodir-')) });
  try {
    const r = await post(s, '/remote/enable');
    assert.equal(r.status, 409);
    assert.equal((await r.json()).ok, false);
  } finally { await s.close(); }
});
