// 「スマホで見る」のボタン・QR・URL(自分用の画面だけ)。floor.js が張るフロアのストリーム(mimamori:snapshot の remote)を読む。
// 撮影・標準・スマホの snapshot には canToggle が無い(enabled の真偽だけ)ので、このブロックは出ない。QR と URL は DOM にも作らない。
// 合言葉入りなので、QR と URL は開いて60秒たつと消す(開きっぱなしの画面を撮られても読めないように)。

export const WAIT_TAILSCALE = 'Tailscale が見つかりません。スマホと同じ Tailscale を起動してください(自動で探しています)';
export const SHOW_MS = 60_000;
export const CHECK_TEXT = '確認しています…';
export const TIMEOUT_TEXT = 'QR をまだ出せません。応答がありません(サーバーを確認してください)';
export const INFO_WAIT_MS = 10_000; // /remote-info の返事を待つ上限。過ぎたら「応答がありません」

/** snapshot の remote を、画面の状態にする。hidden: 出さない / off: オフ(オンにするボタン) / waiting: オンだが QR が無い / on: QR と URL */
export function remoteState(remote) {
  if (!remote || typeof remote !== 'object' || remote.canToggle !== true) return { mode: 'hidden' };
  if (remote.enabled !== true) return { mode: 'off', notice: '' };
  const notice = typeof remote.notice === 'string' ? remote.notice : '';
  return typeof remote.qrSvg === 'string' && remote.qrSvg.startsWith('<svg') ? { mode: 'on', notice, qrSvg: remote.qrSvg } : { mode: 'waiting', notice };
}
export const svgDataUrl = (svg) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
export const NO_QR_TEXT = 'QR をまだ出せません。' + WAIT_TAILSCALE;
/** /remote-info の応答(取れなければ null)を、表示の結果にする。ok: QR と URL を出す / 出せないときは理由を返す(黙らない) */
export function showOutcome(info) {
  const ts = tsInfo(info);
  if (info && typeof info.qrSvg === 'string' && info.qrSvg.startsWith('<svg')) return { ok: true, url: typeof info.url === 'string' ? info.url : null, qrSvg: info.qrSvg, ...(ts ? { ts } : {}) };
  // Tailscale が原因と分かるときは、その言葉(つながっていません/ログインしてください/入っていません)を出す
  const why = ts && ts.state !== 'connected' && ts.state !== 'unknown' ? `QR をまだ出せません。${ts.message}` : null;
  return { ok: false, reason: why ?? (info ? NO_QR_TEXT : 'QR をまだ出せません。' + ERROR_TEXT.net), ...(ts ? { ts } : {}) };
}
/** /remote-info の tailscale(自分用の表示だけに届く。読むだけの状態)。無い・形が違えば null */
export function tsInfo(info) {
  const t = info && typeof info === 'object' ? info.tailscale : null;
  if (!t || typeof t.state !== 'string' || typeof t.message !== 'string') return null;
  return { state: t.state, message: t.message, address: typeof t.address === 'string' ? t.address : null };
}
/** QR の下に出す1行(つながっているときは宛先つき) */
export const tsLine = (ts) => (ts ? (ts.state === 'connected' && ts.address ? `${ts.message}(${ts.address})` : ts.message) : '');
export const ERROR_TEXT = { 409: '保存できませんでした。もう一度試してください(合言葉の置き場を確認してください)', net: 'サーバーに繋がっていません' };

export function mountRemote(scope) {
const { window, document, setTimeout } = scope.globals;
const box = document.getElementById('phone');
if (!box) return;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
box.replaceChildren();
const title = el('b', 'ph-title', 'スマホで見る');
const onBtn = el('button', 'ph-btn', 'スマホで見る(オンにする)'); onBtn.type = 'button';
const offBtn = el('button', 'ph-btn ph-off', 'オフに戻す'); offBtn.type = 'button';
const notice = el('p', 'ph-notice');
const msg = el('p', 'ph-msg'); msg.setAttribute('role', 'status');
const secret = el('div', 'ph-secret'); // QR と URL。左の欄の長さを変えないよう、開いている間だけ画面に浮かせる(CSS)
const qr = el('div', 'ph-qr');
const urlRow = el('p', 'ph-url');
const tsRow = el('p', 'ph-url ph-ts'); tsRow.setAttribute('role', 'status');
const reasonRow = el('p', 'ph-url ph-reason'); reasonRow.setAttribute('role', 'status'); reasonRow.style.lineHeight = '1.5'; // QR を出せないときの理由(押して何も出ない、をなくす)
const closeBtn = el('button', 'ph-btn ph-close', 'QR を閉じる'); closeBtn.type = 'button';
secret.append(qr, urlRow, tsRow, reasonRow, closeBtn);
const hideBtn = el('button', 'ph-btn ph-show', 'QR と URL を表示'); hideBtn.type = 'button';
box.append(title, onBtn, notice, msg, hideBtn, offBtn);
// 左の欄の中だと、欄の重ね合わせ・はみ出しの切り取りで浮かせられないので、画面の直下に置く(開いている間だけ見える)
document.body.append(secret);

let st = { mode: 'hidden' };
let url = null; // POST の応答か /remote-info で取る(snapshot には載らない)
let shown = false; // QR と URL を出している間だけ true
let timer = null;
let busy = false;
let checking = false; // /remote-info の返事待ち(二重に押させない)
let want = false; // 押したのに QR が出せなかった間 true。Tailscale が使えるようになって QR が届いたら、自動で出す
let tsNow = null; // 直近の /remote-info の Tailscale の状態(読むだけ)
let tsMsg = false; // Tailscale が見つからない旨を出すか(有効にした直後、または表示を押して QR が取れなかったとき)

function clearSecret() { clearTimeout(timer); timer = null; shown = false; want = false; qr.replaceChildren(); urlRow.textContent = ''; tsRow.textContent = ''; reasonRow.textContent = ''; secret.classList.remove('open'); }
// 出せない理由を、QR と同じ場所(画面に浮く欄)に出す。左の欄の小さな1行だけだと「何も出ない」に見えるため
function showReason(text) {
  clearSecret(); want = true;
  reasonRow.textContent = text; tsRow.textContent = ''; secret.classList.add('open');
  timer = setTimeout(() => { clearSecret(); paint(); }, SHOW_MS);
}
function paint() {
  box.hidden = st.mode === 'hidden';
  if (st.mode === 'hidden') { clearSecret(); url = null; return; }
  onBtn.hidden = st.mode !== 'off';
  offBtn.hidden = st.mode === 'off';
  notice.textContent = st.mode === 'off' ? '' : st.notice;
  notice.hidden = !notice.textContent;
  if (st.mode === 'off') { clearSecret(); url = null; msg.textContent = ''; hideBtn.hidden = true; return; }
  // 60秒たつと snapshot から QR が消えて waiting に見えるので、押して取り直せるようにする(Tailscale の注意は、取れなかったときだけ)
  if (st.mode === 'waiting') { const keep = reasonRow.textContent; if (!keep) clearSecret(); msg.textContent = tsMsg ? WAIT_TAILSCALE : ''; hideBtn.hidden = false; return; }
  msg.textContent = '';
  if (shown) {
    const img = document.createElement('img');
    img.alt = 'スマホ用の QR コード'; img.width = 150; img.height = 150; img.src = svgDataUrl(st.qrSvg);
    qr.replaceChildren(img);
    urlRow.textContent = url ?? '';
    tsRow.textContent = tsLine(tsNow);
    secret.classList.add('open');
  } else { qr.replaceChildren(); urlRow.textContent = ''; tsRow.textContent = ''; reasonRow.textContent = ''; secret.classList.remove('open'); }
  hideBtn.hidden = shown;
}
function reveal() {
  shown = true; want = false; reasonRow.textContent = '';
  clearTimeout(timer);
  timer = setTimeout(() => { clearSecret(); paint(); }, SHOW_MS);
  paint();
}
async function call(path) {
  if (busy) return null;
  busy = true; onBtn.disabled = offBtn.disabled = true; msg.textContent = '';
  try {
    const r = await fetch(path, { method: 'POST' });
    if (r.status === 403) return null; // 自分用の画面でない等。何も出さない
    const j = await r.json().catch(() => null);
    if (!r.ok) { msg.textContent = ERROR_TEXT[r.status] ?? ERROR_TEXT.net; }
    return j?.remote ?? null;
  } catch { msg.textContent = ERROR_TEXT.net; return null; } finally { busy = false; onBtn.disabled = offBtn.disabled = false; }
}
onBtn.addEventListener('click', async () => {
  const r = await call('/remote/enable');
  if (!r) return;
  url = typeof r.url === 'string' ? r.url : null;
  st = remoteState(r);
  tsMsg = st.mode === 'waiting';
  if (st.mode === 'on') reveal(); else { paint(); if (st.mode === 'waiting') { showReason(NO_QR_TEXT); void showQr(); } }
});
offBtn.addEventListener('click', async () => {
  const r = await call('/remote/disable');
  if (r) { st = remoteState(r); clearSecret(); url = null; }
  paint();
});
closeBtn.addEventListener('click', () => { clearSecret(); paint(); });
// 押すたびに /remote-info で取り直す(60秒を過ぎると snapshot に QR が載らない。自分用の表示だけ QR が返る)。取れなければ理由を出す
async function showQr() {
  if (checking) return;
  checking = true;
  // 押した瞬間に欄を開き、返事を待っていると分かるようにする(数秒何も出ないと壊れたように見えるため)
  clearSecret(); want = true; reasonRow.textContent = CHECK_TEXT; reasonRow.classList.add('checking'); secret.classList.add('open');
  const ac = new AbortController();
  let timedOut = false;
  const guard = setTimeout(() => { timedOut = true; ac.abort(); }, INFO_WAIT_MS);
  let j = null;
  try { j = await (await fetch('/remote-info', { cache: 'no-store', signal: ac.signal })).json(); } catch { /* 取れなければ理由を出す */ } finally { clearTimeout(guard); checking = false; reasonRow.classList.remove('checking'); }
  if (!secret.classList.contains('open') && !timedOut) return; // 待つ間に閉じられた
  const o = timedOut ? { ok: false, reason: TIMEOUT_TEXT } : showOutcome(j);
  url = o.ok ? o.url : null; tsNow = o.ts ?? null;
  if (o.ok) { st = { mode: 'on', notice: st.notice, qrSvg: o.qrSvg }; tsMsg = false; reveal(); } else { tsMsg = true; if (st.mode === 'on') st = { mode: 'waiting', notice: st.notice }; paint(); showReason(o.reason); }
}
hideBtn.addEventListener('click', () => { void showQr(); });
window.addEventListener('mimamori:snapshot', (e) => {
  try {
    const next = remoteState(e.detail?.remote);
    const changed = next.mode !== st.mode || next.qrSvg !== st.qrSvg || next.notice !== st.notice;
    st = next;
    if (changed) paint();
    if (want && next.mode === 'on' && !shown) void showQr(); // 押したあとで Tailscale が使えるようになった: 自動で出す
  } catch { /* 画面を止めない */ }
});
scope.onDispose(() => { clearSecret(); box.replaceChildren(); secret.remove(); });
}
