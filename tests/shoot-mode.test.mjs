// 自分用の表示が既定(この PC で開いたとき)と撮影モード。外へ出すもの(シェア画像・日報・タイムラプス・スマホ)は、どの表示でも標準の表示で、フォルダ名を出さない。
// 値はすべて架空(フォルダは一時フォルダの下)
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.mjs';
import { viewCookie, cookieFor } from '../public/shoot-mode.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shoot-mode-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const OWN = 'mimamori_view=own';
const STD = 'mimamori_view=std';
const FOLDERS = ['view-folder-alpha', 'view-folder-beta'];
const FOLDER_RE = /view-folder-(?:alpha|beta)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safe = (t) => { try { return JSON.parse(t); } catch { return null; } };

const mkProject = (name) => { const d = path.join(tmp, 'work', name); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };

// 応答の見出し(Set-Cookie)も見る
const req = (port, p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (x) => {
    const chunks = [];
    x.on('data', (c) => chunks.push(c));
    x.on('end', () => resolve({ status: x.statusCode, headers: x.headers, text: Buffer.concat(chunks).toString('utf8') }));
  });
  r.on('error', reject);
  r.end(body);
});
async function readSse(port, p, headers = {}, ms = 250) {
  let buf = '';
  const r = http.get({ host: '127.0.0.1', port, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => { res.setEncoding('utf8'); res.on('data', (c) => { buf += c; }); res.on('error', () => {}); });
  r.on('error', () => {});
  await sleep(ms);
  r.destroy();
  return buf;
}

async function setup(fn, opts = {}) {
  const allowedRoot = path.join(tmp, 'claude'); fs.mkdirSync(allowedRoot, { recursive: true });
  const projectsDir = path.join(tmp, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, projectsDir, dataDir: path.join(tmp, `data-${Math.random().toString(36).slice(2)}`), openMinIntervalMs: 0, ...opts });
  try {
    for (const f of FOLDERS) await req(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'say', agentId: null, agentType: null, text: 'TALKX 作業中です', cwd: mkProject(f) }) });
    await fn(s);
  } finally { await s.close(); }
}
const keysOf = async (s) => safe((await req(s.port, '/building')).text).floors.map((f) => f.key);
const setCookies = (r) => [].concat(r.headers['set-cookie'] ?? []);

test('この PC で開くと最初から自分用の表示(Cookie own を付ける)。撮影モード(std)を選んでいれば上書きしない', async () => {
  await setup(async (s) => {
    const first = await req(s.port, '/');
    assert.equal(first.status, 200);
    const own = setCookies(first).find((c) => c.startsWith('mimamori_view='));
    assert.ok(own, '自分用の表示の Cookie が付く');
    assert.match(own, /^mimamori_view=own; Path=\/; Max-Age=\d+; SameSite=Strict$/);
    assert.ok(!/HttpOnly/i.test(own), '画面のボタンで切り替えるので HttpOnly にしない');
    const again = await req(s.port, '/', { headers: { Cookie: STD } });
    assert.ok(!setCookies(again).some((c) => c.startsWith('mimamori_view=')), '撮影モードを選んでいれば上書きしない');
  });
});

test('自分用の表示ではフロア名=フォルダ名。撮影モード・他サイトからの要求・Cookie なしは架空の名前で、フォルダ名を出さない', async () => {
  await setup(async (s) => {
    const keys = await keysOf(s);
    const own = safe((await req(s.port, '/building', { headers: { Cookie: OWN } })).text);
    assert.deepEqual(own.floors.map((f) => f.name).sort(), FOLDERS, '自分用の表示はフォルダ名');
    const ownFloor = await readSse(s.port, `/events?floor=${keys[0]}`, { Cookie: OWN });
    assert.ok(FOLDER_RE.test(ownFloor), '自分用の表示のフロアの見出しもフォルダ名');
    assert.ok(ownFloor.includes('TALKX'), '自分用の表示は中身が出る(対照)');
    const variants = {
      撮影モード: { Cookie: STD },
      'Cookie なし': {},
      '他サイトの Origin': { Cookie: OWN, Origin: 'http://evil.example' },
      '他サイトの Sec-Fetch-Site': { Cookie: OWN, 'Sec-Fetch-Site': 'cross-site' },
      '偽の値': { Cookie: 'mimamori_view=OWN; mimamori_view2=own' },
    };
    for (const [label, headers] of Object.entries(variants)) {
      const b = await req(s.port, '/building', { headers });
      const blob = b.text + await readSse(s.port, '/building/events', headers) + await readSse(s.port, `/events?floor=${keys[0]}`, headers);
      assert.ok(!FOLDER_RE.test(blob), `${label}: フォルダ名が出ている`);
      assert.ok(!blob.includes('TALKX'), `${label}: 中身が出ている`);
      // 他サイトからの /building は断られる(403)ことがある。届いたときは架空の名前
      assert.ok(b.status === 200 || b.status === 403, `${label}: ${b.status}`);
      if (!headers.Origin && !headers['Sec-Fetch-Site']) assert.equal(b.status, 200, `${label}: 届いていない`);
      if (b.status === 200) assert.ok(safe(b.text).floors.every((f) => /^第\d+開発部$/.test(f.name)), `${label}: 架空の名前でない`);
    }
  });
});

test('シェア画像・日報・タイムラプスの元データは、自分用の表示・撮影モードのどちらでもフォルダ名を出さない', async () => {
  await setup(async (s) => {
    const keys = await keysOf(s);
    for (const Cookie of [OWN, STD, '']) {
      const headers = Cookie ? { Cookie } : {};
      const out = [
        (await req(s.port, '/building/share-snapshot', { headers })).text,
        (await req(s.port, '/building/timeline', { headers })).text,
        ...await Promise.all(keys.map(async (k) => (await req(s.port, `/share-snapshot?floor=${k}`, { headers })).text)),
      ];
      for (const t of out) assert.ok(!FOLDER_RE.test(t) && !t.includes('TALKX'), `${Cookie || 'Cookie なし'}: ${t.slice(0, 200)}`);
      assert.match(safe(out[2]).title, /^第\d+開発部$/, 'シェア画像の元データは架空の名前');
      assert.ok(safe(out[1]).floors.every((f) => /^第\d+開発部$/.test(f.name)), 'タイムラプスは架空の名前');
    }
  });
});

test('遠隔(スマホ)は own の Cookie・PC の Origin を付けても標準の表示で、フォルダ名を出さない', { timeout: 60_000 }, async () => {
  await setup(async (s) => {
    const TOKEN = 'test-token-shoot-0123456789'; // 架空の合言葉
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const rp = s.remotePort();
    const keys = await keysOf(s);
    const key = `office_key=${TOKEN}`;
    for (const headers of [{ Cookie: key }, { Cookie: `${key}; ${OWN}` }, { Cookie: `${key}; ${OWN}`, Origin: `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'same-origin' }]) {
      const top = await req(rp, '/', { headers });
      assert.ok(!setCookies(top).some((c) => c.startsWith('mimamori_view=')), '遠隔には自分用の表示の Cookie を付けない');
      const blob = (await req(rp, '/building', { headers })).text + await readSse(rp, '/building/events', headers) + await readSse(rp, `/events?floor=${keys[0]}`, headers);
      assert.ok(blob.includes('第'), `遠隔の応答が届いていない: ${blob.slice(0, 120)}`);
      assert.ok(!FOLDER_RE.test(blob), 'フォルダ名が出ている');
      assert.ok(!blob.includes('TALKX'), '中身が出ている');
    }
  }, { remoteAllowed: true });
});

test('付けた名前は、自分用の表示・自分用のシェア画像・遠隔では出て、撮影モードでは架空の名前になる。フォルダ名そのものは付けられない', { timeout: 60_000 }, async () => {
  await setup(async (s) => {
    const keys = await keysOf(s);
    const base = `http://127.0.0.1:${s.port}`;
    const top = await req(s.port, '/');
    const ui = setCookies(top).map((c) => /^office_local=[^;]+/.exec(c)?.[0]).find(Boolean);
    const same = { ...J, Cookie: ui, Origin: base, 'Sec-Fetch-Site': 'same-origin' };
    const post = (name) => req(s.port, `/floor-settings?floor=${keys[0]}`, { method: 'POST', headers: same, body: JSON.stringify({ name }) });
    assert.equal((await post(FOLDERS[0])).status, 400, '付けた名前は撮影モードにも出るので、フォルダ名は断る');
    assert.equal((await post('企画チーム')).status, 200);
    const nameIn = async (port, p, headers) => safe((await req(port, p, { headers })).text);
    assert.equal((await nameIn(s.port, '/building', { Cookie: OWN })).floors.find((f) => f.key === keys[0]).name, '企画チーム');
    assert.match((await nameIn(s.port, '/building', { Cookie: STD })).floors.find((f) => f.key === keys[0]).name, /^第\d+開発部$/, '撮影モードは付けた名前でなく架空の名前');
    assert.equal((await nameIn(s.port, `/share-snapshot?floor=${keys[0]}`, { Cookie: OWN })).title, '企画チーム');
    assert.ok((await nameIn(s.port, '/building/timeline', { Cookie: OWN })).floors.some((f) => f.name === '企画チーム'));
    const TOKEN = 'test-token-shoot-abcdef012345';
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    assert.ok((await nameIn(s.remotePort(), '/building', { Cookie: `office_key=${TOKEN}` })).floors.some((f) => f.name === '企画チーム'));
  }, { remoteAllowed: true });
});

test('画面の撮影モードの Cookie の読み書き', () => {
  assert.equal(viewCookie('a=1; mimamori_view=own'), 'own');
  assert.equal(viewCookie('mimamori_view=std'), 'std');
  assert.equal(viewCookie('mimamori_view=x'), null);
  assert.equal(viewCookie(''), null);
  assert.equal(cookieFor(true), 'mimamori_view=std; Path=/; Max-Age=31536000; SameSite=Strict');
  assert.equal(cookieFor(false), 'mimamori_view=own; Path=/; Max-Age=31536000; SameSite=Strict');
});
