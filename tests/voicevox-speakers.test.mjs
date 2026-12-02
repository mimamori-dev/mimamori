import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../office-server.mjs';
import { createTts } from '../lib/tts.mjs';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-spk-'));
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

// 偽のエンジン: /speakers だけ答える(変な値も混ぜる)
const SPEAKERS = [
  { name: 'ずんだもん', styles: [{ name: 'ノーマル', id: 3 }, { name: 'あまあま', id: 1 }, { name: '範囲外', id: 123456 }, { name: 5, id: 4 }] },
  { name: '玄野武宏', styles: [{ name: 'ノーマル', id: 11 }] },
  { name: '空', styles: [] }, // スタイルが無い話者は出さない
  { name: 'x'.repeat(100), styles: [{ name: 'y'.repeat(100), id: 7 }] }, // 長い名前は切る
  null,
];

test('tts.speakers: 名前とスタイルの一覧だけを返す(範囲外の id・型の違う値・スタイルの無い話者は除く。長さは切る)', async () => {
  const eng = http.createServer((q, r) => { if (q.url === '/speakers') r.end(JSON.stringify(SPEAKERS)); else { r.writeHead(404); r.end(); } });
  const port = await listen(eng);
  try {
    const list = await createTts({ baseUrl: `http://127.0.0.1:${port}` }).speakers();
    assert.deepEqual(list.map((s) => s.name.length === 40 ? 'long' : s.name), ['ずんだもん', '玄野武宏', 'long']);
    assert.deepEqual(list[0].styles, [{ name: 'ノーマル', id: 3 }, { name: 'あまあま', id: 1 }]);
    assert.equal(list[2].name.length, 40);
    assert.equal(list[2].styles[0].name.length, 40);
  } finally { await new Promise((r) => eng.close(r)); }
});

test('GET /voicevox/speakers: 画面(同一オリジン)だけ。エンジンが無ければ 503、他サイトは 403', async () => {
  const eng = http.createServer((q, r) => r.end(JSON.stringify(SPEAKERS)));
  const port = await listen(eng);
  const dataDir = mk();
  const opts = (url) => ({ port: 0, rootsFile: null, voicevoxUrl: url, snsFile: path.join(dataDir, 's.json'), estimatesFile: path.join(dataDir, 'e.jsonl'), voicevoxLauncher: { status: async () => ({}), start: async () => ({}), stop: async () => ({}), dispose() {} } });
  try {
    const s = await startServer(opts(`http://127.0.0.1:${port}`));
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/voicevox/speakers`);
      assert.equal(r.status, 200);
      assert.deepEqual((await r.json()).speakers.map((x) => x.name.length === 40 ? 'long' : x.name), ['ずんだもん', '玄野武宏', 'long']);
      assert.equal((await fetch(`http://127.0.0.1:${s.port}/voicevox/speakers`, { headers: { Origin: 'http://evil.example' } })).status, 403);
      assert.equal((await fetch(`http://127.0.0.1:${s.port}/voicevox/speakers`, { method: 'POST' })).status, 405);
    } finally { await s.close(); }
    await new Promise((r) => eng.close(r)); // エンジンが止まった状態
    const s2 = await startServer(opts(`http://127.0.0.1:${port}`));
    try { assert.equal((await fetch(`http://127.0.0.1:${s2.port}/voicevox/speakers`)).status, 503); } finally { await s2.close(); }
  } finally { try { eng.close(); } catch { /* 閉じ済み */ } fs.rmSync(dataDir, { recursive: true, force: true }); }
});
