// 役員会議・株主総会の上演カード、右の欄の「議事録」。
// floor.js が張るフロアのストリーム(window の mimamori:snapshot)を読むだけ。文字はすべて textContent で入れ、自由記述は伏せ字を通す。
// 3D の席への集まり・吹き出しは office.js が mimamori:meeting-frame を受けて行う(ここは同じ場面を2Dで見せる。スマホは3Dが無いのでこれだけ)。
import { redactText } from '/shared/redact.mjs';
import { createStageTracker, minutesRows, DECISION_LABEL, KIND_LABEL, AUTO_LABEL } from './meeting-view.js';

export function mountMeeting(scope) {
const { window, document, setInterval } = scope.globals;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const safe = (t, own) => { if (!own) return String(t ?? ''); try { return redactText(String(t ?? '')); } catch { return ''; } }; // 自分用の自由記述だけ伏せ字を通す。失敗したら出さない
const host = document.querySelector('.floor-root') ?? document.body;
const feed = document.getElementById('feed');

let snap = null;
const tracker = createStageTracker();

// ---------- 上演カード(画面の下寄り。スマホは上の絵の下) ----------
const stage = el('section', 'panel mt-stage');
stage.id = 'mt-stage';
stage.setAttribute('role', 'status');
stage.setAttribute('aria-live', 'polite');
stage.hidden = true;
host.insertBefore(stage, document.getElementById('leftcol') ?? null); // スマホは担当リストのすぐ下(縦に積むため。PC は画面に固定するので置き場所は関係ない)
let frameKey = '';

function renderStage(f) {
  if (!f) { stage.hidden = true; stage.replaceChildren(); return; }
  stage.hidden = false;
  stage.dataset.kind = f.kind;
  stage.dataset.phase = f.phase;
  const head = el('div', 'mt-head');
  head.append(el('b', 'mt-kind', f.auto ? `🏛 会議(${AUTO_LABEL})` : `🏛 ${KIND_LABEL[f.kind] ?? '会議'}`));
  const n = f.turns.length;
  head.append(el('small', 'mt-prog', f.phase === 'speak' ? `${f.i + 1}/${n}` : f.phase === 'gather' ? '集まっています' : '結論'));
  const body = el('div', 'mt-body');
  if (f.phase === 'gather') {
    body.append(el('p', 'mt-wait', f.kind === 'agm' ? '社長(株主)と部長が席につきます…' : '出席者が会議室に集まっています…'));
  } else if (f.phase === 'speak') {
    const t = f.turn;
    const who = el('div', 'mt-who');
    who.append(el('b', 'mt-role', t.role));
    if (t.stance && DECISION_LABEL[t.stance]) who.append(el('span', `mt-st st-${t.stance}`, DECISION_LABEL[t.stance]));
    body.append(who, el('p', 'mt-say', safe(t.text, true)));
  } else {
    const label = f.auto ? `${AUTO_LABEL}・結論は付けません` : DECISION_LABEL[f.decision] ?? '';
    const stamp = el('div', `mt-stamp dc-${f.auto ? 'auto' : f.decision}`, label);
    stamp.setAttribute('aria-label', `結論: ${label}`);
    body.append(stamp);
    if (f.kind === 'agm') body.append(el('p', 'mt-wait', '社長(株主)が成績を確かめました'));
  }
  stage.replaceChildren(head, body);
}

function tick() {
  const list = snap?.meetings?.list;
  const st = snap?.meetings?.stage;
  const row = st && Array.isArray(list) ? list.find((m) => m?.id === st.id) : null;
  const f = tracker.frame(st, row, Date.now());
  const key = f ? `${f.id}|${f.phase}|${f.i}` : '';
  if (key === frameKey) return;
  frameKey = key;
  renderStage(f);
  window.dispatchEvent(new CustomEvent('mimamori:meeting-frame', { detail: f }));
}

// ---------- 右の欄: 議事録 ----------
const mtSec = el('section', 'mt-sec');
mtSec.id = 'mt-minutes';
mtSec.setAttribute('aria-label', '議事録');
const mount = el('div', 'mt-mount');
mount.append(mtSec);
if (feed) feed.insertBefore(mount, feed.firstChild); else host.append(mount);

const openMin = new Set(); // 開いている議事録(再描画しても開いたまま)
let minSig = '';

function renderMinutes() {
  const rows = minutesRows(snap?.meetings?.list);
  const sig = JSON.stringify(rows);
  if (sig === minSig) return;
  minSig = sig;
  const h = el('h2', 'mt-h', '議事録');
  if (!rows.length) { mtSec.replaceChildren(h, el('p', 'mt-empty', 'まだ会議はありません')); return; } // データが無くても欄は出す
  h.append(el('small', null, '新しい順'));
  const ul = el('ul', 'mt-list');
  for (const r of rows.slice(0, 20)) {
    const li = el('li', 'mt-item');
    const d = el('details', 'mt-det');
    d.open = openMin.has(r.id);
    d.addEventListener('toggle', () => { if (d.open) openMin.add(r.id); else openMin.delete(r.id); });
    const sm = el('summary', 'mt-sum');
    sm.append(el('span', 'mt-t', r.time), el('span', 'mt-k', r.kindLabel));
    if (r.decisionLabel) sm.append(el('span', `mt-d dc-${r.decision}`, r.decisionLabel));
    d.append(sm);
    const why = r.why ? safe(r.why, r.own) : '';
    if (why) d.append(el('p', 'mt-why', why));
    if (r.week) d.append(el('p', 'mt-week', `週の始まり ${r.week}`));
    const al = el('ul', 'mt-att');
    for (const a of r.attendees) {
      const ai = el('li', null);
      const top = el('div', 'mt-who');
      top.append(el('b', 'mt-role', a.role));
      if (a.stanceLabel) top.append(el('span', `mt-st st-${a.stance}`, a.stanceLabel));
      ai.append(top, el('p', 'mt-say', safe(a.text, r.own)));
      al.append(ai);
    }
    d.append(al);
    if (r.minutes) d.append(el('p', 'mt-min', safe(r.minutes, true)));
    li.append(d);
    ul.append(li);
  }
  mtSec.replaceChildren(h, ul);
}

try { renderMinutes(); } catch { /* 画面を止めない */ }
window.addEventListener('mimamori:snapshot', (e) => {
  if (!e.detail) return;
  snap = e.detail;
  try { renderMinutes(); tick(); } catch { /* 画面を止めない */ }
});
setInterval(() => { try { tick(); } catch { /* 画面を止めない */ } }, 500);
scope.onDispose(() => { stage.remove(); mount.remove(); });
}
