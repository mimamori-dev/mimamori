import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import { loadSns } from '../lib/sns-store.mjs';

// SNS の欄: 自分用の表示と保存では、投稿文(postText)は元の文のまま(URL・パス・メールも出る)。秘密の値(鍵・トークンなど)だけ伏せる。架空の値で確かめる
process.env.OFFICE_REMOTE = '1';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-snsurl-'));
const root = path.join(base, 'root');
after(() => fs.rmSync(base, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const TOKEN = 'test-token-0123456789abcdef';
const URL1 = 'https://github.com/example-org/example-tool';
const FIXED = '(投稿文は自分用の表示で確認できます)';
const file = path.join(root, 'SNS', 'a.png');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, 'x');
let n = 0;

async function withServer(fn, opts = {}) {
  const snsFile = opts.snsFile ?? path.join(base, `q${n++}`, 'sns-queue.json');
  const s = await startTestServer({ port: 0, allowedRoot: base, treeRoot: root, deliverableGraceMs: 100, openMinIntervalMs: 0, opener: async () => true, snsFile, ...opts });
  try { await fn(s, snsFile); } finally { await s.close(); }
}
const post = (s, p, body) => raw(s.port, p, { method: 'POST', headers: { ...J, ...OWN }, body: JSON.stringify(body) });
const reg = (s, o) => post(s, '/deliverable', { title: 'SNS素材', path: file, ...o });
const snapWith = async (s, headers) => { const sse = await openSse(s, { headers }); try { return await sse.snapshot(); } finally { sse.close(); } };
const ownPost = async (s) => (await snapWith(s, OWN)).deliverables[0].postText;

test('自分用: 投稿文の https の URL はそのまま出る(前後の文字も保たれる)', async () => {
  await withServer(async (s) => {
    const text = `新作です ${URL1} を見てください。\nもう1つ https://example.com/docs/intro.`;
    const r0 = await reg(s, { sns: true, postText: text }); assert.equal(r0.status, 201, r0.text);
    assert.equal(await ownPost(s), text);
  });
});

test('撮影モード(std・Cookie なし・OFFICE_MASK_NAMES=1)では投稿文は固定の文で、URL は出ない', async () => {
  const check = async (s, headers) => {
    const sn = await snapWith(s, headers);
    assert.equal(sn.deliverables[0].postText, FIXED);
    assert.ok(!JSON.stringify(sn).includes('example-org'));
  };
  await withServer(async (s) => {
    await reg(s, { sns: true, postText: URL1 });
    await check(s, { Cookie: 'mimamori_view=std' });
    await check(s, {});
  });
  await withServer(async (s) => {
    await reg(s, { sns: true, postText: URL1 });
    await check(s, OWN);
  }, { maskNames: true });
});

test('遠隔(スマホ)は今までどおり件数だけで、投稿文も URL も出ない', async () => {
  await withServer(async (s) => {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    await reg(s, { sns: true, postText: URL1 });
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${s.remotePort()}/events`, { signal: ac.signal, headers: { Cookie: `office_key=${TOKEN}` } });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let m;
    while (!(m = /event: snapshot\ndata: (.*)\n\n/.exec(buf))) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); }
    ac.abort();
    assert.equal(JSON.parse(m[1]).deliverables, undefined);
    assert.ok(!m[1].includes('example-org'));
  });
});

test('保存ファイルにも URL が残り、読み直したあとも自分用で元の URL が出る', async () => {
  const snsFile = path.join(base, 'persist', 'sns-queue.json');
  await withServer(async (s) => {
    await reg(s, { sns: true, postText: `見て ${URL1}` });
  }, { snsFile });
  assert.ok(fs.readFileSync(snsFile, 'utf8').includes(URL1));
  assert.equal(loadSns(snsFile, loadSnsProject(snsFile))[0].postText, `見て ${URL1}`);
  await withServer(async (s) => {
    assert.equal(await ownPost(s), `見て ${URL1}`);
  }, { snsFile });
});
function loadSnsProject(f) { return Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).projects)[0]; }

// 秘密の値は、本物の形式検査・push 保護に当たらないよう、文字列を連結して作る(中身は架空)
const GHP = ['gh', 'p_', 'A1b2C3d4E5'.repeat(4)].join('');
const SK = ['s', 'k-', 'Zy9x8w7v6u5t4s3r2q1p0o'].join('');
const BEARER = `Bearer ${'Qw3rTy7uIo9pAs5dFg1hJk'}`;
const QTOKEN = ['tok', 'enval', 'ue123456'].join('');
const PASS = ['hun', 'ter2', 'xyz'].join('');

test('自分用: URL(https・http・クエリつき)・ユーザー名入りのパス・メール・プロジェクト名は元のまま出る', async () => {
  await withServer(async (s, snsFile) => {
    const user = os.userInfo().username;
    const text = `${URL1} http://localhost:8080/x https://example.com/a?page=2 C:\\Users\\${user}\\work\\a.txt taro@example.com`;
    assert.ok(text.includes(`C:\\Users\\${user}\\work\\a.txt`) && /C:\\Users\\[^\\]+\\work/.test(text), 'テスト自身: 本当のパスの形になっている');
    assert.equal((await reg(s, { sns: true, postText: text })).status, 201);
    assert.equal(await ownPost(s), text);
    assert.equal(JSON.parse(fs.readFileSync(snsFile, 'utf8')).projects[loadSnsProject(snsFile)][0].postText, text);
  });
});

test('秘密の値(ghp_・sk-・Bearer・?token=・user:pass@・password=)は自分用でも保存でも伏せ字', async () => {
  await withServer(async (s, snsFile) => {
    const text = `ok ${GHP} ${SK} ${BEARER} https://example.com/a?token=${QTOKEN} https://u:${PASS}@example.com/r password=${PASS} 末尾`;
    assert.equal((await reg(s, { sns: true, postText: text })).status, 201);
    const out = await ownPost(s);
    const saved = fs.readFileSync(snsFile, 'utf8');
    for (const w of [GHP, SK, BEARER.slice(7), QTOKEN, PASS]) {
      assert.ok(!out.includes(w) && !saved.includes(w), w.slice(0, 6));
    }
    assert.ok(out.startsWith('ok ') && out.endsWith(' 末尾') && out.includes('https://example.com/a?token='), out);
    // 読み直した後も同じ(伏せ字のまま)
    assert.ok(!loadSns(snsFile, loadSnsProject(snsFile))[0].postText.includes(GHP));
  });
});

test('題・一言の URL と、SNS でない成果物の URL は今までどおり伏せ字', async () => {
  await withServer(async (s) => {
    await reg(s, { sns: true, postText: 'x', title: `題 ${URL1}`, note: `一言 ${URL1}` });
    await reg(s, { note: `メモ ${URL1}`, title: `通常 ${URL1}` });
    const sn = await snapWith(s, OWN);
    const [a, b] = sn.deliverables;
    assert.ok(!a.title.includes('example-org') && !a.note.includes('example-org'), JSON.stringify(a));
    assert.ok(a.title.includes('github.com'));
    assert.ok(!b.title.includes('example-org') && !b.note.includes('example-org') && b.postText === '', JSON.stringify(b));
  });
});

test('足した決まり: code・sid・state・otp・access・refresh・api の値と、Authorization・Cookie・Set-Cookie の値は伏せ、ふつうの URL の値は伏せない', async () => {
  const V = ['va', 'lue', 'Q7x9'].join('');
  const secrets = [
    `https://example.com/cb?code=${V}1`, `https://example.com/a?sid=${V}2`, `https://example.com/a?state=${V}3`, `https://example.com/a?otp=${V}4`,
    `https://example.com/a?access=${V}5`, `https://example.com/a?refresh=${V}6`, `https://example.com/a?api_key=${V}7`, `https://example.com/a#jwt=${V}8`,
    `Authorization: ${['tok', 'en'].join('')} ${V}9`, `Authorization: ${V}10`, `Cookie: sessionx=${V}11; a=b`, `Set-Cookie: ${V}12; Path=/`,
  ];
  const plain = 'https://example.com/docs?page=2&lang=ja';
  await withServer(async (s, snsFile) => {
    for (const t of secrets) assert.equal((await reg(s, { sns: true, postText: `見て ${t}` })).status, 201);
    assert.equal((await reg(s, { sns: true, postText: plain })).status, 201);
    const outs = (await snapWith(s, OWN)).deliverables.map((d) => d.postText);
    const saved = fs.readFileSync(snsFile, 'utf8');
    secrets.forEach((t, i) => { assert.ok(!outs[i].includes(V) && !saved.includes(`${V}${i + 1}`), `自分用・保存に残った: ${t.split(/[=: ]/)[0]}`); });
    assert.equal(outs.at(-1), plain);
    assert.ok(saved.includes(plain));
  });
});
