// ビルの絵(夜空にそびえるビル。SVG と CSS。WebGL は使わない)・上の帯・スマホのフロアリスト(ビルの画面担当)。
// 描くのは BuildingSummary(許可リスト済み)の項目だけ。文字は describeFloor が作り、textContent で入れる(innerHTML は使わない)。
// 常時のアニメーションループ(rAF)は持たない。再描画は 'building' を受けたときと、画面の大きさが変わったときだけ。
// 並び順はサーバーの順(登録順)のまま変えない。目立たせたいフロアは光・呼び鈴・吹き出しで知らせる(クリックの直前に入れ替わると、別のフロアに入ってしまうため)。
import { floorColor } from './floor-colors.js';
const SVG = 'http://www.w3.org/2000/svg';
export const FOLD_THRESHOLD = 7; // このフロア数以上のとき、休みのフロアを細くたたむ(場所はそのまま)
export const WINDOWS = 8; // 1フロアの窓の数
const STATUS_LABEL = { working: '作業中', waiting: '確認待ち', error: 'エラー', idle: '休み' };
const ALERT_LABEL = { waiting: '確認待ち', approval: '承認待ち', error: 'エラー' };
// 明かりを点ける窓の順(端から順に点けるより、働いているオフィスらしく散らす)
const LIGHT_ORDER = [1, 5, 3, 6, 0, 4, 2, 7];

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const sv = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

// ---- 純粋な関数(テストしやすいよう DOM に触れない) ----
export function fmtTokens(n) {
  const v = Number.isFinite(n) ? n : 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}
export function fmtMoney(bar) {
  if (bar.jpy != null) return `約${Math.round(bar.jpy).toLocaleString('ja-JP')}円`;
  if (bar.usd != null) return `約$${bar.usd.toFixed(2)}`;
  return '—';
}
/** 「2 / 3 フロア(休み 1)」。休みのフロアは人数が0人と出るので、数の関係を言葉で添える */
export const activeText = (b) => {
  const rest = Math.max(0, (b.floorCount | 0) - (b.activeFloors | 0));
  return `${b.activeFloors} / ${b.floorCount} フロア${rest > 0 ? `(休み ${rest})` : ''}`;
};
export const quotaText = (w) => (w && Number.isFinite(w.pct) ? `${Math.round(w.pct)}%` : '—');
/**
 * フロアの並び(サーバーの順のまま)と、たたむかどうか。フロアを抜いたり入れ替えたりはしない。
 * 7フロア以上のとき、呼び出しの無い休みのフロアは compact(細い段)にする。expanded なら全部ふつうの高さ。
 * @returns {{rows:{f:object, compact:boolean}[], folded:number, fold:boolean}}
 */
export function planRows(floors, expanded) {
  const idle = floors.filter((f) => f.status === 'idle' && !f.alert);
  const fold = floors.length >= FOLD_THRESHOLD && idle.length > 0;
  return { rows: floors.map((f) => ({ f, compact: fold && !expanded && idle.includes(f) })), folded: idle.length, fold };
}
/** 休みのフロアの開閉ボタンの言葉。「広げる」と「畳む」を対にする */
export const foldLabel = (n, expanded) => (expanded ? `休みのフロア ${n} を畳む` : `休みのフロア ${n} を広げる`);
/** 灯す窓の番号(0〜WINDOWS-1)。休みは0、そのほかは働いている担当の数だけ */
export function litWindows(f) {
  const n = f.status === 'idle' ? 0 : Math.max(0, Math.min(WINDOWS, Number.isInteger(f.staff) ? f.staff : 0));
  return LIGHT_ORDER.slice(0, n).sort((a, b) => a - b);
}
/**
 * 1フロアの段に出す文字と見た目。標準の表示で使うのは許可リストの項目(フロア名・人数・状態・呼び出しの種類と件数)と、階の番号だけ。
 * フォルダ名は自分用の表示(own)のときだけ。 @param {object} f FloorTile @param {number} level 1 始まりの階
 */
export function describeFloor(f, level, own = false) {
  const state = STATUS_LABEL[f.status] || '休み';
  const alert = ALERT_LABEL[f.alert] || null;
  const staff = Number.isInteger(f.staff) && f.staff >= 0 ? f.staff : 0;
  const d = {
    num: `${level}F`,
    name: String(f.name ?? ''),
    staff: `いま${staff}人`,
    state,
    bubble: alert ? `${alert}${f.alertCount > 1 ? ` ${f.alertCount}件` : ''}` : '',
    label: `${level}階 ${f.name}、いま${staff}人、${state}${alert ? `、${alert}` : ''}`,
    cls: `floor st-${STATUS_LABEL[f.status] ? f.status : 'idle'}${alert ? ` al-${f.alert}` : ''}`,
    lit: litWindows(f),
  };
  if (f.pc === 'run' || f.pc === 'stale') { d.pc = f.pc; d.pcText = f.pc === 'stale' ? '🎬 止まっているかも' : '🎬 書き出し中'; } // PC作業中の窓の印(固定の2語。サーバーの文字は入れない)
  if (own && f.folderName) d.folder = String(f.folderName);
  return d;
}
/** 人数の表示を、目標へ1人ずつ近づける(間隔 gapMs)。台本のデモで 3人→1人→7人 と跳ねると不具合に見えるため。prev は { n, at } か未定 */
export const STAFF_STEP_MS = 1500;
export function easeStaff(prev, target, nowMs, gapMs = STAFF_STEP_MS) {
  if (!prev || !Number.isFinite(prev.n)) return { n: target, at: nowMs };
  if (prev.n === target) return prev;
  if (nowMs - prev.at < gapMs) return prev;
  return { n: prev.n + Math.sign(target - prev.n), at: nowMs };
}
/** 画面に描く文字を全部(帯・看板・各フロア)。テストで、許可リスト以外の文字が混ざらないことを確かめる */
export function buildingTexts(summary, own = false) {
  const b = summary.bar || {};
  const q = b.quota || {};
  const out = [String(summary.company ?? ''), fmtTokens(b.tokensTotal), fmtMoney(b), quotaText(q.fiveHour), quotaText(q.sevenDay), activeText(b), `${b.waitingCount} 件`];
  summary.floors.forEach((f, i) => {
    const d = describeFloor(f, i + 1, own);
    out.push(d.num, d.name, d.staff, d.state, d.bubble, d.label, ...(d.folder ? [d.folder] : []));
  });
  return out.filter(Boolean);
}
/** 段の高さ(px)。ビルが画面に収まり、少ないフロアでも下半分が空かない大きさにする */
export function floorHeight(availPx, normal, compact, narrow = false) {
  const chrome = (narrow ? 200 : 250) + (compact ? 48 : 0); // 看板・屋上・入口・道路・余白(たたむときは開閉ボタンも)
  const room = availPx - chrome - compact * 32 - (normal + compact) * 4;
  const max = narrow ? 112 : 150;
  const min = narrow ? 50 : 56;
  return normal > 0 ? Math.round(Math.max(min, Math.min(max, room / normal))) : min;
}

// ---- 上の帯(1本だけ) ----
function stat(label, value, cls) {
  const d = el('div', `bb-stat ${cls || ''}`.trim());
  d.append(el('span', 'bb-l', label), el('b', 'bb-v', value));
  return d;
}
function meter(label, w, cls = '') {
  const d = el('div', `bb-stat bb-quota ${cls}`.trim());
  const pct = w && Number.isFinite(w.pct) ? Math.max(0, Math.min(100, w.pct)) : 0;
  const bar = el('span', 'bb-meter');
  const fill = el('i');
  fill.style.width = `${pct}%`;
  bar.append(fill);
  if (pct >= 80) d.classList.add('hot');
  d.append(el('span', 'bb-l', label), bar, el('b', 'bb-v', quotaText(w)));
  return d;
}
/** 最初に開いたとき、ビルを飛ばして直接入るフロア。フロアが1つだけか、今動いている(休みでない)フロアが1つだけのとき、その key。ほかは null */
export function soleFloorKey(floors) {
  if (!Array.isArray(floors) || !floors.length) return null;
  if (floors.length === 1) return floors[0]?.key ?? null;
  const busy = floors.filter((f) => f && f.status && f.status !== 'idle');
  return busy.length === 1 ? busy[0].key ?? null : null;
}
/** 確認待ち・承認待ちの呼び出しがあるフロア(階とフロア名と件数だけ。許可リストの項目)。帯の「確認待ち」から飛ぶ先 */
export function waitingFloors(summary) {
  const out = [];
  (summary.floors || []).forEach((f, i) => { if (f.alert === 'waiting' || f.alert === 'approval') out.push({ key: f.key, label: `${i + 1}F ${f.name}`, count: f.alertCount > 0 ? f.alertCount : 1 }); });
  return out;
}
// 帯の「確認待ち」。1件以上あって行き先のフロアが分かるときは、押せるボタンにする(押すと該当フロアへ。複数なら一覧)
function waitStat(b, summary) {
  const hasFloor = b.waitingCount > 0 && waitingFloors(summary).length > 0;
  const d = stat('確認待ち', `${b.waitingCount} 件`, `bb-wait${b.waitingCount > 0 ? ' bb-alert' : ''}`);
  if (!hasFloor) return d;
  const btn = el('button', 'bb-stat bb-wait bb-alert bb-wait-btn');
  btn.type = 'button';
  btn.title = '押すと、確認待ちのフロアへ移ります';
  btn.setAttribute('aria-haspopup', 'true');
  btn.append(...d.childNodes, el('span', 'bb-go', '▸'));
  return btn;
}
/** @param {HTMLElement} root #building-bar の中身を作り直す(1秒に1回ほど。小さいので全部入れ替える) */
export function renderBar(root, summary) {
  const b = summary.bar;
  const q = b.quota || {};
  const head = el('div', 'bb-co');
  head.append(el('b', 'bb-company', summary.company));
  // 「確認待ち」は押して移る大事な項目なので、社名のすぐ後に置く(幅が足りないとき右端の数字から隠れるため、撮影モードのボタンの陰で切れない)
  root.querySelector('.bb-main')?.replaceChildren(
    head,
    waitStat(b, summary),
    stat('トークン', fmtTokens(b.tokensTotal), 'bb-tok'),
    ...(b.jpy != null || b.usd != null ? [stat('金額の目安(全フロア)', fmtMoney(b), 'bb-money')] : []), // 撮影モード・スマホには金額を送らない(null)ので欄ごと出さない
    meter('5時間枠', q.fiveHour, 'bb-five'),
    meter('週間枠', q.sevenDay, 'bb-week'),
    stat('今 動いているフロア', activeText(b), 'bb-active'),
  );
  fitBar(root.querySelector('.bb-main'));
  root.dataset.ready = '1';
}
// PC の帯は1行。入りきらないときは、項目の途中で切れないよう、大事でない数字から丸ごと隠す(確認待ちは最後まで残す)
export const BAR_DROP_ORDER = ['.bb-active', '.bb-week', '.bb-money', '.bb-five', '.bb-tok', '.bb-co'];
function fitBar(main) {
  if (!main || document.body.classList.contains('narrow')) return;
  for (const sel of BAR_DROP_ORDER) {
    if (main.scrollWidth <= main.clientWidth + 1) break;
    const n = main.querySelector(sel);
    if (n) n.style.display = 'none';
  }
}

// ---- 背景(夜空・月・遠くの街並み)。中身は固定の絵だけ ----
function skyline() {
  const s = sv('svg', { class: 'sky-city', viewBox: '0 0 400 60', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' });
  // 決まった形の街並み(乱数を使わず、毎回同じ絵)
  const blocks = [[0, 34, 22], [20, 22, 16], [34, 40, 20], [52, 14, 14], [64, 30, 26], [88, 44, 18], [104, 26, 22], [124, 36, 14], [136, 18, 24], [158, 42, 16], [172, 28, 20], [190, 50, 12], [200, 32, 24], [222, 20, 18], [238, 38, 22], [258, 26, 16], [272, 46, 20], [290, 30, 18], [306, 16, 24], [328, 36, 18], [344, 24, 22], [364, 40, 16], [378, 28, 22]];
  for (const [x, h, w] of blocks) s.append(sv('rect', { class: 'city-b', x, y: 60 - h, width: w, height: h }));
  for (const [x, y] of [[6, 32], [24, 44], [40, 26], [70, 38], [92, 22], [110, 40], [142, 48], [162, 24], [178, 40], [204, 34], [244, 30], [276, 20], [296, 40], [332, 30], [350, 44], [368, 26], [384, 40]]) s.append(sv('rect', { class: 'city-w', x, y, width: 2, height: 2 }));
  return s;
}
function roofSvg() {
  // 屋上の設備(給水塔・アンテナ)。赤いランプだけゆっくり点滅する
  const s = sv('svg', { class: 'bld-roofgear', viewBox: '0 0 200 40', preserveAspectRatio: 'xMidYMax meet', 'aria-hidden': 'true', focusable: 'false' });
  s.append(
    sv('rect', { class: 'rg-tank', x: 18, y: 12, width: 26, height: 20, rx: 3 }),
    sv('rect', { class: 'rg-leg', x: 21, y: 32, width: 3, height: 8 }), sv('rect', { class: 'rg-leg', x: 38, y: 32, width: 3, height: 8 }),
    sv('rect', { class: 'rg-mast', x: 168, y: 4, width: 2, height: 36 }),
    sv('rect', { class: 'rg-mast', x: 162, y: 14, width: 14, height: 1.5 }),
    sv('circle', { class: 'rg-lamp', cx: 169, cy: 4, r: 2.6 }),
  );
  return s;
}
function bellSvg() {
  const s = sv('svg', { class: 'fl-bell', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
  s.append(sv('path', { d: 'M12 2c-4 0-6.5 3-6.5 7v4.5L3 17h18l-2.5-3.5V9c0-4-2.5-7-6.5-7z' }), sv('circle', { cx: 12, cy: 20.5, r: 2.4 }));
  return s;
}

// ---- 窓の中の社員(表情のある小さなキャラ。固定の絵だけで、サーバーの文字は入れない) ----
const SHIRTS = ['#6fb3e0', '#f08aa6', '#7cc792', '#f2b35a', '#a58be8', '#5cc6c0', '#ef8a6a', '#8fa4ef'];
const HAIRS = ['#4a3426', '#2b2b3a', '#8a5a2b', '#c0763a', '#5a3a5a', '#3a2a20', '#b05a3a', '#2a3a5a'];
/** 窓の吹き出し(決まった言葉だけ)。状態ごとに数秒おきに入れ替える */
export const WINDOW_SAY = {
  working: ['カタカタ…', 'できた!', 'ふむふむ', '調べ中…', 'いい感じ!', '確認中…'],
  waiting: ['社長、確認を!', 'お待ちしてます'],
  error: ['あれれ?', '直します!'],
};
/** その段で吹き出しを出す窓(灯っている窓の2つ目か1つ目)と言葉。休みは出さない */
export function windowSay(f, level, nowMs = Date.now()) {
  const lit = litWindows(f);
  const words = WINDOW_SAY[f.status];
  if (!lit.length || !words) return null;
  const k = Math.floor(nowMs / 7000) + level;
  return { win: lit[Math.min(lit.length - 1, k % 2 ? 1 : 0)], text: words[k % words.length] };
}
function charSvg(i) {
  const s = sv('svg', { class: 'chr', viewBox: '4 6 32 46', preserveAspectRatio: 'xMidYMax meet', 'aria-hidden': 'true', focusable: 'false' });
  s.style.setProperty('--shirt', SHIRTS[i % SHIRTS.length]);
  s.style.setProperty('--hair', HAIRS[(i * 3) % HAIRS.length]);
  s.append(
    sv('path', { class: 'chr-body', d: 'M5 52 Q5 36 20 35 Q35 36 35 52 Z' }),
    sv('circle', { class: 'chr-head', cx: 20, cy: 22, r: 12 }),
    sv('path', { class: 'chr-hair', d: i % 2 ? 'M7.5 22 Q7 8 20 8.5 Q33 8 32.5 22 Q29 13 20 14.5 Q12 14 7.5 22 Z' : 'M8 20 Q9 8.5 20 8.5 Q31 8.5 32 20 Q26 16 21 12.5 Q16 17 8 20 Z' }),
    sv('circle', { class: 'chr-eye', cx: 15.3, cy: 23, r: 1.7 }),
    sv('circle', { class: 'chr-eye', cx: 24.7, cy: 23, r: 1.7 }),
    sv('ellipse', { class: 'chr-cheek', cx: 12.6, cy: 27, rx: 2.2, ry: 1.3 }),
    sv('ellipse', { class: 'chr-cheek', cx: 27.4, cy: 27, rx: 2.2, ry: 1.3 }),
    sv('path', { class: 'chr-mouth', d: 'M17 28.2 Q20 31.4 23 28.2' }),
    sv('rect', { class: 'chr-pc', x: 11.5, y: 42, width: 17, height: 10, rx: 1.4 }),
    sv('circle', { class: 'chr-hand chr-hand-l', cx: 15.5, cy: 46, r: 2.6 }),
    sv('circle', { class: 'chr-hand chr-hand-r', cx: 24.5, cy: 46, r: 2.6 }),
  );
  return s;
}

// ---- フロア(ビルの1段。スマホでフロアが多いときは縦リストの1行。同じ部品) ----
function makeTile(onEnter) {
  const b = el('button', 'floor');
  b.type = 'button';
  const plate = el('span', 'fl-plate');
  const meta = el('span', 'fl-meta');
  meta.append(el('span', 'fl-staff'), el('span', 'fl-state'), el('span', 'fl-pc'));
  plate.append(el('span', 'fl-num'), el('span', 'fl-name'), meta);
  const wins = el('span', 'fl-wins');
  for (let i = 0; i < WINDOWS; i++) {
    const w = el('i', 'win');
    w.append(charSvg(i), el('span', 'win-say'));
    wins.append(w);
  }
  const bubble = el('span', 'fl-bubble');
  bubble.setAttribute('aria-hidden', 'true');
  b.append(plate, wins, bellSvg(), bubble);
  b.addEventListener('click', () => onEnter(b.dataset.key, b));
  return b;
}
function paintTile(b, f0, level, compact, own) {
  const pc = floorColor(f0.color, level - 1); // 階の順で既定の色。f0.color(プリセット id)があればそちら
  b.style.setProperty('--fb', pc.bg); b.style.setProperty('--fe', pc.edge);
  const target = Number.isInteger(f0.staff) && f0.staff >= 0 ? f0.staff : 0;
  const shown = easeStaff(b.__staff, target, Date.now());
  b.__staff = shown;
  const f = { ...f0, staff: shown.n };
  const d = describeFloor(f, level, own);
  b.dataset.key = f.key;
  b.className = `${d.cls}${compact ? ' fl-compact' : ''}`;
  b.querySelector('.fl-num').textContent = d.num;
  b.querySelector('.fl-name').textContent = d.name;
  b.querySelector('.fl-staff').textContent = d.staff;
  b.querySelector('.fl-state').textContent = d.state;
  b.querySelector('.fl-bubble').textContent = d.bubble;
  // PC作業中(書き出し中)の印: 窓の1つ目に青い画面、段の札に「書き出し中」。止まっているかもは別の色と語。固定の語だけ(サーバーの文字は入れない)
  const pcMark = d.pc ?? null;
  if (pcMark) { b.classList.add(`pc-${pcMark}`); b.querySelector('.fl-pc').textContent = d.pcText; }
  b.setAttribute('aria-label', d.label);
  const say = compact ? null : windowSay(f, level);
  b.querySelectorAll('.win').forEach((w, i) => {
    w.classList.toggle('on', d.lit.includes(i));
    w.classList.toggle('pc', !!pcMark && i === 0);
    d.say = say && say.win === i ? say.text : ''; // 決まった言葉(WINDOW_SAY)だけ
    const sp = w.querySelector('.win-say');
    if (sp && sp.textContent !== d.say) sp.textContent = d.say;
  });
  // 自分用の表示(ローカルかつ own)のときだけ、サーバーが folderName を付けてくる
  let fo = b.querySelector('.fl-folder');
  if (d.folder) { if (!fo) { fo = el('span', 'fl-folder'); b.querySelector('.fl-plate').append(fo); } fo.textContent = d.folder; } else if (fo) fo.remove();
}

function build(container, rerender) {
  const sky = el('div', 'sky');
  sky.setAttribute('aria-hidden', 'true');
  sky.append(el('i', 'sky-stars'), el('i', 'sky-stars sky-stars2'), el('i', 'sky-moon'), skyline());
  const scene = el('div', 'bld-scene');
  const bld = el('div', 'bld');
  const sign = el('div', 'bld-sign');
  const signName = el('b', 'bld-sign-name');
  sign.append(signName);
  const roof = el('div', 'bld-roof');
  roof.append(roofSvg());
  const rows = el('div', 'bld-rows');
  const lobby = el('div', 'bld-lobby');
  lobby.setAttribute('aria-hidden', 'true');
  lobby.append(el('i', 'lobby-door'), el('i', 'lobby-door'));
  const foldbar = el('div', 'bld-foldbar'); // 休みのフロアを畳む/広げるボタン。段の並びの上に置く(広げても画面の外へ出ない)
  bld.append(sign, roof, foldbar, rows, lobby);
  const street = el('div', 'bld-street');
  street.setAttribute('aria-hidden', 'true');
  scene.append(bld, street);
  container.replaceChildren(sky, scene);
  let t = 0;
  // 画面の大きさが変わったら段の高さを取り直す(連続した変化はまとめて1回)
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(rerender, 120); });
  return { signName, rows, foldbar, tiles: new Map(), expanded: false, fold: null };
}

/**
 * @param {HTMLElement} container ビルの絵を入れる要素 @param {object} summary BuildingSummary
 * @param {{onEnter?:(key:string, tile:HTMLElement)=>void, own?:boolean}} [opts]
 */
export function renderBuilding(container, summary, opts = {}) {
  const onEnter = opts.onEnter || (() => {});
  container.__opts = opts;
  container.__last = summary;
  const again = () => renderBuilding(container, container.__last, container.__opts);
  if (!container.__bld) container.__bld = build(container, again);
  const st = container.__bld;
  st.signName.textContent = summary.company;
  const { rows, folded, fold } = planRows(summary.floors, st.expanded);
  const nodes = [];
  const seen = new Set();
  let settling = false;
  rows.forEach(({ f, compact }, i) => {
    let t = st.tiles.get(f.key);
    if (!t) { t = makeTile((k, node) => onEnter(k, node)); st.tiles.set(f.key, t); }
    paintTile(t, f, i + 1, compact, opts.own);
    if (t.__staff.n !== (Number.isInteger(f.staff) && f.staff >= 0 ? f.staff : 0)) settling = true;
    seen.add(f.key);
    nodes.push(t);
  });
  for (const [k, t] of st.tiles) if (!seen.has(k)) { t.remove(); st.tiles.delete(k); }
  nodes.reverse(); // 第1開発部(サーバーの最初)を一番下の階にして、上へ積む
  if (!nodes.length) nodes.push(el('p', 'bld-empty', 'Claude Code が動いているプロジェクトがまだ見つかっていません'));
  const cur = Array.from(st.rows.children);
  if (cur.length !== nodes.length || cur.some((n, i) => n !== nodes[i])) st.rows.replaceChildren(...nodes); // 同じ並びなら触らない(押している途中のボタンを壊さない)
  // 開閉ボタンは段の並びの上に置く(段の並びには入れない)
  if (fold) {
    if (!st.fold) {
      st.fold = el('button', 'fold');
      st.fold.type = 'button';
      st.fold.addEventListener('click', () => { st.expanded = !st.expanded; again(); });
      st.foldbar.append(st.fold);
    }
    st.fold.textContent = foldLabel(folded, st.expanded);
    st.fold.setAttribute('aria-expanded', String(st.expanded));
  } else if (st.fold) { st.fold.remove(); st.fold = null; }
  const narrow = document.body.classList.contains('narrow');
  // スマホ幅では常にフロアの縦リストにする(README・仕様どおり。窓4列のビルの絵は PC 用)
  container.classList.toggle('bld-list', narrow);
  clearTimeout(container.__settle);
  if (settling) container.__settle = setTimeout(again, STAFF_STEP_MS); // 人数の表示がまだ目標に着いていないので、次の1歩を描く
  const compactN = rows.filter((r) => r.compact).length;
  const avail = Math.max(360, window.innerHeight - Math.max(0, container.offsetTop));
  container.style.setProperty('--scene-h', `${avail}px`);
  container.style.setProperty('--fh', `${floorHeight(avail, rows.length - compactN, compactN, narrow)}px`);
  container.dataset.floors = String(summary.floors.length);
  container.dataset.shown = String(rows.length - compactN);
}
