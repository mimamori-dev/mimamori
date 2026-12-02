import test from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactDeep } from '../lib/redact.mjs';

const idem = (s, o) => { const a = redactText(s, o); assert.equal(redactText(a, o), a); return a; };
const R = String.raw;

test('Users 以外のドライブ(D:\\ など)と UNC のパスを、最後の名前だけにする', () => {
  assert.equal(idem(R`D:\work\secret-proj\main.py を直す`), '(パス)/main.py を直す');
  assert.equal(idem(R`\\srv01\share\a\b.txt を見る`), '(パス)/b.txt を見る');
  assert.equal(idem('file:///D:/x/y.md'), '(パス)/y.md');
  assert.equal(idem('開く(D:\\a\\b.txt)。'), '開く((パス)/b.txt)。');
  const json = idem(JSON.stringify({ p: R`\\srv\sh\f.txt`, q: R`E:\data\z.csv` }));
  assert.ok(!/srv|data|E:/.test(json));
});

test('URL・時刻・コロンを含む普通の文は壊さない', () => {
  assert.equal(idem('http://example.com/a/b'), 'http://example.com/a/b');
  assert.equal(idem('ts:/x と 12:30 と a:b'), 'ts:/x と 12:30 と a:b');
});

test('引用された実行コマンド全文(許可確認の文)は種別だけにする', () => {
  const out = idem('Bashコマンド『git push origin main --force』の実行許可');
  assert.equal(out, 'Bashコマンド『コマンド(git)』の実行許可');
  assert.equal(idem('PowerShellコマンド『curl.exe -s https://example.com/x』の実行許可'), 'PowerShellコマンド『コマンド(curl)』の実行許可');
  assert.equal(idem('コマンド実行: rm -rf ./x'), 'コマンド実行(rm)');
});

test('URL の認証情報(user:pass@)とクエリを伏せる(承認カードのURL)', () => {
  const out = idem('git clone https://user:pw12345@github.example/org/repo.git と https://example.com/a?sig=abcdef&x=1');
  assert.ok(!/pw12345|abcdef|user:/.test(out));
  assert.ok(out.includes('github.example/org/repo.git') && out.includes('https://example.com/a'));
});

test('/event の toolArg: 大文字小文字違い・工具名なしでも、コマンド全文は種別だけ', () => {
  assert.equal(redactDeep({ toolName: 'bash', toolArg: 'git push -f origin main' }).toolArg, 'コマンド(git)');
  assert.equal(redactDeep({ toolName: 'PowerShell', toolArg: 'Remove-Item C:/x -Recurse' }).toolArg, 'コマンド(remove-item)');
  assert.equal(redactDeep({ toolArg: 'npm run build --silent' }).toolArg, 'コマンド(npm)');
  assert.equal(redactDeep({ toolName: 'Read', toolArg: 'my notes.md' }).toolArg, 'my notes.md');
  assert.equal(redactDeep({ toolName: 'Read', toolArg: 'main.py' }).toolArg, 'main.py');
});

// ---- サーバー・画面の出口 ----
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, openSse, raw } from './helpers.mjs';
import { safeText, setBlockedNames } from '../public/report-card.js';

const J = { 'Content-Type': 'application/json' };
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mm-leak3-'));

test('見出し・タブ題・看板: 既定ではフォルダ名を出さない(OFFICE_SHOW_FOLDER 相当で出す)', async () => {
  const d = mk();
  const pick = path.join(d, 'secret-folder-name');
  fs.mkdirSync(pick);
  const off = await startTestServer({ port: 0 });
  const on = await startTestServer({ port: 0, showFolderName: true });
  try {
    for (const s of [off, on]) assert.equal((await raw(s.port, '/project-root', { method: 'POST', headers: J, body: JSON.stringify({ root: pick }) })).status, 200);
    const po = (await (await fetch(`http://127.0.0.1:${off.port}/projects`)).json()).find((p) => p.id === 'demo');
    const pn = (await (await fetch(`http://127.0.0.1:${on.port}/projects`, { headers: { Cookie: 'mimamori_view=own' } })).json()).find((p) => p.id === 'demo'); // 見出しにフォルダ名を出すのは自分用の表示だけ
    assert.ok(!po.titleFromFolder); // 標準の表示はフォルダ名を送らない
    assert.equal(pn.titleFromFolder, true);
    const so = await openSse(off); const sn = await openSse(on);
    try {
      assert.notEqual((await so.snapshot()).company, 'secret-folder-name'); // テーマの会社名か空(フォルダ名そのものは出さない)
    } finally { so.close(); sn.close(); }
  } finally { await off.close(); await on.close(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('maskNames: /browse は使えず、/remote-info は合言葉入りURLを渡さない', async () => {
  process.env.OFFICE_REMOTE = '1';
  const on = await startTestServer({ port: 0, maskNames: true, remoteAllowed: true });
  const off = await startTestServer({ port: 0, remoteAllowed: true });
  try {
    assert.equal((await raw(on.port, '/browse?path=')).status, 403);
    assert.equal((await raw(off.port, '/browse?path=')).status, 200);
    assert.equal(JSON.parse((await raw(on.port, '/remote-info')).text).url, null);
    assert.equal((await raw(on.port, '/remote-info', { headers: { Origin: 'http://evil.example' } })).status, 403);
  } finally { await on.close(); await off.close(); delete process.env.OFFICE_REMOTE; }
});

test('/event の toolArg: 工具名なし・小文字でも、画面へはコマンド全文が出ない', async () => {
  const s = await startTestServer({ port: 0 });
  const sse = await openSse(s);
  try {
    await sse.snapshot();
    const body = { ts: 1, kind: 'tool', agentId: null, agentType: null, text: '', toolName: 'bash', toolArg: 'git push --force https://u:pw99887@example.com/r.git' };
    assert.equal((await raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify(body) })).status, 204);
    const o = await sse.office((d) => d.event.kind === 'tool');
    assert.ok(!/force|pw99887/.test(JSON.stringify(o)), JSON.stringify(o));
  } finally { sse.close(); await s.close(); }
});

test('判断カード header・承認カードのコマンドも、出口で伏せ字を通る(名前マスク時は名前も)', async () => {
  const s = await startTestServer({ port: 0, maskNames: true });
  try {
    const card = { header: String.raw`D:\work\x\a.py`, question: 'https://example.com/a?sig=abcdef123456 で続けますか', options: [{ label: 'はい', description: String.raw`C:\Users\example\p\q.txt` }, { label: 'いいえ', description: '' }] };
    const r = await raw(s.port, '/decision', { method: 'POST', headers: J, body: JSON.stringify(card) });
    assert.equal(r.status, 201, r.text);
    const sse = await openSse(s);
    try {
      const dump = JSON.stringify(await sse.snapshot());
      assert.ok(!/abcdef123456|work|Users/.test(dump), dump);
      assert.ok(dump.includes('選択肢1') && !dump.includes('a.py'), dump); // 標準の表示は判断カードの本文を送らない(決まった文と番号だけ)
    } finally { sse.close(); }
  } finally { await s.close(); }
});

test('日報カードの会社名に、実際のプロジェクト名・フォルダ名は入らない', () => {
  try {
    setBlockedNames(['secret-proj', '短']);
    assert.equal(safeText('Secret-Proj工房', 'AIオフィス'), 'AIオフィス');
    assert.equal(safeText('ひまわり商店', 'AIオフィス'), 'ひまわり商店');
    assert.equal(safeText('短い', 'AIオフィス'), '短い'); // 1文字は対象外
  } finally { setBlockedNames([]); }
});
