// 遠隔の合言葉の値そのもの(「合言葉」の語が付かない文に混ざったとき)を、自分用の表示でも伏せる。値はすべて架空
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import { redactText, MASK } from '../lib/redact.mjs';

process.env.OFFICE_REMOTE = '1';
const TOKEN = 'FAKEPASS-aikotoba-ZZsecret-0001';
const base = { agentId: null, agentType: null, transcriptPath: null, agentTranscriptPath: null };
const post = (port, ev) => raw(port, '/event', { method: 'POST', headers: { ...OWN, 'Content-Type': 'application/json' }, body: JSON.stringify(ev) });

test('redactText: secretValues の値は前置きの語が無くても伏せる(短すぎる値は対象にしない)', () => {
  assert.equal(redactText(`共有は ${TOKEN} です`, { secretValues: [TOKEN] }), `共有は ${MASK} です`);
  assert.equal(redactText(`x${TOKEN}y`, { secretValues: [TOKEN] }).includes(TOKEN), false);
  assert.equal(redactText('abc', { secretValues: ['abc'] }), 'abc');
});

test('自分用の表示の snapshot(部長の発言・活動ログ)に、遠隔の合言葉の値が出ない', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    await post(s.port, { ...base, ts: 1, kind: 'say', text: `スマホでは ${TOKEN} を入れてください` });
    await post(s.port, { ...base, ts: 2, kind: 'prompt', text: `メモ ${TOKEN}`, title: 'メモ', body: `メモ ${TOKEN}` });
    const sse = await openSse(s, { headers: OWN });
    const snap = JSON.stringify(await sse.snapshot());
    sse.close();
    assert.ok(snap.includes('スマホでは'), '自分用の表示には発言の文そのものは出る');
    assert.equal(snap.includes(TOKEN), false);
    assert.equal(snap.includes('ZZsecret'), false);
  } finally { await s.close(); }
});
