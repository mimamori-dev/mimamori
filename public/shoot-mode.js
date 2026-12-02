// 撮影モード(上の帯のボタンと、画面の端の「撮影モード中」の印)。
// この PC で開くと、サーバーが Cookie mimamori_view=own を付けて「自分用の表示」で始まる。撮影モードは std(標準の表示)。
// 見せる内容はサーバーが決めるので、切り替えたら読み込み直す。遠隔(スマホ)など Cookie が付かない画面ではボタンを出さない。
const KEY = 'mimamori_view';
const YEAR = 31536000;

/** @returns {'own'|'std'|null} */
export function viewCookie(cookie = document.cookie) {
  for (const part of String(cookie).split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === KEY && (v === 'own' || v === 'std')) return v;
  }
  return null;
}

/** 撮影モードにする(on)・戻す(off)ときの Cookie の文 */
export function cookieFor(shoot) {
  return `${KEY}=${shoot ? 'std' : 'own'}; Path=/; Max-Age=${YEAR}; SameSite=Strict`;
}

function setup() {
  const mode = viewCookie();
  if (!mode) return;
  const shoot = mode === 'std';
  const keepOwnClass = () => { if (!shoot) document.body.classList.add('view-own'); };
  document.body.classList.toggle('shoot-mode', shoot);
  keepOwnClass();
  // フロアを出ると floor.js が view-own を外すので、ビルの画面に戻ったら付け直す
  window.addEventListener('hashchange', () => setTimeout(keepOwnClass, 0));

  const btn = document.createElement('button');
  btn.id = 'shoot-mode';
  btn.type = 'button';
  btn.className = `shoot-btn${shoot ? ' on' : ''}`;
  btn.setAttribute('aria-pressed', String(shoot));
  btn.textContent = shoot ? '撮影モードを終える' : '📷 撮影モード';
  btn.title = shoot
    ? '自分用の表示(指示・発言・作業の中身・フォルダ名が出る表示)に戻します'
    : '撮影やシェアの前に押してください。決まった項目だけの標準の表示(フロア名は架空の名前か、設定で付けた名前)に切り替えます';
  // 押したらすぐ分かるよう、画面全体に「切り替え中」の幕を出してから読み込み直す(幕が描かれる前に読み込みが始まらないよう、1フレーム待つ)
  btn.addEventListener('click', () => {
    document.cookie = cookieFor(!shoot);
    btn.disabled = true;
    btn.textContent = shoot ? '戻しています…' : '切り替えています…';
    const veil = document.createElement('div');
    veil.className = `shoot-veil${shoot ? '' : ' to-shoot'}`;
    veil.setAttribute('role', 'status');
    veil.textContent = shoot ? '自分用の表示に戻しています…' : '📷 撮影モードに切り替えています…';
    document.body.append(veil);
    requestAnimationFrame(() => setTimeout(() => location.reload(), 60));
  });
  const tools = document.querySelector('#building-bar .bb-tools');
  if (tools) tools.prepend(btn); else document.body.append(btn);

  // ほかのタブで撮影モードを切り替えたら、このタブも読み込み直す(表示はつないだときに決まるため。古い表示のまま中身が流れ続けないように)
  const follow = () => { if (viewCookie() !== mode) location.reload(); };
  setInterval(follow, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) follow(); });
  window.addEventListener('focus', follow);

  if (shoot) {
    const mark = document.createElement('div');
    mark.id = 'shoot-mark';
    mark.className = 'shoot-mark';
    mark.setAttribute('role', 'status');
    mark.textContent = '📷 撮影モード中';
    document.body.append(mark);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup); else setup();
}
