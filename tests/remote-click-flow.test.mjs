import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mountRemote, showOutcome, NO_QR_TEXT, WAIT_TAILSCALE } from '../public/remote-ui.js';

// 0.3.5: 「QR と URL を表示」を押しても何も出ない件(原因: Tailscale が動かず QR が無いのに、理由が左の小さな1行だけだった)。
// ボタンのクリックから表示までを、画面に近い偽の DOM で通す。ボタンの id・表示先の要素が実在するかも静的に調べる。
const SVG = '<svg viewBox="0 0 2 2"><rect/></svg>';

class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.hidden = false; this.disabled = false; this.attrs = {}; this.on = {}; this._text = ''; this.parent = null; this.id = ''; this.style = {}; }
  get classList() { const self = this; return { add: (c) => { if (!self.className.split(' ').includes(c)) self.className = `${self.className} ${c}`.trim(); }, remove: (c) => { self.className = self.className.split(' ').filter((x) => x && x !== c).join(' '); }, contains: (c) => self.className.split(' ').includes(c) }; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  append(...n) { for (const x of n) { x.parent = this; this.children.push(x); } }
  replaceChildren(...n) { this.children = []; this._text = ''; this.append(...n); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  async click() { if (this.hidden || this.disabled) throw new Error('押せない状態のボタン'); for (const f of this.on.click ?? []) await f(); }
  // 画面に見えているか(自分と親が hidden でなく、浮かせる欄は open のときだけ)
  get visible() { if (this.hidden) return false; if (this.className.split(' ').includes('ph-secret') && !this.classList.contains('open')) return false; return this.parent ? this.parent.visible : true; }
  find(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) c.find(pred, out); return out; }
}
function setup() {
  const body = new El('body'); const phone = new El('div'); phone.id = 'phone'; body.append(phone);
  const listeners = {}; let timers = [];
  const document = { createElement: (t) => new El(t), getElementById: (id) => (id === 'phone' ? phone : null), body };
  const window = { addEventListener: (t, f) => { (listeners[t] ||= []).push(f); } };
  const setTimeoutFake = (f, ms) => { timers.push({ f, ms }); return timers.length; };
  mountRemote({ globals: { window, document, setTimeout: setTimeoutFake }, onDispose: () => {} });
  const secret = body.children.find((c) => c.className.includes('ph-secret'));
  const btn = (label) => phone.find((e) => e.tagName === 'button' && e.textContent === label)[0];
  const snap = (remote) => { for (const f of listeners['mimamori:snapshot'] ?? []) f({ detail: { remote } }); };
  return { body, phone, secret, btn, snap, timers: () => timers };
}
const own = (extra) => ({ enabled: true, canToggle: true, notice: 'x', ...extra });
const tick = () => new Promise((r) => setImmediate(r));

test('静的: floor.js に #phone があり、remote-ui.js が #phone を探し、押すボタンと表示先が作られる', () => {
  const floor = fs.readFileSync(new URL('../public/floor.js', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../public/remote-ui.js', import.meta.url), 'utf8');
  assert.match(floor, /id="phone"/);
  assert.match(ui, /getElementById\('phone'\)/);
  for (const t of ['QR と URL を表示', 'スマホで見る(オンにする)', 'QR を閉じる']) assert.ok(ui.includes(`'${t}'`), t);
  for (const c of ['ph-secret', 'ph-qr', 'ph-url', 'ph-reason']) assert.ok(ui.includes(`'${c}'`) || ui.includes(`'ph-url ${c}'`), c);
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.ph-secret\.open \{[^}]*position: fixed/, '浮かせる欄の表示規則がある');
  assert.match(css, /\.ph-secret:not\(\.open\) \{ display: none/);
});

test('showOutcome: QR があれば出す。無い・取れないときは理由を返す(黙らない)', () => {
  assert.deepEqual(showOutcome({ url: 'u', qrSvg: SVG }), { ok: true, url: 'u', qrSvg: SVG });
  assert.equal(showOutcome({ url: null }).ok, false);
  assert.equal(showOutcome({ url: null }).reason, NO_QR_TEXT);
  assert.match(showOutcome(null).reason, /サーバーに繋がっていません/);
  assert.equal(showOutcome({ qrSvg: '<script>' }).ok, false);
  assert.match(NO_QR_TEXT, /Tailscale/);
});

test('クリック: QR が取れる → 浮く欄に QR 画像と URL が出る', async () => {
  const t = setup();
  t.snap(own({ qrSvg: null }));
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ url: 'http://example.invalid/?k=dummy', qrSvg: SVG }) });
  assert.equal(t.btn('QR と URL を表示').visible, true);
  await t.btn('QR と URL を表示').click();
  assert.equal(t.secret.visible, true);
  const img = t.secret.find((e) => e.tagName === 'img');
  assert.equal(img.length, 1); assert.equal(img[0].width, 150);
  assert.equal(t.secret.find((e) => e.className.includes('ph-url') && !e.className.includes('ph-reason'))[0].textContent, 'http://example.invalid/?k=dummy');
});

test('クリック: QR が取れない(Tailscale が動いていない)→ 同じ浮く欄に理由を出す。何も出ない、にしない', async () => {
  const t = setup();
  t.snap(own({ qrSvg: null }));
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ url: null }) });
  await t.btn('QR と URL を表示').click();
  assert.equal(t.secret.visible, true, '理由の欄が見える');
  const reason = t.secret.find((e) => e.className.includes('ph-reason'))[0];
  assert.equal(reason.textContent, NO_QR_TEXT);
  assert.equal(t.secret.find((e) => e.tagName === 'img').length, 0, 'QR は出さない');
  assert.equal(t.secret.find((e) => e.textContent === 'QR を閉じる')[0].visible, true, '閉じるボタンがある');
});

test('クリック: サーバーに繋がらない → 理由を出す', async () => {
  const t = setup();
  t.snap(own({ qrSvg: null }));
  globalThis.fetch = async () => { throw new Error('net'); };
  await t.btn('QR と URL を表示').click();
  assert.equal(t.secret.visible, true);
  assert.match(t.secret.find((e) => e.className.includes('ph-reason'))[0].textContent, /サーバーに繋がっていません/);
});

test('クリック: 押したあとで QR が届いた(Tailscale が使えるようになった)→ 自動で QR を出す', async () => {
  const t = setup();
  t.snap(own({ qrSvg: null }));
  let ready = false;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => (ready ? { url: 'http://example.invalid/?k=dummy', qrSvg: SVG } : { url: null }) });
  await t.btn('QR と URL を表示').click();
  assert.equal(t.secret.find((e) => e.tagName === 'img').length, 0);
  ready = true;
  t.snap(own({ qrSvg: SVG })); await tick(); await tick();
  assert.equal(t.secret.find((e) => e.tagName === 'img').length, 1, '自動で QR が出る');
  assert.equal(t.secret.find((e) => e.className.includes('ph-reason'))[0].textContent, '', '理由は消える');
});

test('クリック: 「オンにする」を押して QR が無い → 理由の欄を出す。閉じるで消える', async () => {
  const t = setup();
  t.snap({ enabled: false, canToggle: true, qrSvg: null, notice: null });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, remote: own({ qrSvg: null }) }) });
  await t.btn('スマホで見る(オンにする)').click();
  assert.equal(t.secret.visible, true);
  assert.equal(t.secret.find((e) => e.className.includes('ph-reason'))[0].textContent, NO_QR_TEXT);
  assert.match(t.phone.find((e) => e.className.includes('ph-msg'))[0].textContent, new RegExp(WAIT_TAILSCALE.slice(0, 10)));
  await t.secret.find((e) => e.textContent === 'QR を閉じる')[0].click();
  assert.equal(t.secret.visible, false);
});
