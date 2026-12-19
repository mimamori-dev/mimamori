// スマホ(縦画面)用: 担当リスト(誰が何をしているか)・接続待ちの説明・オフィスのタップ拡大。
// 3D の絵は小さく文字が読めないので、同じ内容を文字で先に出す。PC では CSS で隠れる。
import { redactText } from '/shared/redact.mjs';
import { progressModel } from './progress-view.js';

// フロアに入るたびに呼ぶ。lite(スマホ)では3Dを作らないので、拡大の部品は付けない
export function mountMobile(scope, { lite = false } = {}) {
const { window, document, setInterval, setTimeout, requestAnimationFrame } = scope.globals;
const $ = (s) => document.querySelector(s);
const mq = window.matchMedia('(max-width: 760px)');
const ST = { working: ['作業中', 0], waiting: ['確認待ち', 1], done: ['完了', 2], idle: ['待機', 3] };
const safe = (t) => { try { return redactText(String(t ?? '')); } catch { return ''; } }; // 伏せ字に失敗したら出さない
let got = false;

const sum = $('#m-sum');
const list = $('#m-list');
// 接続が遅いときに空に見えないよう、待っている間の説明を出す
const wait = setTimeout(() => { if (!got) sum.textContent = 'まだ状態を受け取れていません。サーバーが動いているか確認して、少し待ってください(自動でつなぎ直します)'; }, 8000);

// 前の部長(引退)。席には座らせない。名簿(スマホの担当リスト・PC の待機の欄)の下に、小さく1行だけ出す
const RETIRED_MAX = 3;
const fmtRetired = (ts) => { const d = new Date(ts); return Number.isFinite(d.getTime()) ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''; };
function renderRetired(sn) {
  const rs = (Array.isArray(sn.retiredBosses) ? sn.retiredBosses : []).filter((r) => r && typeof r.nickname === 'string').slice().sort((a, b) => (Number(b.retiredAt) || 0) - (Number(a.retiredAt) || 0));
  const hosts = [[$('#m-roster'), null], [$('#board .col[data-col="idle"]'), null]];
  for (const [host] of hosts) {
    if (!host) continue;
    let p = host.querySelector(':scope > .retired-boss');
    if (!rs.length) { p?.remove(); continue; }
    if (!p) { p = document.createElement('p'); p.className = 'retired-boss'; host.append(p); }
    const parts = rs.slice(0, RETIRED_MAX).map((r) => `${safe(r.nickname)}(${fmtRetired(r.retiredAt)})`);
    p.textContent = `前の部長(引退): ${parts.join('、')}${rs.length > RETIRED_MAX ? ` ほか${rs.length - RETIRED_MAX}人` : ''}`;
  }
}
function render(sn) {
  got = true; clearTimeout(wait);
  renderRetired(sn);
  const ms = (sn.members ?? []).filter((m) => m && m.seat);
  if (!ms.length) { sum.textContent = '担当の名簿がまだありません'; list.replaceChildren(); return; }
  const n = (k) => ms.filter((m) => m.status === k).length;
  sum.textContent = `作業中 ${n('working')}人 ・ 確認待ち ${n('waiting')}人 ・ 完了 ${n('done')}人 ・ 待機 ${n('idle')}人`;
  const rows = ms.map((m, i) => ({ m, i })).sort((a, b) => ((ST[a.m.status]?.[1] ?? 4) - (ST[b.m.status]?.[1] ?? 4)) || a.i - b.i);
  list.replaceChildren(...rows.map(({ m }) => {
    const li = document.createElement('li');
    const s = ST[m.status] ? m.status : 'idle';
    li.className = `m-row s-${s}`;
    li.dataset.seat = m.seat; li.tabIndex = 0; li.setAttribute('role', 'button'); li.title = '押すと、やりとりの履歴と評価が見られます';
    const head = document.createElement('div'); head.className = 'm-head';
    const dot = document.createElement('i'); dot.className = 'm-dot';
    const nm = document.createElement('b'); nm.textContent = safe(m.nickname || m.name);
    const role = document.createElement('span'); role.className = 'm-role'; role.textContent = safe(m.extType || m.role || '');
    const st = document.createElement('em'); st.className = 'm-st'; st.textContent = (ST[s] ?? ST.idle)[0];
    head.append(dot, nm, role, st);
    li.append(head);
    const b = safe(m.bubble);
    if (b && s !== 'idle') { const p = document.createElement('p'); p.className = 'm-say'; p.textContent = b; li.append(p); }
    if (s === 'working') { // 数字だけ(やることの文は出さない)。一覧が無い作業は「進行中」
      const pm = progressModel(m.progress, { own: false, state: m.progressState, workedMin: m.workedMin, estimate: m.etaEstimate });
      const pg = document.createElement('div'); pg.className = 'm-pg';
      if (pm.kind === 'pct') { const bar = document.createElement('i'); bar.className = 'm-pg-bar'; bar.style.setProperty('--pct', `${pm.pct}%`); pg.append(bar); }
      const t = document.createElement('b'); t.textContent = pm.label; pg.append(t);
      if (pm.eta) { const e = document.createElement('span'); e.textContent = pm.eta; pg.append(e); }
      li.append(pg);
    }
    return li;
  }));
}
window.addEventListener('mimamori:snapshot', (e) => { if (e.detail) render(e.detail); });
// 案件ボードの「待機」(手の空いている人の一覧)は、スマホでは縦に長くなる。見出しを押すまで畳む(確認待ち・作業中を先に出す並びは CSS)
// 完了の一覧(数十件になる)も同じく畳む。件数は見出しに出ている
for (const colName of ['idle', 'done']) {
  const col = $(`#board .col[data-col="${colName}"]`);
  const head = col?.querySelector('h2');
  if (!head) continue;
  head.tabIndex = 0; head.setAttribute('role', 'button'); head.setAttribute('aria-expanded', 'false');
  const flip = () => head.setAttribute('aria-expanded', String(col.classList.toggle('open')));
  head.addEventListener('click', flip);
  head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
}

if (lite) return; // 3D が無いので拡大の部品は付けない
// タップで拡大(2本指で動かす・つまんで拡大縮小)。閉じるはもう一度ボタンかタップ
const stage = $('#stage');
const btn = $('#m-zoom');
// PC: 「絵だけ」で表と数字を隠し、オフィスの絵を画面いっぱいに映す(撮影・テレビ向け)。もう一度押すと戻る
function setPicOnly(on) {
  document.body.classList.toggle('stage-only', on);
  btn.textContent = on ? '✕ 表と数字を戻す' : '🖼 絵だけ表示';
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? '表と数字を戻す' : '表と数字を隠して、オフィスの絵だけを大きく映す');
  window.dispatchEvent(new Event('mimamori:stage-zoom'));
}
if (!mq.matches) setPicOnly(false);
function setZoom(on) {
  if (!mq.matches) { setPicOnly(on); return; }
  stage.classList.toggle('zoomed', on);
  document.body.classList.toggle('stage-zoom', on);
  btn.textContent = on ? '✕ 閉じる' : '🔍 拡大';
  btn.setAttribute('aria-pressed', String(on));
  window.dispatchEvent(new Event('resize'));
  window.dispatchEvent(new Event('mimamori:stage-zoom'));
}
btn.addEventListener('click', (e) => { e.stopPropagation(); setZoom(mq.matches ? !stage.classList.contains('zoomed') : !document.body.classList.contains('stage-only')); });
let down = null;
stage.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; });
stage.addEventListener('pointerup', (e) => {
  if (!mq.matches || !down || e.target === btn) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10 || Date.now() - down.t > 500;
  down = null;
  if (!moved && !stage.classList.contains('zoomed')) setZoom(true); // 拡大中のタップは人形の操作と区別できないので閉じない(ボタンで閉じる)
});
// PC: 「絵だけ表示」のボタンを、下の入力欄(行数・エラー・音声欄で背が変わる)のすぐ上へ置くため、入力欄の高さを CSS 変数に渡す(大きさが変わったときだけ測る)
const ib = $('#inbox');
if (ib && typeof ResizeObserver === 'function') {
  const ro = new ResizeObserver(() => {
    const h = ib.hidden ? 0 : Math.round(ib.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--ib-lift', h ? `${h + 8}px` : '0px');
  });
  ro.observe(ib);
  // フロアを出たら観測をやめ、<html> に残る変数も外す(入るたびに観測が増えないように)
  scope.onDispose(() => { ro.disconnect(); document.documentElement.style.removeProperty('--ib-lift'); });
}
mq.addEventListener('change', () => {
  if (mq.matches) { document.body.classList.remove('stage-only'); setZoom(false); return; }
  stage.classList.remove('zoomed'); document.body.classList.remove('stage-zoom'); setPicOnly(false);
});
}
