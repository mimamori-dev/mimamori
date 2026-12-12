// 社名とフロア名の設定欄(ビルの画面担当)。GET/POST /building-settings と /floor-settings?floor=key(ローカルのみ。遠隔は 403)。
// 入力欄には COMPANY_NOTICE / FLOOR_NAME_NOTICE(lib/building-contract.mjs)と同じ文を必ず添える(テストで一致を確かめる)。
export const COMPANY_NOTICE = 'スクショやシェア画像に表示されます。実在の会社名は入れないでください';
export const FLOOR_NAME_NOTICE = 'スクショやシェア画像に表示されます。実在の名前は入れないでください';
import { FLOOR_COLORS, floorColor } from './floor-colors.js';
const MAX = 20;
// eslint-disable-next-line no-control-regex
const BAD = /[\u0000-\u001f\u007f-\u009f/\\:]/;

/** サーバーと同じ形(1〜20文字、前後の空白なし、制御文字と / \ : なし) @returns {string|null} 誤りの説明。null なら合格 */
export function nameProblem(v) {
  if (typeof v !== 'string' || v.trim() !== v || [...v].length < 1) return '1〜20文字で入力してください(前後の空白は使えません)';
  if ([...v].length > MAX) return '20文字までです';
  if (BAD.test(v)) return '使えない文字(/ \\ : と制御文字)が入っています';
  return null;
}

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const j = { 'Content-Type': 'application/json' };

async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (r.status === 403) throw Object.assign(new Error('remote'), { status: 403 });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
async function save(url, body, note) {
  note.textContent = '保存中…';
  try {
    const r = await fetch(url, { method: 'POST', headers: j, body: JSON.stringify(body) });
    note.classList.toggle('bs-ok', r.ok);
    let saved = null;
    if (r.ok) { try { saved = await r.json(); } catch { /* 本文が無くても保存は済み */ } }
    note.textContent = r.ok ? '✓ 保存しました' : r.status === 403 ? 'この画面からは変更できません(この PC のブラウザから開いてください)' : `保存できませんでした(エラー ${r.status})`;
    return saved;
  } catch { note.textContent = '保存できませんでした(通信エラー)'; return null; }
}
function field(label, value, notice, url, makeBody, id, sub, { allowEmpty = false, placeholder = '' } = {}) {
  const row = el('div', 'bs-row');
  const lab = el('label', 'bs-label', label);
  const input = el('input', 'bs-input');
  input.type = 'text'; input.id = id; input.maxLength = MAX; input.value = value; input.autocomplete = 'off';
  if (placeholder) input.placeholder = placeholder;
  lab.htmlFor = id;
  const noteId = `${id}-n`;
  const hint = el('p', 'bs-notice', notice); hint.id = noteId;
  input.setAttribute('aria-describedby', noteId);
  const btn = el('button', 'bs-save', '保存'); btn.type = 'button';
  const msg = el('span', 'bs-msg'); msg.setAttribute('role', 'status');
  btn.addEventListener('click', () => {
    msg.classList.remove('bs-ok');
    const p = allowEmpty && input.value.trim() === '' ? null : nameProblem(input.value);
    if (p) { msg.textContent = p; return; }
    void save(url, makeBody(input.value), msg).then((s) => { if (s && typeof s.company === 'string' && input.value.trim() === '') input.value = s.company; }); // 空欄で保存したら、戻った名前を入れる(CM-07)
  });
  row.append(lab);
  if (sub) row.append(el('p', 'bs-sub', sub));
  row.append(input, btn, msg, hint);
  return row;
}

/** フロアの色の選択(プリセット)。「おまかせ」は階の順に自動で割り当てる。保存は /floor-settings に { color: id } を送る(空文字はおまかせ) */
function colorField(url, current, index, id) {
  const row = el('div', 'bs-row');
  const lab = el('label', 'bs-label', `${index + 1}Fの色`); lab.htmlFor = id;
  const sel = el('select', 'bs-input bs-color-sel'); sel.id = id; sel.dataset.index = String(index);
  const auto = el('option', null, `おまかせ(${floorColor('', index).name})`); auto.value = '';
  sel.append(auto);
  for (const c of FLOOR_COLORS) { const o = el('option', null, c.name); o.value = c.id; sel.append(o); }
  sel.value = FLOOR_COLORS.some((c) => c.id === current) ? current : '';
  const sw = el('i', 'bs-swatch'); sw.setAttribute('aria-hidden', 'true');
  const paint = () => { const c = floorColor(sel.value, index); sw.style.background = c.bg; sw.style.borderColor = c.edge; };
  paint();
  const btn = el('button', 'bs-save', '保存'); btn.type = 'button';
  const msg = el('span', 'bs-msg'); msg.setAttribute('role', 'status');
  sel.addEventListener('change', paint);
  btn.addEventListener('click', () => void save(url, { color: sel.value }, msg));
  const dup = el('p', 'bs-dup'); dup.setAttribute('role', 'status'); dup.hidden = true;
  row.append(lab, sel, btn, sw, msg, dup);
  return row;
}
/** ほかのフロアと同じ色を選んでいたら、その行に知らせる(区別しにくくなるため。保存は止めない) @param {{index:number, value:string}[]} picks @returns {Map<number, number[]>} 行 → 同じ色の階(1 始まり) */
export function sameColorFloors(picks) {
  const out = new Map();
  const ids = picks.map((p) => floorColor(p.value, p.index).id);
  picks.forEach((p, i) => {
    const same = picks.filter((q, k) => k !== i && ids[k] === ids[i]).map((q) => q.index + 1);
    if (same.length) out.set(p.index, same);
  });
  return out;
}
function watchSameColor(container) {
  const sels = [...container.querySelectorAll('.bs-color-sel')];
  const check = () => {
    const dups = sameColorFloors(sels.map((s) => ({ index: Number(s.dataset.index), value: s.value })));
    for (const s of sels) {
      const d = s.parentElement?.querySelector('.bs-dup');
      const same = dups.get(Number(s.dataset.index));
      if (!d) continue;
      d.hidden = !same;
      d.textContent = same ? `${same.map((n) => `${n}F`).join('・')}と同じ色です。ビルの絵で見分けやすいよう、別の色がおすすめです` : '';
    }
  };
  for (const s of sels) s.addEventListener('change', check);
  check();
}

const OWN_KEY = 'mimamori_view';
const ownOn = () => document.cookie.split(';').some((c) => c.trim() === `${OWN_KEY}=own`);
export const OWN_NOTE = 'この PC で開くと最初は ON です。ON の間は、この PC のブラウザだけ、フロア名に開いたフォルダの名前を使い(名前を付けていないフロア)、フロアの中では実際のファイル名や指示文が出ます。OFF は撮影モード(上の帯の「撮影モード」と同じ)です。シェア画像・日報・タイムラプス・スマホは、ONでも決まった項目だけで、フォルダ名は出ません';
export const FLOOR_NAME_EMPTY = '空欄にして保存すると、付けた名前を外します(撮影モードでは「第N開発部」、自分用の表示ではフォルダ名に戻ります)';
export const FLOOR_NAME_GUIDE = 'フロアごとに名前を付けられます。付けた名前は撮影モードでも表示されます(シェア画像・日報・タイムラプス・スマホにも出ます)。付けないときは、自分用の表示ではフォルダ名、撮影モードなどでは「第N開発部」です';
/** 自分用の表示のスイッチ(フロアの中のスイッチと同じ Cookie)。切り替えると、サーバーが出す内容が変わるので読み込み直す */
function ownBlock(notice) {
  const box = el('div', 'bs-own');
  box.append(el('h3', null, '自分用の表示'));
  const b = el('button', null, `👁 自分用の表示 ${ownOn() ? 'ON' : 'OFF'}`);
  b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(ownOn()));
  b.addEventListener('click', () => {
    try { sessionStorage.setItem('mimamori.settings.reopen', ownOn() ? 'off' : 'on'); } catch { /* 使えなければ設定欄は閉じる */ }
    document.cookie = `${OWN_KEY}=${ownOn() ? 'std' : 'own'}; Path=/; Max-Age=31536000; SameSite=Strict`;
    location.reload();
  });
  const st = el('p', 'bs-own-state', notice || `いま ${ownOn() ? 'ON' : 'OFF'}`); st.setAttribute('role', 'status');
  box.append(b, st, el('p', null, OWN_NOTE));
  return box;
}

/** @param {HTMLElement} container */
export async function openSettings(container, { notice = '' } = {}) {
  container.hidden = false;
  container.replaceChildren(el('p', 'bs-load', '読み込み中…'));
  const head = el('div', 'bs-head');
  const close = el('button', 'bs-close', '閉じる'); close.type = 'button';
  close.addEventListener('click', () => { container.hidden = true; container.replaceChildren(); });
  head.append(el('h2', null, 'ビルの設定'), close);
  try {
    const [co, bld] = await Promise.all([getJson('/building-settings'), getJson('/building')]);
    const kids = [head, field('社名', co.company, COMPANY_NOTICE, '/building-settings', (v) => ({ company: v }), 'bs-company', undefined, { allowEmpty: true }), el('h3', null, 'フロア名(プロジェクトごとに付けられます)'), el('p', 'bs-sub', FLOOR_NAME_GUIDE)];
    for (const [i, f] of (bld.floors || []).entries()) {
      let cur = f.name; let col = f.color;
      try { const fs = await getJson(`/floor-settings?floor=${encodeURIComponent(f.key)}`); cur = fs.name; col = fs.color ?? col; } catch { /* 一覧の名前を使う */ }
      kids.push(field(`${i + 1}F`, cur, FLOOR_NAME_NOTICE, `/floor-settings?floor=${encodeURIComponent(f.key)}`, (v) => ({ name: v.trim() }), `bs-floor-${i}`, `ビルの画面では「${i + 1}F ${f.name}」と出ています。${FLOOR_NAME_EMPTY}`, { allowEmpty: true, placeholder: '空欄で保存すると元の名前に戻ります' }));
      kids.push(colorField(`/floor-settings?floor=${encodeURIComponent(f.key)}`, col, i, `bs-color-${i}`));
    }
    if (!(bld.floors || []).length) kids.push(el('p', 'bs-load', 'まだフロアがありません'));
    kids.push(ownBlock(notice));
    container.replaceChildren(...kids);
    watchSameColor(container);
    if (notice) container.querySelector('.bs-own')?.scrollIntoView({ block: 'nearest' });
    else container.querySelector('input')?.focus();
  } catch (e) {
    container.replaceChildren(head, el('p', 'bs-load', e?.status === 403 ? '設定は、このサーバーを動かしている PC のブラウザからだけ変えられます' : '設定を読み込めませんでした'));
  }
}
