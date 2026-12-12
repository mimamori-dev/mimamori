// 「スマホで見る」のボタン・QR・URL(自分用の画面だけ)。floor.js が張るフロアのストリーム(mimamori:snapshot の remote)を読む。
// 撮影・標準・スマホの snapshot には canToggle が無い(enabled の真偽だけ)ので、このブロックは出ない。QR と URL は DOM にも作らない。
// 合言葉入りなので、QR と URL は開いて60秒たつと消す(開きっぱなしの画面を撮られても読めないように)。

export const WAIT_TAILSCALE = 'Tailscale が見つかりません。スマホと同じ Tailscale を起動してください(自動で探しています)';
export const SHOW_MS = 60_000;

/** snapshot の remote を、画面の状態にする。hidden: 出さない / off: オフ(オンにするボタン) / waiting: オンだが QR が無い / on: QR と URL */
export function remoteState(remote) {
  if (!remote || typeof remote !== 'object' || remote.canToggle !== true) return { mode: 'hidden' };
  if (remote.enabled !== true) return { mode: 'off', notice: '' };
  const notice = typeof remote.notice === 'string' ? remote.notice : '';
  return typeof remote.qrSvg === 'string' && remote.qrSvg.startsWith('<svg') ? { mode: 'on', notice, qrSvg: remote.qrSvg } : { mode: 'waiting', notice };
}
export const svgDataUrl = (svg) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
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
const closeBtn = el('button', 'ph-btn ph-close', 'QR を閉じる'); closeBtn.type = 'button';
secret.append(qr, urlRow, closeBtn);
const hideBtn = el('button', 'ph-btn ph-show', 'QR と URL を表示'); hideBtn.type = 'button';
box.append(title, onBtn, notice, msg, hideBtn, offBtn);
// 左の欄の中だと、欄の重ね合わせ・はみ出しの切り取りで浮かせられないので、画面の直下に置く(開いている間だけ見える)
document.body.append(secret);

let st = { mode: 'hidden' };
let url = null; // POST の応答か /remote-info で取る(snapshot には載らない)
let shown = false; // QR と URL を出している間だけ true
let timer = null;
let busy = false;
let tsMsg = false; // Tailscale が見つからない旨を出すか(有効にした直後、または表示を押して QR が取れなかったとき)

function clearSecret() { clearTimeout(timer); timer = null; shown = false; qr.replaceChildren(); urlRow.textContent = ''; secret.classList.remove('open'); }
function paint() {
  box.hidden = st.mode === 'hidden';
  if (st.mode === 'hidden') { clearSecret(); url = null; return; }
  onBtn.hidden = st.mode !== 'off';
  offBtn.hidden = st.mode === 'off';
  notice.textContent = st.mode === 'off' ? '' : st.notice;
  notice.hidden = !notice.textContent;
  if (st.mode === 'off') { clearSecret(); url = null; msg.textContent = ''; hideBtn.hidden = true; return; }
  // 60秒たつと snapshot から QR が消えて waiting に見えるので、押して取り直せるようにする(Tailscale の注意は、取れなかったときだけ)
  if (st.mode === 'waiting') { clearSecret(); msg.textContent = tsMsg ? WAIT_TAILSCALE : ''; hideBtn.hidden = false; return; }
  msg.textContent = '';
  if (shown) {
    const img = document.createElement('img');
    img.alt = 'スマホ用の QR コード'; img.width = 150; img.height = 150; img.src = svgDataUrl(st.qrSvg);
    qr.replaceChildren(img);
    urlRow.textContent = url ?? '';
    secret.classList.add('open');
  } else { qr.replaceChildren(); urlRow.textContent = ''; secret.classList.remove('open'); }
  hideBtn.hidden = shown;
}
function reveal() {
  shown = true;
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
  if (st.mode === 'on') reveal(); else paint();
});
offBtn.addEventListener('click', async () => {
  const r = await call('/remote/disable');
  if (r) { st = remoteState(r); clearSecret(); url = null; }
  paint();
});
closeBtn.addEventListener('click', () => { clearSecret(); paint(); });
hideBtn.addEventListener('click', async () => {
  // 60秒を過ぎると snapshot に QR が載らないので、押すたびに /remote-info で取り直す(自分用の表示だけ QR が返る)
  let j = null;
  try { j = await (await fetch('/remote-info', { cache: 'no-store' })).json(); } catch { /* 取れなければ出さない */ }
  url = typeof j?.url === 'string' ? j.url : null;
  if (typeof j?.qrSvg === 'string' && j.qrSvg.startsWith('<svg')) { st = { mode: 'on', notice: st.notice, qrSvg: j.qrSvg }; tsMsg = false; reveal(); } else { tsMsg = true; paint(); }
});
window.addEventListener('mimamori:snapshot', (e) => {
  try {
    const next = remoteState(e.detail?.remote);
    const changed = next.mode !== st.mode || next.qrSvg !== st.qrSvg || next.notice !== st.notice;
    st = next;
    if (changed) paint();
  } catch { /* 画面を止めない */ }
});
scope.onDispose(() => { clearSecret(); box.replaceChildren(); secret.remove(); });
}
