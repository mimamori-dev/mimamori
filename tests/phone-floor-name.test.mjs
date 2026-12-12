import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';

// スマホ(遠隔)のフロア名。既定は第N。dataDir の remote-setting.json に "phoneFolderNames": true と書いて再起動したときだけ、
// スマホに安全なフォルダ名(末尾名だけ)を出す。撮影・標準・シェア画像は常に第N
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-name-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const OWN = { Cookie: 'mimamori_view=own' };
const TOKEN = 'test-token-0123456789abcdef'; // 架空の合言葉
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safe = (t) => { try { return JSON.parse(t); } catch { return null; } };
const mkProject = (name) => { const d = path.join(tmp, 'work', name); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const sse = (port, p, headers) => new Promise((resolve) => {
  let buf = '';
  const req = http.get({ host: '127.0.0.1', port, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => { res.setEncoding('utf8'); res.on('data', (c) => { buf += c; }); res.on('error', () => {}); });
  req.on('error', () => {});
  setTimeout(() => { req.destroy(); resolve(buf); }, 300);
});

async function run(setting, fn) {
  const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
  const dataDir = path.join(dir, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  if (setting !== undefined) fs.writeFileSync(path.join(dataDir, 'remote-setting.json'), JSON.stringify(setting));
  const allowedRoot = path.join(dir, 'claude'); fs.mkdirSync(allowedRoot, { recursive: true });
  const projectsDir = path.join(dir, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  const s = await startTestServer({ port: 0, strictFloors: true, remoteAllowed: true, allowedRoot, projectsDir, dataDir, openMinIntervalMs: 0 });
  try {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const names = ['phone-app', 'taro-private', 'x'.repeat(30)];
    for (const n of names) await raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'prompt', text: 'はじめます', cwd: mkProject(n) }) });
    await sleep(100);
    await fn(s, dir);
  } finally { await s.close(); }
}

const phone = (s, p) => raw(s.remotePort(), p, { headers: { Cookie: `office_key=${TOKEN}` } });
const namesOf = (b) => b.floors.map((f) => f.name);

test('既定(オフ): スマホも第N。フォルダ名は届かない', { timeout: 60_000 }, async () => {
  await run(undefined, async (s) => {
    const b = safe((await phone(s, '/building')).text);
    assert.equal(b.floors.length, 3);
    assert.ok(namesOf(b).every((n) => /^第\d+開発部$/.test(n)), namesOf(b).join());
    assert.ok(b.floors.every((f) => !('folderName' in f)));
  });
});

test('オン: スマホに安全なフォルダ名。長すぎる名前は第N。撮影・標準・シェア画像には出ない。自分用は従来どおり', { timeout: 60_000 }, async () => {
  await run({ enabled: false, phoneFolderNames: true }, async (s) => {
    const names = namesOf(safe((await phone(s, '/building')).text));
    assert.ok(names.includes('phone-app'), names.join());
    assert.ok(names.includes('taro-private') || names.some((n) => /^第\d+開発部$/.test(n)));
    assert.ok(!names.some((n) => n.includes('xxxxxxxx')), '長すぎる名前は出さない');
    assert.equal(names.filter((n) => /^第\d+開発部$/.test(n)).length >= 1, true);
    assert.ok(safe((await phone(s, '/building')).text).floors.every((f) => !('folderName' in f)), 'folderName の項目は付けない');
    // スマホのフロアの snapshot の title
    const floors = safe((await phone(s, '/building')).text).floors;
    const phoneFloor = floors.find((f) => f.name === 'phone-app');
    const ev = await sse(s.remotePort(), `/events?floor=${encodeURIComponent(phoneFloor.key)}`, { Cookie: `office_key=${TOKEN}` });
    assert.match(ev, /"title":"phone-app"/);
    // 撮影・標準(PC のローカルの標準の表示)
    const std = await raw(s.port, '/building');
    assert.ok(!std.text.includes('phone-app'), '標準・撮影に出ない');
    assert.ok(safe(std.text).floors.every((f) => /^第\d+開発部$/.test(f.name)));
    const stdSse = await sse(s.port, '/building/events', {});
    assert.ok(!stdSse.includes('phone-app'));
    const stdFloor = await sse(s.port, `/events?floor=${encodeURIComponent(phoneFloor.key)}`, {});
    assert.ok(!stdFloor.includes('phone-app'), '標準のフロアの snapshot にも出ない');
    const daily = (await phone(s, '/building/share-snapshot')).text;
    assert.ok(!daily.includes('phone-app'), 'シェア画像の元データは第N');
    assert.ok((await raw(s.port, '/building/share-snapshot')).text.indexOf('phone-app') < 0);
    // 自分用は従来どおりフォルダ名
    assert.ok(namesOf(safe((await raw(s.port, '/building', { headers: OWN })).text)).includes('phone-app'));
  });
});

test('オンでも、ユーザー名を含むフォルダは第N(付けた名前の優先は floor-registry.test.mjs)', { timeout: 60_000 }, async () => {
  const user = (() => { try { return os.userInfo().username; } catch { return ''; } })();
  if (user.length >= 3) {
    const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
    const dataDir = path.join(dir, 'data'); fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'remote-setting.json'), JSON.stringify({ phoneFolderNames: true }));
    const allowedRoot = path.join(dir, 'claude'); fs.mkdirSync(allowedRoot, { recursive: true });
    const s = await startTestServer({ port: 0, strictFloors: true, allowedRoot, projectsDir: path.join(dir, 'projects'), dataDir, remoteAllowed: true });
    try {
      await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 });
      await raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'prompt', text: 'x', cwd: mkProject(`work-${user}-docs`) }) });
      const b = safe((await phone(s, '/building')).text);
      assert.ok(!JSON.stringify(b).toLowerCase().includes(user.toLowerCase()));
      assert.match(b.floors[0].name, /^第\d+開発部$/);
    } finally { await s.close(); }
  }
});

test('遠隔のボタンで有効・無効を切り替えても、手で書いた phoneFolderNames を消さない', { timeout: 60_000 }, async () => {
  await run({ enabled: true, phoneFolderNames: true }, async (s, dir) => {
    const r = await fetch(`http://127.0.0.1:${s.port}/remote/disable`, { method: 'POST', headers: { ...OWN, Origin: `http://127.0.0.1:${s.port}` } });
    assert.equal(r.status, 200);
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'remote-setting.json'), 'utf8'));
    assert.equal(j.enabled, false, '切り替えが保存された(対照)');
    assert.equal(j.phoneFolderNames, true);
  });
});
