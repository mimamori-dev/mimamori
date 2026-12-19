import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 人形(席)を押すと出る詳細パネルと「部長の通信簿」欄を、簡単な偽の DOM に載せて動かす。値は架空。
// 以前: 給与の部品が mountExchange の外から el を呼び ReferenceError になり、パネルが開いたまま中身が空(白い枠)になった。
const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(here, '..', 'public');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xp-panel-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// exchange.js の import(/shared/… と ./…)を絶対の file URL に直した写しを作って読み込む(Node は '/shared/' を引けないため)
const src = fs.readFileSync(path.join(pub, 'exchange.js'), 'utf8')
  .replace("'/shared/redact.mjs'", JSON.stringify(pathToFileURL(path.join(here, '..', 'lib', 'redact.mjs')).href))
  .replace(/from '\.\/([\w-]+\.js)'/g, (_, f) => `from ${JSON.stringify(pathToFileURL(path.join(pub, f)).href)}`);
const copy = path.join(tmp, 'exchange-copy.mjs');
fs.writeFileSync(copy, src);
const { mountExchange } = await import(pathToFileURL(copy).href);

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.style = { setProperty() {} }; this.dataset = {}; this.className = ''; this.hidden = false; this._text = ''; this.handlers = {}; this.id = ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...n) { this.children.push(...n); }
  replaceChildren(...n) { this._text = ''; this.children = n; }
  insertBefore(n) { this.children.push(n); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(t, f) { (this.handlers[t] ??= []).push(f); }
  querySelector() { return null; }
  get firstChild() { return this.children[0] ?? null; }
  remove() {}
  focus() {}
}
function setup(cookie = 'mimamori_view=own') {
  const root = new El('body');
  const byId = {};
  const listeners = {};
  const document = {
    cookie,
    body: root,
    createElement: (t) => new El(t),
    createElementNS: (_, t) => new El(t),
    querySelector: () => null,
    getElementById: (id) => byId[id] ?? null,
    addEventListener() {},
  };
  const window = {
    addEventListener: (t, f) => { (listeners[t] ??= []).push(f); },
    dispatchEvent: (e) => { for (const f of listeners[e.type] ?? []) f(e); },
  };
  globalThis.CustomEvent ??= class { constructor(type, o) { this.type = type; this.detail = o?.detail; } };
  mountExchange({ globals: { window, document }, onDispose() {} });
  const all = (n, out = []) => { out.push(n); for (const c of n.children) all(c, out); return out; };
  const find = (id) => all(root).find((n) => n.id === id);
  const send = (type, detail) => window.dispatchEvent(new CustomEvent(type, { detail }));
  return { find, send, root };
}

const members = [
  { seat: 'bucho', role: '部長', nickname: 'ヒナ部長', name: '部長', status: 'working', progress: { pct: 40, done: 2, total: 5, etaMin: 6, todos: [] }, doing: 'リリースノートを書く', history: [] },
  { seat: 'implementer', role: '実装担当', nickname: 'ケイくん', name: 'implementer', status: 'working', progress: null, progressState: 'none', workedMin: 7, etaEstimate: { min: 3, basis: 'default' }, doing: 'テストを書く', history: [] },
  { seat: 'checker', role: '確認担当', nickname: 'ミオさん', name: 'checker', status: 'idle', progress: null, history: [] },
];
const evaluations = {
  staff: [{ seat: 'implementer', target: 'implementer', count: 1, latest: { time: '2026-12-10T10:00:00Z', scores: { 正確さ: 8 }, total: 8, good: '', improve: '', by: '', task: '' }, previous: null, diff: null, low: false }],
  bossReport: { latest: { time: '2026-12-10T10:00:00Z', scores: { 目的への貢献: 4, 判断の質: 3, 報告の正確さ: 2, 利用枠の使い方: 3 }, total: 3, good: '', improve: '', by: '', task: '' }, previous: null, items: [], history: [] },
  reviews: [],
};
const snap = (o = {}) => ({ members, ...o });

test('人形を押すと、役職・いまの作業・進み具合/予想・評価と給与が入ったパネルが開く(空にならない)', () => {
  const t = setup();
  t.send('mimamori:snapshot', snap({ evaluations }));
  t.send('mimamori:seat-click', { seat: 'implementer' });
  const p = t.find('xp');
  assert.equal(p.hidden, false);
  const txt = p.textContent;
  assert.match(txt, /ケイくん/);
  assert.match(txt, /実装担当/);
  assert.match(txt, /いまの作業: テストを書く/);
  assert.match(txt, /70%/); // 目安の %(7÷(7+3))
  assert.match(txt, /あと約3分\(予想\)/);
  assert.match(txt, /評価/);
  assert.match(txt, /8/);
  assert.match(txt, /今月の給与\(架空\)/);
  assert.match(txt, /架空・実際の支払いではありません/);
});

test('部長のパネルにも通信簿の点数と給与が出る', () => {
  const t = setup();
  t.send('mimamori:snapshot', snap({ evaluations }));
  t.send('mimamori:seat-click', { seat: 'bucho' });
  const txt = t.find('xp').textContent;
  assert.match(txt, /部長の通信簿/);
  assert.match(txt, /今月の給与\(架空\)/);
  assert.match(txt, /いまの作業: リリースノートを書く/);
});

test('評価が無いフロアでも、パネルは空にならず「まだ記録がありません」と出る', () => {
  const t = setup();
  t.send('mimamori:snapshot', snap());
  for (const seat of ['bucho', 'implementer', 'checker']) {
    t.send('mimamori:seat-click', { seat });
    const p = t.find('xp');
    assert.equal(p.hidden, false, seat);
    assert.ok(p.textContent.length > 10, `${seat}: 中身が空`);
    assert.match(p.textContent, /まだ記録がありません/, seat);
    t.send('mimamori:seat-click', { seat }); // もう一度押すと閉じる
    assert.equal(t.find('xp').hidden, true, seat);
  }
});

test('2回押すと閉じ、閉じたあとは中身も空(白い枠が残らない)', () => {
  const t = setup();
  t.send('mimamori:snapshot', snap({ evaluations }));
  t.send('mimamori:seat-click', { seat: 'implementer' });
  t.send('mimamori:seat-click', { seat: 'implementer' });
  const p = t.find('xp');
  assert.equal(p.hidden, true);
  assert.equal(p.children.length, 0);
});

test('「部長の通信簿」の欄は、評価が無くても出て「まだ評価がありません」と書く。あれば点数と給与', () => {
  const t = setup();
  t.send('mimamori:snapshot', snap());
  assert.equal(t.find('xcard').hidden, false);
  assert.match(t.find('xcard').textContent, /部長の通信簿/);
  assert.match(t.find('xcard').textContent, /まだ評価がありません/);
  t.send('mimamori:snapshot', snap({ evaluations }));
  assert.match(t.find('xcard').textContent, /今月の給与\(架空\)/);
  assert.doesNotMatch(t.find('xcard').textContent, /まだ評価がありません/);
});

test('描画で例外が出ても、閉じるボタンと一言のあるパネルにする(空の白い枠にしない)', () => {
  const t = setup();
  t.send('mimamori:snapshot', snap({ members: [{ seat: 'x', status: 'working', progress: { get pct() { throw new Error('壊れたデータ'); } }, history: 'ふつうでない' }] }));
  t.send('mimamori:seat-click', { seat: 'x' });
  const p = t.find('xp');
  assert.equal(p.hidden, false);
  assert.ok(p.textContent.length > 0);
});
