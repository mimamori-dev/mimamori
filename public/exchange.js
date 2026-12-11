// 「部長の通信簿」欄と、担当の詳細パネル(やりとりの履歴・評価の動き)。
// floor.js が張るフロアのストリーム(window の mimamori:snapshot)を読むだけ。文字はすべて textContent で入れ、伏せ字を通す。
// 評価ファイルが無いフロアでは、通信簿の欄も評価の見出しも出さない(エラーにもしない)。
import { redactText } from '/shared/redact.mjs';
import { isOwnView, historyRows, staffScore, bossCard, barModel, fmtScore, fmtDiff, diffKind, LOW_LINE, reviewList, roundSeries, roleShort } from './exchange-view.js';

export function mountExchange(scope) {
const { window, document } = scope.globals;
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const safe = (t) => { try { return redactText(String(t ?? '')); } catch { return ''; } }; // 伏せ字に失敗したら出さない
const pad = (n) => String(n).padStart(2, '0');
const fmtT = (t) => { const d = new Date(t); return t == null || Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const own = () => isOwnView(document.cookie);
const STATUS = { working: '作業中', waiting: '確認待ち', done: '完了', idle: '待機' };

const host = document.querySelector('.floor-root') ?? document.body;
let snap = null;
let openSeat = null;
let openReview = null; // 採点の詳細を開いているとき、reviews の並びの番号

// ---------- 部長の通信簿(左の欄) ----------
const card = el('section', 'panel xcard');
card.id = 'xcard';
card.setAttribute('aria-label', '部長の通信簿');
card.hidden = true;
const leftcol = document.getElementById('leftcol');
const instr = document.getElementById('instr');
if (leftcol) leftcol.insertBefore(card, instr ? instr.nextSibling : null); else host.append(card);

function markOf(low) { return low ? '⚠ 6点未満' : ''; }

function scoreRow(it, withBar = true) {
  const li = el('li', `xc-row${it.low ? ' low' : ''}`);
  li.append(el('span', 'xc-l', safe(it.label)));
  const v = el('b', 'xc-v', fmtScore(it.score));
  const d = el('span', `xc-d ${diffKind(it.diff)}`, fmtDiff(it.diff));
  d.title = '前回との差';
  li.append(v, d);
  if (it.low) { const m = el('span', 'xc-m', '⚠'); m.title = `${LOW_LINE}点未満`; m.setAttribute('aria-label', `${LOW_LINE}点未満`); li.append(m); }
  if (withBar && it.score !== null) {
    const bar = el('i', 'xc-bar');
    bar.style.setProperty('--w', `${Math.max(0, Math.min(100, it.score * 10))}%`);
    li.append(bar);
  }
  return li;
}

function chart(points) {
  const W = 220, H = 48;
  const m = barModel(points, { w: W, h: H });
  if (!m.bars.length) return null;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H + 12}`);
  svg.setAttribute('class', 'xc-chart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `点数の動き(古い順): ${m.bars.map((b) => fmtScore(b.total)).join('、')}`);
  const line = document.createElementNS(NS, 'line');
  line.setAttribute('x1', 0); line.setAttribute('x2', W); line.setAttribute('y1', m.line); line.setAttribute('y2', m.line);
  line.setAttribute('class', 'xc-line');
  svg.append(line);
  for (const b of m.bars) {
    const r = document.createElementNS(NS, 'rect');
    for (const [k, v] of Object.entries({ x: b.x, y: b.y, width: b.w, height: b.h, rx: 2 })) r.setAttribute(k, v);
    r.setAttribute('class', b.low ? 'xc-b low' : 'xc-b');
    svg.append(r);
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', b.x + b.w / 2); t.setAttribute('y', H + 10); t.setAttribute('text-anchor', 'middle'); t.setAttribute('class', 'xc-bt');
    t.textContent = fmtScore(b.total);
    svg.append(t);
  }
  return svg;
}

function renderCard() {
  const b = bossCard(snap?.evaluations);
  card.hidden = !b;
  if (!b) { card.replaceChildren(); return; }
  const head = el('div', 'xc-head');
  head.append(el('h2', 'xc-title', '部長の通信簿'));
  const tot = el('span', `xc-total${b.low ? ' low' : ''}`);
  tot.append(el('b', null, fmtScore(b.total)), el('small', null, '点'), el('span', `xc-d ${diffKind(b.totalDiff)}`, fmtDiff(b.totalDiff)));
  if (b.low) tot.append(el('span', 'xc-m', '⚠'));
  head.append(tot);
  const ul = el('ul', 'xc-list');
  ul.append(...b.items.map((it) => scoreRow(it)));
  const sub = el('p', 'xc-note', b.low || b.items.some((i) => i.low) ? `⚠ は ${LOW_LINE}点未満の項目です` : '各項目は10点満点・差は前回との比べです');
  card.replaceChildren(head, ul, sub);
  if (b.history.length) {
    const det = el('details', 'xc-hist');
    det.open = card.dataset.open === '1';
    det.addEventListener('toggle', () => { card.dataset.open = det.open ? '1' : '0'; });
    det.append(el('summary', null, `履歴を見る(${b.history.length}回)`));
    const svg = chart(b.history);
    if (svg) det.append(svg);
    const hl = el('ul', 'xc-hl');
    for (const h of [...b.history].reverse().slice(0, 10)) {
      const li = el('li', `xc-hr${h.total < LOW_LINE ? ' low' : ''}`);
      li.append(el('span', 'xc-ht', fmtT(h.t)), el('b', null, fmtScore(h.total)));
      if (h.total < LOW_LINE) li.append(el('span', 'xc-m', '⚠'));
      if (b.own && h.task) li.append(el('span', 'xc-task', safe(h.task)));
      hl.append(li);
    }
    det.append(hl);
    card.append(det);
  }
}

// ---------- 担当の詳細パネル ----------
const panel = el('aside', 'xp panel');
panel.id = 'xp';
panel.setAttribute('role', 'dialog');
panel.setAttribute('aria-label', '担当の詳細');
panel.hidden = true;
host.append(panel);

const memberOf = (seat) => (snap?.members ?? []).find((m) => m && m.seat === seat) ?? null;
const nickOf = (m) => safe(m?.nickname || m?.name || '担当');

function close() { openSeat = null; openReview = null; panel.hidden = true; panel.replaceChildren(); }

// ---------- 動画の採点の詳細(1人ずつの点・理由・良かった点・直す点は自分用だけ。周ごとの動き) ----------
function renderReviewPanel() {
  const rv = reviewList(snap?.evaluations)[openReview];
  if (!rv) { close(); return; }
  const isOwn = own() && rv.own;
  const head = el('div', 'xp-head');
  const titles = el('div', 'xp-titles');
  titles.append(el('b', 'xp-name', isOwn && rv.title ? safe(rv.title) : '動画の採点'));
  titles.append(el('span', 'xp-role', rv.latestRound !== null ? `第${rv.latestRound}周まで` : ''));
  const x = el('button', 'xp-x', '閉じる');
  x.type = 'button'; x.setAttribute('aria-label', '詳細を閉じる');
  x.addEventListener('click', close);
  head.append(titles, x);
  const body = el('div', 'xp-body');
  const sec = el('section', 'xp-sec');
  sec.append(el('h3', null, '平均'));
  const t = el('p', `xp-big${rv.low ? ' low' : ''}`);
  t.append(el('b', null, fmtScore(rv.average)), el('small', null, '点 '), el('span', `xc-d ${diffKind(rv.averageDiff)}`, fmtDiff(rv.averageDiff)));
  if (rv.low) t.append(el('span', 'xc-m', ' ⚠ 6点未満'));
  sec.append(t);
  // 周ごとの平均の動き
  const svg = chart(rv.rounds.map((r) => ({ total: r.average })));
  if (svg) { sec.append(el('p', 'xp-cap', `周ごとの平均(古い順・${rv.rounds.length}周)`), svg); }
  body.append(sec);
  // 周ごとの1人ずつ
  const series = roundSeries(rv);
  if (series.length && rv.rounds.length > 1) {
    const s2 = el('section', 'xp-sec');
    s2.append(el('h3', null, '周ごとの1人ずつの点'));
    const ul = el('ul', 'rv-series');
    for (const r of series) {
      const li = el('li', 'rv-sr');
      li.append(el('b', null, safe(r.role)));
      li.append(el('span', 'rv-seq', r.totals.map((p) => `${fmtScore(p.total)}${p.total < LOW_LINE ? '⚠' : ''}`).join(' → ')));
      ul.append(li);
    }
    s2.append(ul);
    body.append(s2);
  }
  // 1人ずつ(最新)
  const s3 = el('section', 'xp-sec');
  s3.append(el('h3', null, '1人ずつの最新の点'));
  for (const r of rv.reviewers) {
    const box = el('div', `rv-one${r.low ? ' low' : ''}`);
    const h = el('p', 'rv-oh');
    h.append(el('b', null, safe(r.role)), el('span', 'rv-ot', ` ${fmtScore(r.total)}点`), el('span', `xc-d ${diffKind(r.diff)}`, ` ${fmtDiff(r.diff)}`));
    if (r.low) h.append(el('span', 'xc-m', ' ⚠'));
    if (r.round !== null) h.append(el('small', null, ` 第${r.round}周`));
    box.append(h);
    if (r.items.length) { const ul = el('ul', 'xc-list'); ul.append(...r.items.map((it) => scoreRow({ label: it.label, score: it.score, diff: null, low: it.score !== null && it.score < LOW_LINE }))); box.append(ul); }
    if (isOwn) { // 文は自分用の表示だけ
      if (r.reason) box.append(el('p', 'xp-task', `理由: ${safe(r.reason)}`));
      if (r.good) box.append(el('p', 'xp-good', `良かった点: ${safe(r.good)}`));
      if (r.improve) box.append(el('p', 'xp-imp', `直す点: ${safe(r.improve)}`));
    }
    s3.append(box);
  }
  body.append(s3);
  panel.replaceChildren(head, body);
}

function renderPanel() {
  if (openReview !== null) { renderReviewPanel(); return; }
  const m = openSeat ? memberOf(openSeat) : null;
  if (!m) { if (openSeat) close(); return; }
  const isOwn = own();
  const bossNick = nickOf(memberOf('bucho') ?? { nickname: '部長' });
  const head = el('div', 'xp-head');
  const titles = el('div', 'xp-titles');
  titles.append(el('b', 'xp-name', nickOf(m)));
  if (m.role) titles.append(el('span', 'xp-role', safe(m.role)));
  const st = el('em', `xp-st s-${STATUS[m.status] ? m.status : 'idle'}`, STATUS[m.status] ?? '待機');
  const x = el('button', 'xp-x', '閉じる');
  x.type = 'button'; x.setAttribute('aria-label', '詳細を閉じる');
  x.addEventListener('click', close);
  head.append(titles, st, x);
  const body = el('div', 'xp-body');

  // やりとりの履歴(部長以外)
  if (m.seat !== 'bucho') {
    const sec = el('section', 'xp-sec');
    sec.append(el('h3', null, 'やりとりの履歴'));
    const rows = historyRows(m.history, { own: isOwn, nick: nickOf(m), boss: bossNick });
    if (!rows.length) sec.append(el('p', 'xp-empty', 'まだやりとりはありません'));
    else {
      const ul = el('ul', 'xp-ex');
      for (const r of rows) {
        const li = el('li', `xp-exr ${r.dir}`);
        const meta = el('div', 'xp-exm');
        meta.append(el('span', 'xp-ext', fmtT(r.t)), el('span', 'xp-exw', r.who));
        li.append(meta, el('p', 'xp-ext2', safe(r.text)));
        ul.append(li);
      }
      sec.append(ul);
    }
    body.append(sec);
  }

  // 評価(評価ファイルがあって、この席の点があるときだけ)
  const ev = snap?.evaluations;
  if (m.seat === 'bucho') {
    const b = bossCard(ev);
    if (b) {
      const sec = el('section', 'xp-sec');
      sec.append(el('h3', null, '部長の通信簿'));
      const t = el('p', `xp-big${b.low ? ' low' : ''}`);
      t.append(el('b', null, fmtScore(b.total)), el('small', null, '点 '), el('span', `xc-d ${diffKind(b.totalDiff)}`, fmtDiff(b.totalDiff)));
      if (b.low) t.append(el('span', 'xc-m', ' ⚠ 6点未満'));
      sec.append(t);
      const ul = el('ul', 'xc-list'); ul.append(...b.items.map((it) => scoreRow(it))); sec.append(ul);
      const svg = chart(b.history); if (svg) sec.append(svg);
      body.append(sec);
    } else body.append(el('p', 'xp-empty', '評価の記録はまだありません'));
  } else {
    const s = staffScore(ev, m.seat);
    if (s) {
      const sec = el('section', 'xp-sec');
      sec.append(el('h3', null, '評価'));
      const t = el('p', `xp-big${s.low ? ' low' : ''}`);
      t.append(el('b', null, fmtScore(s.total)), el('small', null, '点 '), el('span', `xc-d ${diffKind(s.diff)}`, fmtDiff(s.diff)));
      if (s.low) t.append(el('span', 'xc-m', ' ⚠ 6点未満'));
      sec.append(t);
      const pts = [];
      if (s.prevTotal !== null) pts.push({ total: s.prevTotal });
      pts.push({ total: s.total });
      const svg = chart(pts);
      if (svg) { const cap = el('p', 'xp-cap', s.prevTotal !== null ? '前回 → 最新' : '最新'); sec.append(cap, svg); }
      if (s.items.length) { const ul = el('ul', 'xc-list'); ul.append(...s.items.map((it) => scoreRow(it))); sec.append(ul); }
      if (s.own) { // 文は自分用の表示だけ
        if (s.task) sec.append(el('p', 'xp-task', `作業: ${safe(s.task)}`));
        if (s.good) sec.append(el('p', 'xp-good', `良かった点: ${safe(s.good)}`));
        if (s.improve) sec.append(el('p', 'xp-imp', `直す点: ${safe(s.improve)}`));
      }
      body.append(sec);
    }
  }
  panel.replaceChildren(head, body);
}

function open(seat) {
  if (!seat || !memberOf(seat)) return;
  openReview = null;
  openSeat = seat;
  panel.hidden = false;
  renderPanel();
  panel.querySelector('.xp-x')?.focus({ preventScroll: true });
}

window.addEventListener('mimamori:snapshot', (e) => {
  if (!e.detail) return;
  snap = e.detail;
  try { renderCard(); if (openSeat || openReview !== null) renderPanel(); } catch { /* 画面を止めない */ }
});
window.addEventListener('mimamori:review-click', (e) => {
  const i = e.detail?.i;
  if (!Number.isInteger(i)) return;
  if (openReview === i) { close(); return; }
  openSeat = null; openReview = i;
  panel.hidden = false;
  renderPanel();
  panel.querySelector('.xp-x')?.focus({ preventScroll: true });
});
window.addEventListener('mimamori:seat-click', (e) => { const s = e.detail?.seat; if (openSeat === s) close(); else open(s); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { e.preventDefault(); close(); } }, true);
// スマホの担当リストの行(mobile.js が data-seat を付ける)を押すと開く
const list = document.getElementById('m-list');
if (list) {
  const pick = (e) => { const r = e.target.closest?.('[data-seat]'); if (r) { const s = r.dataset.seat; if (openSeat === s) close(); else open(s); } };
  list.addEventListener('click', pick);
  list.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
}
scope.onDispose(() => { panel.remove(); card.remove(); });
}
