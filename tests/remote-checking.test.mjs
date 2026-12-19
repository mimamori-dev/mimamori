import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountRemote, CHECK_TEXT, TIMEOUT_TEXT, INFO_WAIT_MS } from '../public/remote-ui.js';

// 「QR と URL を表示」を押して数秒何も出ない件: 押した瞬間に欄を開いて「確認しています…」を出し、結果で置き換える。10秒で「応答がありません」。
class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.hidden = false; this.disabled = false; this.on = {}; this._text = ''; this.parent = null; this.id = ''; this.style = {}; }
  get classList() { const s = this; return { add: (c) => { if (!s.className.split(' ').includes(c)) s.className = `${s.className} ${c}`.trim(); }, remove: (c) => { s.className = s.className.split(' ').filter((x) => x && x !== c).join(' '); }, contains: (c) => s.className.split(' ').includes(c) }; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  append(...n) { for (const x of n) { x.parent = this; this.children.push(x); } }
  replaceChildren(...n) { this.children = []; this._text = ''; this.append(...n); }
  remove() {}
  setAttribute() {}
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  find(p, o = []) { if (p(this)) o.push(this); for (const c of this.children) c.find(p, o); return o; }
}
function setup() {
  const body = new El('body'); const phone = new El('div'); phone.id = 'phone'; body.append(phone);
  const ls = {}; const timers = [];
  const document = { createElement: (t) => new El(t), getElementById: (id) => (id === 'phone' ? phone : null), body };
  const window = { addEventListener: (t, f) => { (ls[t] ||= []).push(f); } };
  mountRemote({ globals: { window, document, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; } }, onDispose: () => {} });
  const secret = body.children.find((c) => c.className.includes('ph-secret'));
  const reason = secret.find((e) => e.className.includes('ph-reason'))[0];
  const btn = phone.find((e) => e.tagName === 'button' && e.textContent === 'QR と URL を表示')[0];
  for (const f of ls['mimamori:snapshot']) f({ detail: { remote: { enabled: true, canToggle: true, notice: 'x', qrSvg: null } } });
  return { secret, reason, btn, timers };
}
const press = (b) => { for (const f of b.on.click) void f(); };
const tick = () => new Promise((r) => setImmediate(r));

test('押した瞬間に欄が開き「確認しています…」(スピナー付き)が出る。返事が来たら理由で置き換わる', async () => {
  const t = setup(); let resolve;
  globalThis.fetch = () => new Promise((r) => { resolve = r; });
  press(t.btn);
  assert.ok(t.secret.classList.contains('open'), '押した直後に開く');
  assert.equal(t.reason.textContent, CHECK_TEXT);
  assert.ok(t.reason.classList.contains('checking'));
  resolve({ json: async () => ({ url: null }) });
  await tick(); await tick();
  assert.ok(!t.reason.classList.contains('checking'));
  assert.match(t.reason.textContent, /QR をまだ出せません/);
});

test('10秒返事が無ければ「応答がありません」。待ちの上限は10秒', async () => {
  const t = setup();
  globalThis.fetch = (_u, { signal }) => new Promise((_r, rej) => signal.addEventListener('abort', () => rej(new Error('abort'))));
  press(t.btn);
  const guard = t.timers.find((x) => x.ms === INFO_WAIT_MS);
  assert.ok(guard, '10秒のタイマー');
  assert.equal(INFO_WAIT_MS, 10_000);
  guard.f();
  await tick(); await tick();
  assert.equal(t.reason.textContent, TIMEOUT_TEXT);
  assert.match(TIMEOUT_TEXT, /応答がありません/);
  assert.ok(t.secret.classList.contains('open'));
});
