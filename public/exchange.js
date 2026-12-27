// 「部長の通信簿」欄と、担当の詳細パネル(やりとりの履歴・評価の動き)。
// floor.js が張るフロアのストリーム(window の mimamori:snapshot)を読むだけ。文字はすべて textContent で入れ、伏せ字を通す。
// 評価ファイルが無いフロアでは、通信簿の欄も評価の見出しも出さない(エラーにもしない)。
import { redactText } from '/shared/redact.mjs';
import { progressModel } from './progress-view.js';
import { staffBoardModel, lastAtText } from './staff-board.js';
import { restLabel, shelfMembers, shelfStatusText, reportModel } from './rest-seat.js';
import { isOwnView, historyRows, staffScore, bossCard, barModel, fmtScore, fmtDiff, diffKind, LOW_LINE, reviewList, roundSeries, roleShort } from './exchange-view.js';
import { salaryLines } from './salary.js';
import { groupWorking } from './role-label.js';
export function mountExchange(scope) {
const { window, document } = scope.globals;
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const safe = (t) => { try { return redactText(String(t ?? '')); } catch { return ''; } }; // 伏せ字に失敗したら出さない
const pad = (n) => String(n).padStart(2, '0');
const fmtT = (t) => { const d = new Date(t); return t == null || Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const own = () => isOwnView(document.cookie);
// 給与の欄: 金額と但し書きを2行に分ける(el は mountExchange の中の部品なので、ここに置く)
function payEl(cls, avg, auto = false) {
  const l = salaryLines(avg);
  if (!l) return null;
  const p = el('p', cls);
  p.append(el('span', 'xc-pay-a', auto ? `${l[0]}(自動(目安))` : l[0]), el('span', 'xc-pay-b', l[1]));
  return p;
}
const STATUS = { working: '作業中', waiting: '確認待ち', done: '完了', idle: '待機' };

const host = document.querySelector('.floor-root') ?? document.body;
let snap = null;
let openSeat = null;
let openList = null; // 「ほか N 件」の一覧を開いているとき { title, seats }
let openReview = null; // 採点の詳細を開いているとき、reviews の並びの番号

// ---------- 部長の通信簿(左の欄) ----------
const card = el('section', 'panel xcard');
card.id = 'xcard';
card.setAttribute('aria-label', '部長の通信簿');
card.hidden = true;
const leftcol = document.getElementById('leftcol');
const instr = document.getElementById('instr');
if (leftcol) leftcol.insertBefore(card, instr ?? null); else host.append(card);

// 加点・減点の欄。自分用は理由の文(伏せ字を通す)、それ以外は件数と点の数字と固定ラベルだけ
function adjustBox(bonus, penalty) {
  if (!bonus || !penalty || (bonus.count === 0 && penalty.count === 0)) return null;
  const box = el('div', 'xc-adj');
  for (const [a, label, cls] of [[bonus, '加点', 'plus'], [penalty, '減点', 'minus']]) {
    if (a.count === 0) continue;
    const sign = a.pts > 0 ? '+' : a.pts < 0 ? '−' : '';
    const row = el('p', `xc-adjh ${cls}`);
    row.append(el('b', null, label), el('span', null, ` ${sign}${fmtScore(Math.abs(a.pts))}点(${a.count}件)`));
    box.append(row);
    if (a.items.length) {
      const ul = el('ul', 'xc-adjl');
      for (const it of a.items) ul.append(el('li', null, `${it.pts > 0 ? '+' : '−'}${fmtScore(Math.abs(it.pts))}点 ${safe(it.why)}`));
      box.append(ul);
    }
  }
  return box;
}

function markOf(low) { return low ? '⚠ 6点未満' : ''; }

const bodyOpen = new Set(); // 本文を開いている履歴の行(再描画しても開いたままにする)
const whyOpen = new Set(); // 「下がった理由」を開いている項目名(再描画しても開いたままにする)

// reason: 下がった項目を押すと出す文(点数の前回→最新と、自分用だけ最新の「直す点」)。null なら押せない
function scoreRow(it, withBar = true, reason = null) {
  const li = el('li', `xc-row${it.low ? ' low' : ''}`);
  li.append(el('span', 'xc-l', safe(it.label)));
  const v = el('b', 'xc-v', fmtScore(it.score));
  const d = el('span', `xc-d ${diffKind(it.diff)}`, fmtDiff(it.diff));
  d.title = '前回との差';
  li.append(v, d);
  if (it.low) { const m = el('span', 'xc-m', '⚠'); m.title = `${LOW_LINE}点未満`; m.setAttribute('aria-label', `${LOW_LINE}点未満`); li.append(m); }
  if (reason) {
    const key = it.label;
    const open = whyOpen.has(key);
    const w = el('button', 'xc-why', open ? '▲ 理由を閉じる' : '▼ 点が下がった理由');
    w.type = 'button'; w.setAttribute('aria-expanded', String(open));
    const p = el('p', 'xc-reason', reason); p.hidden = !open;
    w.addEventListener('click', () => { const o = p.hidden; p.hidden = !o; if (o) whyOpen.add(key); else whyOpen.delete(key); w.setAttribute('aria-expanded', String(o)); w.textContent = o ? '▲ 理由を閉じる' : '▼ 点が下がった理由'; });
    li.append(w, p);
  }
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
  card.hidden = false; // 評価が無いフロアでも欄は出す(あることが見えるように)
  if (!b) {
    const ttl = el('div', 'xc-ttl');
    ttl.append(el('h2', 'xc-title', '部長の通信簿'), el('small', 'xc-sub', '4項目の平均点'));
    card.replaceChildren(el('div', 'xc-head', null), el('p', 'xc-note xc-empty', 'まだ評価がありません'));
    card.firstChild.append(ttl);
    return;
  }
  const head = el('div', 'xc-head');
  const ttl = el('div', 'xc-ttl');
  ttl.append(el('h2', 'xc-title', '部長の通信簿'), el('small', 'xc-sub', b.auto ? '自動(目安)・担当の完了と手戻りから' : '4項目の平均点'));
  head.append(ttl);
  const tot = el('span', `xc-total${b.low ? ' low' : ''}`);
  tot.append(el('b', null, fmtScore(b.total)), el('small', null, '点'), el('span', `xc-d ${diffKind(b.totalDiff)}`, fmtDiff(b.totalDiff)));
  if (b.low) tot.append(el('span', 'xc-m', '⚠'));
  head.append(tot);
  const ul = el('ul', 'xc-list');
  const latestImprove = b.own ? safe(b.history[b.history.length - 1]?.improve ?? '') : '';
  // 評価の文(直す点)は自分用だけ。標準・撮影・スマホは点数の前回→最新だけ
  const whyOf = (it) => (it.diff !== null && it.diff < 0 ? `${it.label}: 前回 ${fmtScore(it.previous ?? (it.score !== null ? it.score - it.diff : null))}点 → 最新 ${fmtScore(it.score)}点(${fmtDiff(it.diff)})${latestImprove ? `\n最新の評価の「直す点」: ${latestImprove}` : ''}` : null);
  ul.append(...b.items.map((it) => scoreRow(it, true, whyOf(it))));
  const sub = el('p', 'xc-note', b.low || b.items.some((i) => i.low) ? `⚠ は ${LOW_LINE}点未満の項目です` : '各項目は10点満点・差は前回との比べです');
  const pay = payEl('xc-note xc-pay', b.total, b.auto);
  card.replaceChildren(head, ul, sub);
  const adj = adjustBox(b.bonus, b.penalty); if (adj) card.append(adj);
  if (pay) card.append(pay);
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

// ---------- 休み席(3D の席に座りきれない担当。動いていないときは「お休み中」、動いているときは作業中) ----------
const shelf = el('section', 'panel rest-shelf');
shelf.id = 'rest-shelf';
shelf.setAttribute('aria-label', '休み席');
shelf.hidden = true;
if (leftcol) leftcol.append(shelf); else host.append(shelf);
let shelfKey = '';
function renderShelf() {
  const rows = shelfMembers(snap?.members, () => true);
  const key = JSON.stringify(rows.map((m) => [m.seat, m.nickname, m.role, m.status, m.schedule ?? '']));
  if (key === shelfKey) return;
  shelfKey = key;
  shelf.hidden = rows.length === 0;
  const ul = el('ul', 'rs-list');
  for (const m of rows) {
    const li = el('li');
    const b = el('button', `rs-row s-${m.status === 'idle' ? 'idle' : m.status}`);
    b.type = 'button';
    b.dataset.seat = m.seat;
    b.append(el('b', null, nickOf(m)), el('span', 'rs-role', safe(m.role ?? '')), el('em', 'rs-st', shelfStatusText(m)));
    b.addEventListener('click', () => window.dispatchEvent(new CustomEvent('mimamori:seat-click', { detail: { seat: m.seat } })));
    li.append(b);
    ul.append(li);
  }
  shelf.replaceChildren(el('h3', null, '休み席'), ul);
}

// ---------- 社員の席(.mimamori/staff.json の名簿。働いていない人は灰色、島ごとに並べる。名簿が無い階には出さない) ----------
const staffBox = el('section', 'panel staff-board');
staffBox.id = 'staff-board';
staffBox.setAttribute('aria-label', '社員の席');
staffBox.hidden = true;
if (leftcol) leftcol.append(staffBox); else host.append(staffBox);
let staffKey = '';
let staffOpen = null; // 説明を開いている社員の名前
function renderStaff() {
  const m = staffBoardModel(snap?.staff);
  const key = JSON.stringify([m, staffOpen]);
  if (key === staffKey) return;
  staffKey = key;
  staffBox.hidden = !m;
  if (!m) { staffBox.replaceChildren(); return; }
  const box = el('div', 'sb-islands');
  for (const isl of m.islands) {
    const g = el('div', 'sb-island');
    g.append(el('h4', null, safe(isl.title)));
    const ul = el('ul', 'sb-list');
    for (const p of isl.members) {
      const li = el('li');
      const b = el('button', `sb-seat s-${p.state}`);
      b.type = 'button';
      b.dataset.name = p.name;
      b.setAttribute('aria-expanded', staffOpen === p.name ? 'true' : 'false');
      b.append(el('b', null, safe(p.name)), el('em', null, p.state === 'working' ? (p.working > 1 ? `作業中×${p.working}` : '作業中') : ''));
      b.addEventListener('click', () => { staffOpen = staffOpen === p.name ? null : p.name; renderStaff(); });
      li.append(b);
      if (staffOpen === p.name) li.append(el('p', 'sb-note', `${safe(p.note) || '(説明なし)'} / ${lastAtText(p.lastAt)}`));
      ul.append(li);
    }
    g.append(ul);
    box.append(g);
  }
  if (m.temp.length) {
    const g = el('div', 'sb-island');
    g.append(el('h4', null, '臨時'));
    const ul = el('ul', 'sb-list');
    for (const x of m.temp) { const li = el('li'); li.append(el('span', 'sb-seat s-working', `${safe(x.type)} 作業中${x.working > 1 ? `×${x.working}` : ''}`)); ul.append(li); }
    g.append(ul);
    box.append(g);
  }
  staffBox.replaceChildren(el('h3', null, `社員の席(${m.count}人)`), box);
}

function close() { openList = null; openSeat = null; openReview = null; panel.hidden = true; panel.replaceChildren(); }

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
  sec.append(el('h3', null, `平均点(${rv.reviewers.length}人の最新の点・10点満点)`));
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

// 描画で例外が出ても、中身が空の白いパネルを残さない(閉じるボタンと一言を出す)
function renderPanelSafe() {
  try { renderPanel(); } catch {
    const x = el('button', 'xp-x', '閉じる');
    x.type = 'button'; x.addEventListener('click', close);
    panel.replaceChildren(el('p', 'xp-empty', 'まだ記録がありません'), x);
  }
}
function renderListPanel() {
  const head = el('div', 'xp-head');
  const titles = el('div', 'xp-titles');
  titles.append(el('b', 'xp-name', safe(openList.title)), el('span', 'xp-role', '絵の上に出しきれない分'));
  const x = el('button', 'xp-x', '閉じる');
  x.type = 'button'; x.setAttribute('aria-label', '一覧を閉じる');
  x.addEventListener('click', close);
  head.append(titles, x);
  const body = el('div', 'xp-body');
  const sec = el('section', 'xp-sec xp-group');
  const ul = el('ul', 'xp-grp');
  const ms = openList.seats.map((s) => memberOf(s)).filter(Boolean);
  const gs = groupWorking(snap?.members ?? [], (y) => y.status === 'working');
  for (const m of ms) {
    const g = gs.get(m.seat);
    const pm = progressModel((g ? g.slow : m).progress, { own: own(), state: m.progressState, workedMin: m.workedMin, estimate: m.etaEstimate, doing: m.doing });
    const li = el('li');
    const b = el('button', 'xp-grp-b');
    b.type = 'button'; b.dataset.seat = m.seat;
    b.append(el('b', null, `${nickOf(m)}${m.role ? `（${safe(m.role)}）` : ''}${g ? `×${g.total}` : ''}`), el('span', 'xp-grp-pg', safe(STATUS[m.status] ?? '待機')), el('span', 'xp-grp-pg', safe(pm.label)));
    b.addEventListener('click', () => open(m.seat));
    li.append(b); ul.append(li);
  }
  sec.append(ul); body.append(sec);
  panel.replaceChildren(head, body);
}
function renderPanel() {
  if (openList) { renderListPanel(); return; }
  if (openReview !== null) { renderReviewPanel(); return; }
  const m = openSeat ? memberOf(openSeat) : null;
  if (!m) { if (openSeat) close(); return; }
  const isOwn = own();
  const bossNick = nickOf(memberOf('bucho') ?? { nickname: '部長' });
  const head = el('div', 'xp-head');
  const titles = el('div', 'xp-titles');
  titles.append(el('b', 'xp-name', nickOf(m)));
  if (m.role) titles.append(el('span', 'xp-role', safe(m.role)));
  const st = el('em', `xp-st s-${STATUS[m.status] ? m.status : 'idle'}`, (m.status === 'idle' || !STATUS[m.status]) && m.seat !== 'bucho' ? restLabel(m) : STATUS[m.status] ?? '待機');
  const x = el('button', 'xp-x', '閉じる');
  x.type = 'button'; x.setAttribute('aria-label', '詳細を閉じる');
  x.addEventListener('click', close);
  head.append(titles, st, x);
  const body = el('div', 'xp-body');

  // 進み具合(作業中だけ)。数字は全表示で出す。やることの一覧は自分用だけ
  if (m.status === 'working') {
    const pm = progressModel(m.progress, { own: isOwn, state: m.progressState, workedMin: m.workedMin, estimate: m.etaEstimate, doing: m.doing });
    const sec = el('section', 'xp-sec xp-pg');
    sec.append(el('h3', null, '進み具合'));
    const row = el('p', 'xp-pgrow');
    if (pm.kind === 'pct') { const bar = el('i', 'xp-pgbar'); bar.style.setProperty('--pct', `${pm.pct}%`); row.append(bar); }
    row.append(el('b', null, pm.label));
    if (pm.eta) row.append(el('span', 'xp-eta', pm.eta));
    sec.append(row);
    if (pm.current) sec.append(el('p', 'xp-doing', `いまの作業: ${safe(pm.current)}`)); // 自分用だけ(pm.current は自分用のときしか入らない)
    if (pm.todos.length) {
      const ul = el('ul', 'xp-todos');
      for (const t of pm.todos) {
        const li = el('li', `xp-todo ${t.status}`);
        li.append(el('span', 'xp-tm', t.mark), el('span', 'xp-tt', safe(t.text)), el('em', 'xp-ts', t.state));
        ul.append(li);
      }
      sec.append(ul);
    }
    body.append(sec);
  }

  // 同じ担当が同時に何人も動いているとき(札は1枚にまとめて出る): 1人ずつの作業を並べる。押すと、その人の詳細を開く
  const gm = m.status === 'working' ? groupWorking(snap?.members ?? [], (x) => x.status === 'working').get(m.seat) : null;
  if (gm) {
    const sec = el('section', 'xp-sec xp-group');
    sec.append(el('h3', null, `同時に動いている ${gm.total}人`));
    const ul = el('ul', 'xp-grp');
    gm.members.forEach((x, i) => {
      const pm = progressModel(x.progress, { own: isOwn, state: x.progressState, workedMin: x.workedMin, estimate: x.etaEstimate, doing: x.doing });
      const li = el('li', x.seat === m.seat ? 'cur' : '');
      const b = el('button', 'xp-grp-b');
      b.type = 'button';
      b.dataset.seat = x.seat;
      b.append(el('b', null, `${i + 1}人目`), el('span', 'xp-grp-pg', safe(pm.label)));
      if (pm.eta) b.append(el('span', 'xp-eta', pm.eta));
      if (pm.current) b.append(el('span', 'xp-grp-now', safe(pm.current)));
      b.addEventListener('click', () => { if (x.seat !== openSeat) open(x.seat); });
      li.append(b);
      ul.append(li);
    });
    sec.append(ul);
    body.append(sec);
  }

  // 定時の係の前回の週報(題・日時)と数字の動き。自分用の表示のときだけ(サーバーも自分用にしか送らない)
  const rep = reportModel(snap?.reportFeed, m.seat, isOwn);
  if (rep) {
    const sec = el('section', 'xp-sec xp-rep');
    sec.append(el('h3', null, '前回の週報と数字の動き'));
    if (rep.title) sec.append(el('p', 'xp-reptitle', safe(rep.title)), ...(rep.at ? [el('p', 'xp-cap', safe(rep.at))] : []));
    if (rep.numbers.length) {
      const ul = el('ul', 'xp-repnums');
      for (const n of rep.numbers) { const li = el('li'); li.append(el('span', 'xp-repl', safe(n.label)), el('b', null, safe(n.text))); ul.append(li); }
      sec.append(ul);
    }
    body.append(sec);
  }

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
        // 依頼・返事の本文(先頭600字・伏せ字済み)。自分用のデータにだけ入っている。押して開く
        if (isOwn && r.body) {
          const key = `${m.seat}|${r.t}|${r.dir}`;
          const open = bodyOpen.has(key);
          const tg = el('button', 'xp-bt', open ? '▲ 本文を閉じる' : '▼ 本文を見る');
          tg.type = 'button'; tg.setAttribute('aria-expanded', String(open));
          const bp = el('p', 'xp-body-text', safe(r.body)); bp.hidden = !open;
          tg.addEventListener('click', () => { const o = bp.hidden; bp.hidden = !o; if (o) bodyOpen.add(key); else bodyOpen.delete(key); tg.setAttribute('aria-expanded', String(o)); tg.textContent = o ? '▲ 本文を閉じる' : '▼ 本文を見る'; });
          li.append(tg, bp);
        }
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
      sec.append(el('h3', null, b.auto ? '部長の通信簿(自動(目安))' : '部長の通信簿'));
      const t = el('p', `xp-big${b.low ? ' low' : ''}`);
      t.append(el('b', null, fmtScore(b.total)), el('small', null, '点 '), el('span', `xc-d ${diffKind(b.totalDiff)}`, fmtDiff(b.totalDiff)));
      if (b.low) t.append(el('span', 'xc-m', ' ⚠ 6点未満'));
      sec.append(t);
      const pay = payEl('xp-cap xc-pay', b.total, b.auto); if (pay) sec.append(pay);
      const ul = el('ul', 'xc-list'); ul.append(...b.items.map((it) => scoreRow(it))); sec.append(ul);
      const adjB = adjustBox(b.bonus, b.penalty); if (adjB) sec.append(adjB);
      const svg = chart(b.history); if (svg) sec.append(svg);
      body.append(sec);
    } else body.append(el('p', 'xp-empty', 'まだ記録がありません'));
  } else {
    const s = staffScore(ev, m.seat);
    if (s) {
      const sec = el('section', 'xp-sec');
      sec.append(el('h3', null, s.auto ? '評価(自動(目安))' : '評価'));
      const t = el('p', `xp-big${s.low ? ' low' : ''}`);
      t.append(el('b', null, fmtScore(s.total)), el('small', null, '点 '), el('span', `xc-d ${diffKind(s.diff)}`, fmtDiff(s.diff)));
      if (s.low) t.append(el('span', 'xc-m', ' ⚠ 6点未満'));
      sec.append(t);
      const pay = payEl('xp-cap xc-pay', s.total, s.auto); if (pay) sec.append(pay);
      const pts = [];
      if (s.prevTotal !== null) pts.push({ total: s.prevTotal });
      pts.push({ total: s.total });
      const svg = chart(pts);
      if (svg) { const cap = el('p', 'xp-cap', s.prevTotal !== null ? '前回 → 最新' : '最新'); sec.append(cap, svg); }
      if (s.items.length) { const ul = el('ul', 'xc-list'); ul.append(...s.items.map((it) => scoreRow(it))); sec.append(ul); }
      const adjS = adjustBox(s.bonus, s.penalty); if (adjS) sec.append(adjS);
      if (s.own) { // 文は自分用の表示だけ
        if (s.task) sec.append(el('p', 'xp-task', `作業: ${safe(s.task)}`));
        if (s.good) sec.append(el('p', 'xp-good', `良かった点: ${safe(s.good)}`));
        if (s.improve) sec.append(el('p', 'xp-imp', `直す点: ${safe(s.improve)}`));
      }
      body.append(sec);
    } else {
      const sec = el('section', 'xp-sec');
      sec.append(el('h3', null, '評価'), el('p', 'xp-empty', 'まだ記録がありません'));
      body.append(sec);
    }
  }
  if (!body.children.length) body.append(el('p', 'xp-empty', 'まだ記録がありません')); // 何も出せなくても白い空の枠にしない
  panel.replaceChildren(head, body);
}

function open(seat) {
  if (!seat || !memberOf(seat)) return;
  openReview = null; openList = null;
  openSeat = seat;
  panel.hidden = false;
  renderPanelSafe();
  panel.querySelector('.xp-x')?.focus({ preventScroll: true });
}

window.addEventListener('mimamori:snapshot', (e) => {
  if (!e.detail) return;
  snap = e.detail;
  try { renderShelf(); renderStaff(); renderCard(); if (openSeat || openReview !== null || openList) renderPanelSafe(); } catch { /* 画面を止めない */ }
});
window.addEventListener('mimamori:review-click', (e) => {
  const i = e.detail?.i;
  if (!Number.isInteger(i)) return;
  if (openReview === i) { close(); return; }
  openSeat = null; openReview = i;
  panel.hidden = false;
  renderPanelSafe();
  panel.querySelector('.xp-x')?.focus({ preventScroll: true });
});
window.addEventListener('mimamori:overflow-click', (e) => {
  const d = e.detail;
  if (!d || !Array.isArray(d.seats)) return;
  openSeat = null; openReview = null; openList = { title: String(d.title ?? 'ほか'), seats: d.seats.map(String) };
  panel.hidden = false;
  renderPanelSafe();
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
scope.onDispose(() => { panel.remove(); card.remove(); shelf.remove(); staffBox.remove(); });
}
