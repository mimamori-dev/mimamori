import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createScope } from '../public/floor-scope.js';

// UX-4: 1つの発言は必ず1つの声だけで読む(VOICEVOX と ブラウザの声が重ならない)。
// public/speech.js の本物を、偽の画面・偽の Audio・偽の speechSynthesis・偽の時計の上で mountSpeech まで実行して確かめる(tts-persist と同じ流儀)。
const pubDir = fileURLToPath(new URL('../public/', import.meta.url));
const libRedact = pathToFileURL(path.resolve(pubDir, '..', 'lib', 'redact.mjs')).href;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-overlap-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const rewrite = (src) => src
  .replace(/from '\/shared\/redact\.mjs'/g, `from '${libRedact}'`)
  .replace(/from '\.\/([\w-]+\.js)'/g, (_, f) => `from '${pathToFileURL(path.join(tmp, f)).href}'`);
for (const n of fs.readdirSync(pubDir).filter((f) => f.endsWith('.js'))) fs.writeFileSync(path.join(tmp, n), rewrite(fs.readFileSync(path.join(pubDir, n), 'utf8')));
const { mountSpeech } = await import(pathToFileURL(path.join(tmp, 'speech.js')).href + '?v=overlap');

const realFetch = globalThis.fetch;
const IDS = ['tts-sw', 'tts-state', 'tts-credit', 'tts-gear', 'tts-cfg', 'tts-speaker', 'tts-hint', 'tts-fallback', 'tts-vv', 'tts-vv-state', 'tts-vv-on', 'tts-vv-off', 'tts-vv-note'];
function fakeEl(id) {
  const ls = {};
  return {
    id, hidden: id !== 'tts-state' && id !== 'tts-sw', textContent: '', value: '', disabled: false, attrs: {},
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(t, f) { (ls[t] ??= []).push(f); },
    fire(t, e = {}) { for (const f of ls[t] ?? []) f(e); },
    querySelector() { return null; },
  };
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

// 1つの画面を作る。fetchMode: 'pending'(合成の応答を test が手で返す)
function setup({ on = true, speakEnds = true } = {}) {
  const store = new Map(on ? [['mimamori.tts.on', '1']] : []);
  const log = { fetches: [], audios: [], speaks: [], cancels: 0, maxConcurrent: 0 };
  const pendings = [];
  const timers = [];
  let speaking = 0;
  const concurrent = () => log.audios.filter((a) => a.playing).length + speaking;
  const bump = () => { log.maxConcurrent = Math.max(log.maxConcurrent, concurrent()); };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
  globalThis.location = { search: '' };
  // 合成の応答は、test が resolve を呼ぶまで返らない(わざと遅らせる)。abort の信号は無視する(遅れて届く場面を作る)
  globalThis.fetch = (u, init) => {
    const url = String(u);
    let body = null; try { body = JSON.parse(init?.body ?? 'null'); } catch { /* 無視 */ }
    log.fetches.push({ url, text: body?.text });
    if (!url.includes('/tts')) return Promise.resolve({ ok: false, status: 500, json: async () => ({}), blob: async () => null });
    return new Promise((resolve) => { pendings.push({ text: body?.text, deliver: (ok = true) => resolve(ok ? { ok: true, status: 200, blob: async () => new Blob(['RIFFxxxxWAVE']) } : { ok: false, status: 503, blob: async () => null }) }); });
  };
  globalThis.Audio = class {
    constructor() { this.playing = false; this.paused = false; log.audios.push(this); }
    play() { this.playing = true; bump(); return Promise.resolve(); }
    pause() { this.playing = false; this.paused = true; }
    removeAttribute() {}
    end() { this.playing = false; this.onended?.(); }
    fail() { this.onerror?.(new Event('error')); }
  };
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  const ss = {
    cancel() { log.cancels++; speaking = 0; },
    getVoices: () => [{ name: 'Test Ja', lang: 'ja-JP', localService: true }],
    addEventListener() {}, removeEventListener() {},
    speak(u) { log.speaks.push(u.text); speaking++; bump(); u.onstart?.(); if (speakEnds) setImmediate(() => { speaking = Math.max(0, speaking - 1); u.onend?.(); }); },
  };
  const els = Object.fromEntries(IDS.map((i) => [i, fakeEl(i)]));
  const win = Object.assign(new EventTarget(), {
    navigator: { userActivation: { hasBeenActive: true } },
    AudioContext: class { constructor() { this.state = 'running'; } close() {} },
    speechSynthesis: ss,
  });
  const doc = { getElementById: (id) => els[id] ?? null, cookie: '', createDocumentFragment: () => ({ append() {} }) };
  const scope = createScope();
  // 時計は偽物: 30秒(VOICEVOX を待つ上限)は fireTimer(30000) で test が進める
  const fakeSetTimeout = (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); return t; };
  scope.globals = { window: scope.wrap(win), document: doc, setInterval, setTimeout: fakeSetTimeout, requestAnimationFrame: () => 0 };
  mountSpeech(scope);
  const fireTimer = (ms) => { for (const t of timers) if (!t.done && t.ms === ms) { t.done = true; t.fn(); } };
  const send = (...texts) => win.dispatchEvent(new CustomEvent('mimamori:snapshot', { detail: { inbox: { canSend: true }, talk: texts.map((t, i) => ({ ts: 100 + i, who: '部長', text: t })), members: [] } }));
  return { log, pendings, fireTimer, send, els, ss };
}
// 読み上げの対象の発言(ページを開いたときの空の snapshot のあとに増やす)
const prime = async (h) => { h.send(); await flush(); };
const speechFetches = (h) => h.pendings.filter((p) => p.text !== 'あ');

test('UX-4(b): VOICEVOX の声が出始めたら、ブラウザの声を止める(cancel)', async () => {
  const h = setup();
  await prime(h);
  h.send('一つ目の発言です');
  await flush();
  speechFetches(h)[0].deliver(true);
  await flush();
  assert.equal(h.log.audios.length, 1, 'VOICEVOX の声が鳴り始める');
  assert.ok(h.log.cancels >= 1, 'VOICEVOX が鳴り始めるとき、ブラウザの声を止める');
  assert.deepEqual(h.log.speaks, [], 'ブラウザの声は鳴らさない');
});

test('UX-4(a): VOICEVOX を待ちきれずブラウザの声に切り替えたあと、遅れて届いた VOICEVOX の声は捨てる', async () => {
  const h = setup();
  await prime(h);
  h.send('遅れる発言です');
  await flush();
  assert.equal(speechFetches(h).length, 1);
  h.fireTimer(30000); // 待つ上限に来た → ブラウザの声に切り替わる
  await flush();
  assert.deepEqual(h.log.speaks, ['遅れる発言です'], 'ブラウザの声で読み始める');
  speechFetches(h)[0].deliver(true); // 切り替えたあとで VOICEVOX の声が届く
  await flush();
  assert.equal(h.log.audios.filter((a) => a.playing || a.onended).length, 0, '遅れて届いた VOICEVOX の声は鳴らさない');
  assert.equal(h.log.maxConcurrent, 1, '同時に鳴る声は1つだけ');
});

test('UX-4(c): VOICEVOX の声が途中で壊れてブラウザの声に替わるとき、VOICEVOX の再生は先に止める', async () => {
  const h = setup({ speakEnds: false });
  await prime(h);
  h.send('途中で壊れる発言です');
  await flush();
  speechFetches(h)[0].deliver(true);
  await flush();
  const a = h.log.audios[0];
  assert.equal(a.playing, true);
  a.fail(); // 再生の途中でエラー
  await flush();
  assert.deepEqual(h.log.speaks, ['途中で壊れる発言です']);
  assert.equal(a.playing, false, 'ブラウザの声が鳴るとき、VOICEVOX は止まっている');
  assert.equal(h.log.maxConcurrent, 1);
});

test('UX-4(c): 2回目以降の発言も、同時に鳴る声は1つだけ(VOICEVOX が1回目だけ遅れても)', async () => {
  const h = setup();
  await prime(h);
  h.send('一回目');
  await flush();
  h.fireTimer(30000); // 1回目は VOICEVOX が間に合わずブラウザの声
  await flush();
  h.send('一回目', '二回目');
  await flush();
  for (const p of h.pendings) p.deliver(true); // 遅れた分も、二回目の分も届く
  await flush();
  const live = h.log.audios.filter((a) => a.playing);
  assert.ok(h.log.maxConcurrent <= 1, `同時に鳴った声は ${h.log.maxConcurrent} 個`);
  assert.ok(live.length <= 1);
  assert.equal(h.log.speaks.filter((t) => t === '一回目').length, 1, '一回目の発言を VOICEVOX でも読み直さない');
});

test('UX-4(c): ページを開いた直後(読み上げON)に、声づくりを1回先にやっておく。音は出さない', async () => {
  const h = setup({ on: true });
  h.send(); // ページを開いて最初の画面の更新が届く
  await flush();
  const warm = h.pendings.filter((p) => p.text === 'あ');
  assert.equal(warm.length, 1, '開いた直後に短い文を1回だけ合成しておく');
  warm[0].deliver(true);
  await flush();
  assert.equal(h.log.audios.length, 0, '先の声づくりは鳴らさない');
  assert.deepEqual(h.log.speaks, []);
});

test('UX-4: 読み上げがOFFなら、ページを開いても声づくりをしない(何も送らない)', async () => {
  const h = setup({ on: false });
  h.send();
  await flush();
  assert.equal(h.log.fetches.filter((f) => f.url.includes('/tts')).length, 0);
});

test('UX-4: 音量は割れない大きさ(サーバーが VOICEVOX へ渡す volumeScale は 1 未満に抑える)', async () => {
  globalThis.fetch = realFetch; // 他の test の偽の fetch を戻す
  const http = await import('node:http');
  const { createTts } = await import('../lib/tts.mjs');
  let sent = null;
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (u.pathname === '/audio_query') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ volumeScale: 1.0, speedScale: 1 })); }
      else { sent = JSON.parse(Buffer.concat(chunks).toString()); res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(Buffer.from('RIFFxxxxWAVE')); }
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  try {
    await createTts({ baseUrl: `http://127.0.0.1:${mock.address().port}` }).synthesize('こんにちは', 1);
    assert.ok(sent.volumeScale > 0 && sent.volumeScale < 1, `volumeScale=${sent?.volumeScale}`);
    assert.equal(sent.speedScale, 1, '他の値は変えない');
  } finally { mock.closeAllConnections(); mock.close(); }
});
