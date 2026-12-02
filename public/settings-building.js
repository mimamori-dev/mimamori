// 社名とフロア名の設定欄(ビルの画面担当)。GET/POST /building-settings と /floor-settings?floor=key(ローカルのみ。遠隔は 403)。
// 入力欄には COMPANY_NOTICE / FLOOR_NAME_NOTICE(lib/building-contract.mjs)と同じ文を必ず添える(テストで一致を確かめる)。
export const COMPANY_NOTICE = 'スクショやシェア画像に表示されます。実在の会社名は入れないでください';
export const FLOOR_NAME_NOTICE = 'スクショやシェア画像に表示されます。実在の名前は入れないでください';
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
    note.textContent = r.ok ? '保存しました' : r.status === 403 ? 'この画面からは変更できません(この PC のブラウザから開いてください)' : `保存できませんでした(エラー ${r.status})`;
  } catch { note.textContent = '保存できませんでした(通信エラー)'; }
}
function field(label, value, notice, url, makeBody, id, sub) {
  const row = el('div', 'bs-row');
  const lab = el('label', 'bs-label', label);
  const input = el('input', 'bs-input');
  input.type = 'text'; input.id = id; input.maxLength = MAX; input.value = value; input.autocomplete = 'off';
  lab.htmlFor = id;
  const noteId = `${id}-n`;
  const hint = el('p', 'bs-notice', notice); hint.id = noteId;
  input.setAttribute('aria-describedby', noteId);
  const btn = el('button', 'bs-save', '保存'); btn.type = 'button';
  const msg = el('span', 'bs-msg'); msg.setAttribute('role', 'status');
  btn.addEventListener('click', () => {
    const p = nameProblem(input.value);
    if (p) { msg.textContent = p; return; }
    void save(url, makeBody(input.value), msg);
  });
  row.append(lab);
  if (sub) row.append(el('p', 'bs-sub', sub));
  row.append(input, btn, msg, hint);
  return row;
}

const OWN_KEY = 'mimamori_view';
const ownOn = () => document.cookie.split(';').some((c) => c.trim() === `${OWN_KEY}=own`);
export const OWN_NOTE = 'ONにすると、この PC のブラウザだけ、ビルのフロアの札にフォルダ名が加わり(フォルダがあるとき)、フロアの中では実際のファイル名や指示文が出ます。シェア画像・日報・書き出すファイルは、ONでも決まった項目だけです。フロアの中の設定欄のスイッチと同じです';
/** 自分用の表示のスイッチ(フロアの中のスイッチと同じ Cookie)。切り替えると、サーバーが出す内容が変わるので読み込み直す */
function ownBlock(notice) {
  const box = el('div', 'bs-own');
  box.append(el('h3', null, '自分用の表示'));
  const b = el('button', null, `👁 自分用の表示 ${ownOn() ? 'ON' : 'OFF'}`);
  b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(ownOn()));
  b.addEventListener('click', () => {
    try { sessionStorage.setItem('mimamori.settings.reopen', ownOn() ? 'off' : 'on'); } catch { /* 使えなければ設定欄は閉じる */ }
    document.cookie = ownOn() ? `${OWN_KEY}=; Path=/; Max-Age=0; SameSite=Strict` : `${OWN_KEY}=own; Path=/; SameSite=Strict`;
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
    const kids = [head, field('社名', co.company, COMPANY_NOTICE, '/building-settings', (v) => ({ company: v }), 'bs-company'), el('h3', null, 'フロア名(プロジェクトごと)')];
    for (const [i, f] of (bld.floors || []).entries()) {
      let cur = f.name;
      try { cur = (await getJson(`/floor-settings?floor=${encodeURIComponent(f.key)}`)).name; } catch { /* 一覧の名前を使う */ }
      kids.push(field(`${i + 1}F`, cur, FLOOR_NAME_NOTICE, `/floor-settings?floor=${encodeURIComponent(f.key)}`, (v) => ({ name: v }), `bs-floor-${i}`, `ビルの画面では「${i + 1}F ${f.name}」と出ています`));
    }
    if (!(bld.floors || []).length) kids.push(el('p', 'bs-load', 'まだフロアがありません'));
    kids.push(ownBlock(notice));
    container.replaceChildren(...kids);
    if (notice) container.querySelector('.bs-own')?.scrollIntoView({ block: 'nearest' });
    else container.querySelector('input')?.focus();
  } catch (e) {
    container.replaceChildren(head, el('p', 'bs-load', e?.status === 403 ? '設定は、このサーバーを動かしている PC のブラウザからだけ変えられます' : '設定を読み込めませんでした'));
  }
}
