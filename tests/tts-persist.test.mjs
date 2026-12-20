import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createScope } from '../public/floor-scope.js';

// UX-1/2/3: 読み上げのオン・オフはビル全体で1つ(localStorage)。フロアを変えても、ページを開き直しても残る。
// 音を出せない(自動再生の決まり)ときだけ、再開の案内を出す。
// jsdom は入れない決まりなので、public/speech.js の本物を、軽い偽の画面(最小の要素・window)の上で mountSpeech まで実行して確かめる。
const pubDir = fileURLToPath(new URL('../public/', import.meta.url));
const libRedact = pathToFileURL(path.resolve(pubDir, '..', 'lib', 'redact.mjs')).href;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-persist-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 配信パス(/shared/...・./...)を実ファイルの絶対 URL に直した写しを作って読み込む(本体は変えない)
// 読み込む側(speech.js)が増やす import に追従するよう、public の *.js を全部写す
const patched = fs.readdirSync(pubDir).filter((n) => n.endsWith('.js'));
const rewrite = (src) => src
  .replace(/from '\/shared\/redact\.mjs'/g, `from '${libRedact}'`)
  .replace(/from '\.\/([\w-]+\.js)'/g, (_, f) => `from '${pathToFileURL(path.join(tmp, f)).href}'`);
for (const n of patched) fs.writeFileSync(path.join(tmp, n), rewrite(fs.readFileSync(path.join(pubDir, n), 'utf8')));
const { mountSpeech } = await import(pathToFileURL(path.join(tmp, 'speech.js')).href + '?v=1');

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
// 1つのブラウザ(localStorage は開き直しても残る)を表す
function browser() {
  const store = new Map();
  const fetched = [];
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
  globalThis.location = { search: '' };
  globalThis.fetch = async (u, init) => { fetched.push(String(u) + (String(init?.body ?? '').includes('"text":"あ"') ? '#warm' : '')); // 開いた直後の先の声づくり(UX-4)は、読み上げの数に入れない
  return { ok: false, status: 500, json: async () => ({}), blob: async () => null }; };
  return { store, fetched };
}
// 画面を開く(ページの読み込み1回=1つ)。hasBeenActive=ページ内で操作があったか。autoplay=ブラウザが自動再生を許すか
function openPage({ hasBeenActive, autoplay = false }) {
  const els = Object.fromEntries(IDS.map((i) => [i, fakeEl(i)]));
  const winTarget = new EventTarget();
  const win = Object.assign(winTarget, {
    navigator: { userActivation: { hasBeenActive } },
    AudioContext: class { constructor() { this.state = autoplay ? 'running' : 'suspended'; } close() {} },
    speechSynthesis: { cancel() {}, getVoices: () => [], addEventListener() {}, removeEventListener() {} },
  });
  const doc = { getElementById: (id) => els[id] ?? null, cookie: '', createDocumentFragment: () => ({ append() {} }) };
  return { els, win, doc };
}
// フロアに入る(mountSpeech)。同じページの中で何度でも呼べる。dispose=フロアを出る
function enterFloor(page) {
  const scope = createScope();
  scope.globals = { window: scope.wrap(page.win), document: page.doc, setInterval, setTimeout, requestAnimationFrame: () => 0 };
  mountSpeech(scope);
  return scope;
}
const snap = (...texts) => new CustomEvent('mimamori:snapshot', { detail: { inbox: { canSend: true }, talk: texts.map((t, i) => ({ ts: 100 + i, who: '部長', text: t })), members: [] } });
const sendSnap = (page, ...texts) => page.win.dispatchEvent(snap(...texts));
const tick = () => new Promise((r) => setTimeout(r, 20));
const ttsCalls = (b) => b.fetched.filter((u) => u.includes('/tts') && !u.endsWith('#warm')).length;

test('UX-1: フロアを変えても読み上げのオンが残る(ビル全体で1つの設定)', async () => {
  const b = browser();
  const page = openPage({ hasBeenActive: true });
  const f1 = enterFloor(page);
  page.els['tts-sw'].fire('click'); // 押してオン
  assert.equal(b.store.get('mimamori.tts.on'), '1');
  assert.equal(page.els['tts-state'].textContent, 'ON');
  f1.dispose(); // フロアを変える
  const page2 = { ...page, els: Object.fromEntries(IDS.map((i) => [i, fakeEl(i)])) };
  page2.doc = { getElementById: (id) => page2.els[id] ?? null, cookie: '', createDocumentFragment: () => ({ append() {} }) };
  enterFloor(page2);
  assert.equal(page2.els['tts-state'].textContent, 'ON', '別のフロアでもオンのまま');
  assert.equal(page2.els['tts-sw'].attrs['aria-checked'], 'true');
  assert.equal(page2.els['tts-hint'].hidden, true, '案内は出さない(音が出せるので)');
  // 入った直後の古い発言は読まず、そのあとに増えた発言だけ読む
  sendSnap(page2, '前からあった発言です');
  await tick();
  assert.equal(ttsCalls(b), 0, '入ったときの発言は読まない');
  sendSnap(page2, '前からあった発言です', '新しい発言です');
  await tick();
  assert.ok(ttsCalls(b) >= 1, '新しい発言は読む');
});

test('UX-1: オフにしたら、フロアを変えてもオフのまま', () => {
  browser();
  const page = openPage({ hasBeenActive: true });
  const f1 = enterFloor(page);
  page.els['tts-sw'].fire('click'); page.els['tts-sw'].fire('click');
  assert.equal(globalThis.localStorage.getItem('mimamori.tts.on'), '0');
  f1.dispose();
  const p2 = openPage({ hasBeenActive: true });
  enterFloor(p2);
  assert.equal(p2.els['tts-state'].textContent, 'OFF');
  assert.equal(p2.els['tts-hint'].hidden, true);
});

test('UX-2: 開き直したあと音を出せない(操作なし・自動再生なし)ときだけ案内を出し、1回押すと元の設定で再開する', async () => {
  const b = browser();
  globalThis.localStorage.setItem('mimamori.tts.on', '1');
  const page = openPage({ hasBeenActive: false, autoplay: false });
  enterFloor(page);
  assert.equal(page.els['tts-hint'].hidden, false, '案内が出る');
  assert.equal(page.els['tts-hint'].textContent, '画面のどこかを押すと、読み上げを再開します');
  assert.equal(page.els['tts-state'].textContent, 'ON', '設定は ON のまま');
  sendSnap(page, '古い発言');
  sendSnap(page, '古い発言', '押す前の発言');
  await tick();
  assert.equal(ttsCalls(b), 0, '押すまでは鳴らそうとしない');
  page.win.dispatchEvent(new Event('pointerdown')); // 画面のどこかを1回押す
  assert.equal(page.els['tts-hint'].hidden, true, '押したら案内が消える');
  assert.equal(globalThis.localStorage.getItem('mimamori.tts.on'), '1', '設定は変わらない');
  sendSnap(page, '古い発言', '押す前の発言', '押したあとの発言');
  await tick();
  assert.ok(ttsCalls(b) >= 1, '押したあとの新しい発言は読む');
});

test('UX-2: 音を出せるとき(自動再生が許されている・すでに操作済み)は案内を出さない。オフのときも出さない', () => {
  browser();
  globalThis.localStorage.setItem('mimamori.tts.on', '1');
  const a = openPage({ hasBeenActive: false, autoplay: true });
  enterFloor(a);
  assert.equal(a.els['tts-hint'].hidden, true);
  assert.equal(a.els['tts-state'].textContent, 'ON');
  const c = openPage({ hasBeenActive: true });
  enterFloor(c);
  assert.equal(c.els['tts-hint'].hidden, true);
  globalThis.localStorage.setItem('mimamori.tts.on', '0');
  const d = openPage({ hasBeenActive: false, autoplay: false });
  enterFloor(d);
  assert.equal(d.els['tts-hint'].hidden, true, 'オフなら案内は要らない');
  assert.equal(d.els['tts-state'].textContent, 'OFF');
});
