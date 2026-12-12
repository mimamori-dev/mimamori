import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import { createInbox, QUEUE_MAX } from '../lib/inbox.mjs';

// 指示のキューをファイルに保存し、待ち受けが止まっていても受け付ける(0.3.5)
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-inbox-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
let seq = 0;
const newData = () => path.join(base, `d${seq++}`);

const start = (data) => startTestServer({ port: 0, allowedRoot: base, snsFile: path.join(data, 'sns-queue.json') });
const postI = (s, text) => raw(s.port, '/instruction', { method: 'POST', headers: { ...J, ...OWN }, body: JSON.stringify({ text }) });
const next = (s, q = '') => raw(s.port, `/instruction/next?wait=0.05${q}`, { headers: OWN });
const inboxOf = async (s, headers = OWN) => { const c = await openSse(s, { headers }); try { return (await c.snapshot()).inbox; } finally { c.close(); } };
const files = (data) => { const d = path.join(data, 'inbox'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => path.join(d, f)) : []; };

test('待ち受けが無い時に受け付けてためる。画面向けの状態は pending と listening(自分用・標準)', async () => {
  const data = newData();
  const s = await start(data);
  try {
    assert.equal((await postI(s, 'ためる1')).status, 202);
    assert.equal((await postI(s, 'ためる2')).status, 202);
    for (const h of [OWN, {}]) {
      const i = await inboxOf(s, h);
      assert.equal(i.pending, 2);
      assert.equal(i.listening, false);
    }
    assert.ok(!JSON.stringify(await inboxOf(s, {})).includes('ためる'), '標準の表示に指示の中身を出さない');
  } finally { await s.close(); }
});

test('再起動後も残り、戻ったら受付順に渡す。渡し終えると二度と出ない', async () => {
  const data = newData();
  let s = await start(data);
  await postI(s, '一番目'); await postI(s, '二番目');
  await s.close();
  assert.equal(files(data).length, 1);
  s = await start(data);
  try {
    assert.equal((await inboxOf(s)).pending, 2);
    const a = JSON.parse((await next(s)).text);
    const b = JSON.parse((await next(s)).text);
    assert.deepEqual([a.text, b.text], ['一番目', '二番目']);
    assert.equal((await next(s)).status, 204);
    assert.equal(JSON.parse(fs.readFileSync(files(data)[0], 'utf8')).items.length, 0, '渡し終えたらファイルからも消える');
  } finally { await s.close(); }
  s = await start(data);
  try { assert.equal((await inboxOf(s)).pending, 0); assert.equal((await next(s)).status, 204); } finally { await s.close(); }
});

test('二重に渡さない: ack で確認済みにしても、同じ id は再び出ない。未確認(切断)は戻って同じ id で渡る', async () => {
  const data = newData();
  const s = await start(data);
  try {
    await postI(s, '一回だけ');
    const got = JSON.parse((await next(s)).text);
    assert.equal((await next(s, `&ack=${got.id}`)).status, 204); // 確認は何度送っても同じ
    assert.equal((await next(s, `&ack=${got.id}`)).status, 204);
  } finally { await s.close(); }
  // 途中で切れた(ファイルに渡し中のまま残った)指示は、再起動後に同じ id でもう一度渡る
  const d2 = newData();
  const ibx = createInbox({ file: path.join(d2, 'x.json') });
  const id = ibx.enqueue('途中');
  const ibx2 = createInbox({ file: path.join(d2, 'x.json') });
  assert.equal(ibx2.pending(), 1);
  assert.equal(ibx2.enqueue('途中', null, null, null, id), id); // 同じ id は二重に入らない
  assert.equal(ibx2.pending(), 1);
  const fake = (() => { const r = new EventEmitter(); r.destroyed = false; r.writableEnded = false; return r; })();
  let delivered = null;
  ibx2.listen(fake, 1, { deliver: (it) => { delivered = it; }, timeout() {} });
  assert.equal(delivered.id, id);
  assert.equal(ibx2.pending(), 0);
  assert.equal(ibx2.confirm(id), true);
  assert.equal(ibx2.confirm(id), false);
  assert.equal(ibx2.enqueue('また', null, null, null, id), id);
  assert.equal(ibx2.pending(), 0, '確認済みの id は入れ直さない');
});

test('壊れたファイル・不正な項目があっても起動でき、受け付けられる', async () => {
  const data = newData();
  let s = await start(data);
  await postI(s, 'x');
  await s.close();
  const f = files(data)[0];
  fs.writeFileSync(f, '{こわれた');
  s = await start(data);
  try {
    assert.equal((await inboxOf(s)).pending, 0);
    assert.equal((await postI(s, '壊れた後')).status, 202);
  } finally { await s.close(); }
  fs.writeFileSync(f, JSON.stringify({ v: 1, items: [null, 5, { id: 1, text: 'a' }, { id: 'ok', text: '' }, { id: 'good', text: '残る', ts: 1 }, { id: 'good', text: '重複' }] }));
  s = await start(data);
  try {
    assert.equal((await inboxOf(s)).pending, 1);
    assert.equal(JSON.parse((await next(s)).text).text, '残る');
  } finally { await s.close(); }
});

test('上限: あふれても新しい指示を断らず、いちばん古いものから捨てる', async () => {
  const data = newData();
  const s = await start(data);
  try {
    for (let i = 0; i < QUEUE_MAX + 3; i++) assert.equal((await postI(s, `指示${i}`)).status, 202);
    assert.equal((await inboxOf(s)).pending, QUEUE_MAX);
    assert.equal(JSON.parse((await next(s)).text).text, '指示3'); // 古い3件(0〜2)が落ちた
  } finally { await s.close(); }
});

test('スマホ(遠隔)向けの状態にも pending と listening だけが載り、指示の中身は載らない', async () => {
  process.env.OFFICE_REMOTE = '1';
  const data = newData();
  const s = await start(data);
  try {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: 'test-token-0123456789abcdef', port: 0 }), true);
    await postI(s, '秘密の中身');
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${s.remotePort()}/events`, { headers: { Cookie: 'office_key=test-token-0123456789abcdef' }, signal: ac.signal });
    const reader = res.body.getReader();
    let buf = '';
    while (!/\n\n/.test(buf)) buf += new TextDecoder().decode((await reader.read()).value);
    ac.abort();
    const snap = JSON.parse(/^data: (.*)$/m.exec(buf)[1]);
    assert.equal(snap.inbox.pending, 1);
    assert.equal(snap.inbox.listening, false);
    assert.ok(!buf.includes('秘密の中身'));
  } finally { await s.close(); }
});

test('保存先を自分だけに絞れないときは、ファイルに残す本文を先頭200字に切る', () => {
  const file = path.join(newData(), 'inbox', 'x.json');
  const long = 'あ'.repeat(500);
  const calls = [];
  const ng = createInbox({ file, restrictDir: (d) => { calls.push(d); return false; } });
  ng.enqueue(long); ng.enqueue('二つ目');
  assert.equal(calls.length, 1, '絞る処理は最初の保存で1回だけ');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).items;
  assert.equal([...saved[0].text].length, 200);
  const fileOk = path.join(newData(), 'inbox', 'y.json');
  createInbox({ file: fileOk, restrictDir: () => true }).enqueue(long);
  assert.equal([...JSON.parse(fs.readFileSync(fileOk, 'utf8')).items[0].text].length, 500, '絞れたときは切らない');
});

test('WT-06: ack= を付ける待ち受けは、応答を受け取った直後に切れても指示が失われない(次の待ち受けに同じ id で渡る)。ack が来れば消える', async () => {
  const data = newData();
  const s = await start(data);
  try {
    await postI(s, '直後に落ちる');
    const got = JSON.parse((await next(s, '&ack=')).text);
    // 応答は書き終えたが確認(ack)が来ていない: ファイルにも残る
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(JSON.parse(fs.readFileSync(files(data)[0], 'utf8')).items.length, 1);
    const again = await next(s, '&ack=');
    assert.equal(again.status, 200);
    assert.equal(JSON.parse(again.text).id, got.id);
    assert.equal((await next(s, `&ack=${got.id}`)).status, 204, 'ack が来れば戻さない');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(JSON.parse(fs.readFileSync(files(data)[0], 'utf8')).items.length, 0);
  } finally { await s.close(); }
});

test('WT-06: ack= を付けない待ち受け(古い版)は、従来どおり書き終えたら消える', async () => {
  const data = newData();
  const s = await start(data);
  try {
    await postI(s, '古い待ち受け');
    assert.equal((await next(s)).status, 200);
    assert.equal((await next(s)).status, 204);
  } finally { await s.close(); }
});
