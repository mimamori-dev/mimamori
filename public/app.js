// 画面の入口とハッシュの経路(ビルの画面担当)。#/ はビル、#/floor/<key> はフロア、#/floor/<key>/seat/<seat> は担当。
// データの型は lib/building-contract.mjs の BuildingSummary(/building/events の 'building')。
// ビルの SSE は 1Hz・数百バイトなので開いたままにする。フロアの SSE と 3D は floor.js が、入っている間だけ作る。
import { renderBar, renderBuilding, waitingFloors, soleFloorKey } from './building.js';

const FLOOR_KEY_RE = /^(?:fl-[0-9a-f]{10}|demo-[1-8])$/;
const $ = (s) => document.querySelector(s);
const listeners = new Set();
let latest = null;
let dirty = false;
let floorModule = null;
let mounted = null; // 入っているフロアの key
let zooming = false;
let jumpToAsk = false;

/** ビル全体のデータを受けたら呼ぶ。戻り値で登録を外す @param {(summary:object)=>void} cb */
export function onBuilding(cb) {
  listeners.add(cb);
  if (latest) { try { cb(latest); } catch { /* 画面側の失敗で他を止めない */ } }
  return () => listeners.delete(cb);
}

// ---- 経路 ----
/** @returns {{view:'building'}|{view:'floor', key:string, seat:string|null}} */
export function parseRoute(hash) {
  const m = /^#\/floor\/([^/]+)(?:\/seat\/([^/]+))?\/?$/.exec(String(hash || ''));
  if (m && FLOOR_KEY_RE.test(m[1])) return { view: 'floor', key: m[1], seat: m[2] ? decodeURIComponent(m[2]).slice(0, 40) : null };
  return { view: 'building' };
}

// ---- 描画(裏のタブでは止め、戻ったら最新を1回だけ描く) ----
function paint() {
  dirty = false;
  if (!latest) return;
  const own = document.body.classList.contains('view-own');
  renderBar($('#building-bar'), latest);
  paintFloorName();
  document.title = `${latest.company} - Mimamori`;
  renderBuilding($('#building-view'), latest, { onEnter: enterFloor, own });
}
// スマホのフロア内では、上の固定の帯に「いま見ているフロア」を出す(別のフロアの確認と取り違えないため)。許可リストの項目(階とフロア名)だけ
const shownFloor = { key: null, no: 0 };
function paintFloorName() {
  const n = $('#bb-floor');
  if (!n) return;
  const r = parseRoute(location.hash);
  const i = r.view === 'floor' && latest ? latest.floors.findIndex((f) => f.key === r.key) : -1;
  if (i < 0) { n.hidden = true; n.textContent = ''; if (r.view !== 'floor') shownFloor.key = null; return; }
  // ビルの並びは状態順(確認待ち・作業中が上)で入れ替わる。見ている間に「4F」が「1F」に変わって別のフロアへ移ったように見えないよう、入ったときの階を保つ
  if (shownFloor.key !== r.key) { shownFloor.key = r.key; shownFloor.no = i + 1; }
  n.textContent = `${shownFloor.no}F ${latest.floors[i].name}`;
  n.hidden = false;
}
// フロアが1つだけ、または今動いているフロアが1つだけなら、最初に開いたときはビルを飛ばしてそのフロアの中を開く(毎回1クリック遠回りにならないように)。
// 「ビルに戻る」(#/)の後や、ハッシュを指定して開いたときは飛ばさない
let firstSummary = true;

function openSoleFloor(summary) {
  if (!firstSummary) return;
  firstSummary = false;
  const key = soleFloorKey(summary.floors);
  if (key && FLOOR_KEY_RE.test(key) && (location.hash === '' || location.hash === '#')) location.replace(`#/floor/${key}`);
}
function accept(summary) {
  if (!summary || summary.v !== 1 || !summary.bar || !Array.isArray(summary.floors)) return;
  latest = summary;
  openSoleFloor(summary);
  for (const cb of listeners) { try { cb(summary); } catch { /* 同上 */ } }
  // フロアの中の左の欄の利用枠を、上の帯と同じ値にする(office.js が受け取る)
  if (mounted) window.dispatchEvent(new CustomEvent('mimamori:building-quota', { detail: summary.bar.quota }));
  if (document.hidden) { dirty = true; return; }
  paint();
}
function applyHidden() {
  document.documentElement.classList.toggle('tab-hidden', document.hidden);
  if (!document.hidden && dirty) paint();
}
document.addEventListener('visibilitychange', applyHidden);

// ---- ビルの SSE(1本だけ。自動でつなぎ直す) ----
let es = null;
function connect() {
  try { es?.close(); } catch { /* 閉じ済み */ }
  const conn = $('#building-conn');
  es = new EventSource('/building/events');
  es.addEventListener('building', (e) => { try { accept(JSON.parse(e.data)); if (conn) conn.textContent = ''; } catch { /* 壊れた1件は捨てる */ } });
  es.onerror = () => { if (conn) conn.textContent = '接続し直しています…'; };
}
async function firstFetch() {
  try { const r = await fetch('/building', { cache: 'no-store' }); if (r.ok) accept(await r.json()); } catch { /* SSE に任せる */ }
}

// ---- 画面の切り替え ----
const body = document.body;
function showBuilding() {
  body.classList.remove('view-floor');
  body.classList.add('view-building');
  $('#building-view').classList.remove('zooming');
  zooming = false;
  if (latest) paint();
}
// ---- エレベーターの演出: フロアの 3D を読み込む間(数秒)、真っ白な画面の代わりに出す ----
// 出す文字は固定の文と、フロア名・階の番号(許可リストの項目)だけ
let lift = null;
const LIFT_MAX_MS = 1600;
function liftEl() {
  if (lift) return lift;
  const mk = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text) n.textContent = text; return n; };
  const root = mk('div', 'lift');
  root.setAttribute('role', 'status');
  root.hidden = true;
  const box = mk('div', 'lift-box');
  const ind = mk('div', 'lift-ind');
  const doors = mk('div', 'lift-doors');
  doors.setAttribute('aria-hidden', 'true');
  doors.append(mk('i', 'lift-door'), mk('i', 'lift-door'));
  const name = mk('p', 'lift-name');
  box.append(ind, doors, mk('p', 'lift-text', 'エレベーターで移動中…'), name);
  root.append(box);
  $('#building-root').append(root);
  lift = { root, ind, name, timers: [], off: null };
  return lift;
}
function liftClear(l) { for (const t of l.timers) clearTimeout(t); l.timers = []; if (l.off) { window.removeEventListener('mimamori:snapshot', l.off); l.off = null; } }
function liftShow(key) {
  const l = liftEl();
  liftClear(l);
  const i = latest ? latest.floors.findIndex((f) => f.key === key) : -1;
  const target = i >= 0 ? i + 1 : 1;
  l.name.textContent = i >= 0 ? latest.floors[i].name : '';
  l.root.classList.remove('leaving');
  l.root.hidden = false;
  // 1階から目的の階まで、表示の数字を上げていく(多い階でも約0.7秒で着く)
  const step = Math.max(60, Math.min(200, Math.floor(700 / target)));
  for (let n = 1; n <= target; n++) l.timers.push(setTimeout(() => { l.ind.textContent = `${n}F`; }, (n - 1) * step));
  const shownAt = Date.now();
  const open = () => {
    if (l.root.hidden || l.root.classList.contains('leaving')) return;
    liftClear(l);
    l.ind.textContent = `${target}F`;
    l.root.classList.add('leaving'); // 扉が開いて消える
    l.timers.push(setTimeout(() => { l.root.hidden = true; l.root.classList.remove('leaving'); }, 480));
  };
  // フロアの最初のデータが届き、描き始めたら扉を開ける(短すぎるとちらつくので最低0.6秒は見せる)。
  // 届かなくても1.6秒で開ける(3D の読み込みを待って何秒も演出が続くと、動画の最初が空白になるため。中身は後から出てくる)。押しても飛ばせる
  l.off = () => { l.off = null; l.timers.push(setTimeout(open, Math.max(200, 600 - (Date.now() - shownAt)))); };
  window.addEventListener('mimamori:snapshot', l.off, { once: true });
  l.timers.push(setTimeout(open, LIFT_MAX_MS));
  l.root.onclick = open;
}
function liftHide() { if (!lift) return; liftClear(lift); lift.root.hidden = true; lift.root.classList.remove('leaving'); }

/** 確認カード(社長のご判断)か確認待ちの内容を、見える所へ出して強調する */
function showAsk() {
  if (!body.classList.contains('view-floor')) return;
  const t = ['#decision', '#waitbar'].map((s) => $(s)).find((n) => n && !n.hidden);
  if (!t) return;
  t.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  t.classList.add('jump-hl');
  setTimeout(() => t.classList.remove('jump-hl'), 2500);
}
async function showFloor(key) {
  body.classList.remove('view-building');
  body.classList.add('view-floor');
  if (mounted === key) return;
  liftShow(key);
  try {
    floorModule ||= await import('./floor.js');
    if (mounted) floorModule.unmountFloor();
    mounted = key;
    floorModule.mountFloor($('#floor-host'), key, { onBack: goBuilding });
    if (jumpToAsk) { jumpToAsk = false; window.addEventListener('mimamori:snapshot', () => setTimeout(showAsk, 1300), { once: true }); }
  } catch {
    mounted = null;
    liftHide();
    goBuilding();
  }
}
function leaveFloor() {
  liftHide();
  if (!mounted) return;
  try { floorModule?.unmountFloor(); } catch { /* 破棄の失敗で戻れなくならないように */ }
  mounted = null;
}
function route() {
  const r = parseRoute(location.hash);
  paintFloorName();
  if (r.view === 'floor') { void showFloor(r.key); return; }
  leaveFloor();
  showBuilding();
}
function goBuilding() { if (location.hash !== '#/') location.hash = '#/'; else route(); }

/** フロアの段を中心に約0.35秒で拡大してから入る */
function enterFloor(key, tile) {
  if (zooming || !FLOOR_KEY_RE.test(key)) return;
  jumpToAsk = /al-(waiting|approval)/.test(tile?.className || ''); // 確認待ちのフロアは、入ったあと確認カードまで直接移る
  const go = () => { location.hash = `#/floor/${key}`; };
  const view = $('#building-view');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden || body.classList.contains('narrow');
  if (calm) { go(); return; }
  zooming = true;
  const vr = view.getBoundingClientRect();
  const tr = tile.getBoundingClientRect();
  view.style.transformOrigin = `${tr.left + tr.width / 2 - vr.left}px ${tr.top + tr.height / 2 - vr.top}px`;
  view.classList.add('zooming');
  setTimeout(go, 350);
}

window.addEventListener('hashchange', route);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && body.classList.contains('view-floor') && !e.defaultPrevented && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) goBuilding();
});
$('#back-building')?.addEventListener('click', goBuilding);

// 帯の「確認待ち」: 押すと該当フロアの確認カードへ移る(複数のフロアなら一覧を出して選ぶ)
function goToAsk(key) {
  if (!FLOOR_KEY_RE.test(key)) return;
  closeWaitList();
  if (mounted === key && body.classList.contains('view-floor')) { showAsk(); return; }
  jumpToAsk = true;
  if (location.hash === `#/floor/${key}`) route(); else location.hash = `#/floor/${key}`;
}
function closeWaitList() { const l = $('#bb-waitlist'); if (l) { l.hidden = true; l.replaceChildren(); } }
$('#building-bar')?.addEventListener('click', (e) => {
  const btn = e.target.closest?.('.bb-wait-btn');
  if (!btn || !latest) return;
  const list = waitingFloors(latest);
  if (list.length === 1) { goToAsk(list[0].key); return; }
  const box = $('#bb-waitlist');
  if (!box || !list.length) return;
  if (!box.hidden) { closeWaitList(); return; }
  const head = document.createElement('p');
  head.className = 'bw-head';
  head.textContent = `確認待ちのフロア ${list.length}`;
  box.append(head);
  for (const f of list) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'bw-item'; b.setAttribute('role', 'menuitem');
    b.textContent = `${f.label}(${f.count}件)`;
    b.addEventListener('click', () => goToAsk(f.key));
    box.append(b);
  }
  box.hidden = false;
  box.querySelector('.bw-item')?.focus();
});
document.addEventListener('click', (e) => { if (!e.target.closest?.('#bb-waitlist, .bb-wait-btn')) closeWaitList(); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#bb-waitlist')?.hidden) { closeWaitList(); e.preventDefault(); } }, true);
window.addEventListener('hashchange', closeWaitList);

// スマホのフロア内: 帯は1行(戻る・フロア名・ボタン1つ)。ビル全体の数字と日報・動画・設定は、ボタンを押すと下に開く
$('#bb-more')?.addEventListener('click', () => {
  const on = body.classList.toggle('bar-open');
  $('#bb-more').setAttribute('aria-expanded', String(on));
  syncBarH();
});
window.addEventListener('hashchange', () => { body.classList.remove('bar-open'); $('#bb-more')?.setAttribute('aria-expanded', 'false'); });

// スマホ幅(760px 以下)は同じビルの絵を縮めて出す(フロアが多いときだけ縦リスト)。ここでは目印の class だけ付ける
const mq = matchMedia('(max-width: 760px)');
const narrow = () => { body.classList.toggle('narrow', mq.matches); syncBarH(); if (latest && !document.hidden) paint(); };
// スマホでは帯が折り返して高さが変わる(フロア名の行など)。確認待ちの帯・確認カードを帯の実際の高さの下に置くため、測って --bar-real に入れる
function syncBarH() {
  try {
    const bar = $('#building-bar');
    if (mq.matches && bar) document.documentElement.style.setProperty('--bar-real', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    else document.documentElement.style.removeProperty('--bar-real');
  } catch { /* 測れなくても既定の高さで動く */ }
}
if (typeof ResizeObserver === 'function' && $('#building-bar')) new ResizeObserver(syncBarH).observe($('#building-bar'));
mq.addEventListener('change', narrow);
narrow();

// 設定・日報カード・タイムラプス(使うときに初めて読み込む)
// 日報カードと設定欄は同時に開かない(重なると、カードの右上の「伏せ字済み」の印とツール実行数が隠れる)
const closeCards = () => document.querySelectorAll('.rc-modal').forEach((m) => { m.hidden = true; });
const closeSettings = () => { const s = $('#building-settings'); if (s) { s.hidden = true; s.replaceChildren(); } };
$('#building-settings-open')?.addEventListener('click', async () => {
  const box = $('#building-settings');
  if (box && !box.hidden) { closeSettings(); return; } // もう一度押すと閉じる
  closeCards();
  const { openSettings } = await import('./settings-building.js');
  openSettings(box);
});
$('#building-card-open')?.addEventListener('click', async () => {
  try {
    const r = await fetch('/building/share-snapshot', { cache: 'no-store' });
    if (!r.ok) return;
    closeSettings();
    (await import('./building-card.js')).openBuildingCard(await r.json());
  } catch { /* 取れなければ何もしない */ }
});
$('#building-timelapse')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const label = btn.textContent;
  // 書き出しに約12秒かかるので、押した後に何が起きているかをボタンの文字で伝える。結果は短い1行で出し、詳しい説明は「くわしく」を押したときだけ開く
  const toast = $('#building-toast');
  const tMain = toast?.querySelector('.bt-main'), tMore = toast?.querySelector('.bt-more'), tDetail = toast?.querySelector('.bt-detail');
  let toastTimer = 0;
  const say = (t, detail) => {
    if (!toast) return;
    clearTimeout(toastTimer);
    tMain.textContent = t || '';
    tDetail.textContent = detail || ''; tDetail.hidden = true;
    tMore.hidden = !detail; tMore.setAttribute('aria-expanded', 'false'); tMore.textContent = 'くわしく';
    toast.hidden = !t;
    if (t) toastTimer = setTimeout(() => { toast.hidden = true; }, 15000);
  };
  if (tMore && !tMore.__wired) {
    tMore.__wired = true;
    tMore.addEventListener('click', () => {
      const open = tDetail.hidden;
      tDetail.hidden = !open; tMore.setAttribute('aria-expanded', String(open)); tMore.textContent = open ? '閉じる' : 'くわしく';
      clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.hidden = true; }, open ? 45000 : 15000);
    });
  }
  const done = (t, short, detail) => { btn.textContent = t; say(short || '', detail); setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 4000); };
  if (typeof window.MediaRecorder !== 'function') { btn.disabled = true; done('この画面では動画を作れません', '動画を作れません(このブラウザは非対応です)', 'このブラウザは動画の書き出しに対応していません。PC の Chrome などで試してください'); return; }
  say('');
  btn.disabled = true;
  btn.textContent = '動画を作成中…(約12秒)';
  try {
    const r = await fetch('/building/timeline', { cache: 'no-store' });
    if (!r.ok) throw new Error('timeline');
    const blob = await (await import('./timelapse.js')).exportTimelapse(await r.json(), { fps: 30, seconds: 12 });
    const tl = await import('./timelapse.js');
    const name = 'building-timelapse.webm';
    done('保存しました', `保存しました(${name})`, tl.saveBlob(blob, name));
  } catch { done('動画を作れませんでした', '動画を作れませんでした(保存されていません)', 'もう一度押すか、別のブラウザで試してください'); }
});
$('#view-own')?.addEventListener('click', () => setTimeout(() => latest && !document.hidden && paint(), 0));

applyHidden();
route();
// 「自分用の表示」を押すと画面を読み込み直す(サーバーが送る内容が変わるため)。読み込み直した後、設定欄を開いて切り替えの結果を見せる
try {
  const re = sessionStorage.getItem('mimamori.settings.reopen');
  if (re) {
    sessionStorage.removeItem('mimamori.settings.reopen');
    closeCards();
    import('./settings-building.js').then((m) => m.openSettings($('#building-settings'), { notice: re === 'on' ? '自分用の表示を ON にしました(いま ON)' : '自分用の表示を OFF にしました(いま OFF。標準の表示です)' }));
  }
} catch { /* 開けなくても、設定ボタンから開ける */ }
connect();
void firstFetch();
