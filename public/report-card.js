// 「今日のオフィス日報」シェアカード。Canvas2D で1枚の PNG を作る(外部ライブラリなし)。
// 方針: 許可リスト方式。snapshot から必要な数字と愛称・役名だけを取り出し、それ以外(ログ・ボード本文・発言・指示・cwd・transcript)は見ない。
//       すべての文字列は伏せ字の共通関数(/shared/redact.mjs = lib/redact.mjs)を通し、さらにカード側で「危ない形」を「社員」に置き換える(二重防御)。
//       金額は出さない。フォルダ名・プロジェクト名は使わない。
const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';

// 共通の伏せ字。読めなければ(古いサーバー等)この簡易版に落ちる。簡易版も「パス・鍵・タグ・メール」は消す
let redactText = (s) => String(s)
  .replace(/<[^>]*>?/g, '(伏せ字)')
  .replace(/\b(?:sk|ghp|gho|xox[abprs]|npm)[-_][A-Za-z0-9_-]{8,}/g, '(伏せ字)')
  .replace(/[A-Za-z]:[\\/][^\s]*|(?:\/home|\/Users)\/[^\s]*|~[\\/][^\s]*/g, '(伏せ字)')
  .replace(/\S+@\S+/g, '(メール)');
let termsOf = (list) => list; // 共通関数が読めない時は名前全体だけ
try {
  const mod = await import(IS_BROWSER ? '/shared/redact.mjs' : '../lib/redact.mjs');
  if (typeof mod.redactText === 'function') redactText = mod.redactText;
  if (typeof mod.nameCheckTerms === 'function') termsOf = mod.nameCheckTerms;
} catch { /* 簡易版のまま */ }

export const DEFAULT_COMPANY = 'AIオフィス';
export const FOOTER_TEXT = 'mimamori — Claude Code の作業を見守る非公式ツール';
export const NPX_TEXT = 'npx mimamori';
const PALETTE = ['#f2c879', '#8fc7e8', '#b6a4e6', '#9bd8a8', '#f0a6a6', '#e8c0e0', '#f2d49b', '#a9c4f0'];
const FORBIDDEN = /[\\/~@<>]/;

// 画像に出す文字列の最終関門。共通の伏せ字で何か変わった・危ない文字を含む・24字超は「社員」にする
export function safeText(v, fallback = '社員', max = 24) {
  if (typeof v !== 'string') return fallback;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  const r = redactText(s);
  if (r !== s || FORBIDDEN.test(r) || [...r].length > max) return fallback;
  if (blockedNames.some((n) => r.toLowerCase().includes(n))) return fallback; // 会社名などに、実際のプロジェクト名・フォルダ名を入れさせない
  return r;
}
// 画像に出してはいけない名前(プロジェクト名・フォルダ名。画面が /projects から読んで渡す)。2文字以上だけ
let blockedNames = [];
export const setBlockedNames = (list) => { blockedNames = termsOf(Array.isArray(list) ? list : []).filter((n) => typeof n === 'string' && n.trim().length >= 2).map((n) => n.trim().toLowerCase()); };
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 999999) : 0);
const colorOf = (c, i) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : PALETTE[i % PALETTE.length]);

export function fmtTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.floor(n));
}
export function fmtHM(sec) {
  const m = Math.floor(count(sec) / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// ---------- データ(許可リスト) ----------
export function buildReportData(snapshot, { company, now = Date.now() } = {}) {
  const sn = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const stats = sn.stats && typeof sn.stats === 'object' ? sn.stats : null; // M1 が足す集計。無ければ下の代替
  const board = Array.isArray(sn.board) ? sn.board : [];
  const seats = Array.isArray(sn.members) ? sn.members : [];
  const doneCards = board.filter((c) => c && c.column === 'done');

  // 出社 = idle 以外になった席(いま動いている・確認待ち・完了済みで何か仕事をした席)
  const present = seats.filter((m) => m && (m.status !== 'idle' || count(m.count) > 0));
  const members = present.map((m, i) => {
    const owned = (c) => [m.seat, m.role, m.name, m.nickname].some((k) => typeof k === 'string' && k && k === c.owner);
    return {
      nickname: safeText(m.nickname),
      role: safeText(m.role ?? m.name),
      done: doneCards.filter(owned).length,
      color: colorOf(m.color, i),
    };
  });

  const startedAt = Number(sn.counters?.startedAt);
  const elapsedFallback = Number.isFinite(startedAt) && startedAt > 0 ? (now - startedAt) / 1000 : 0;
  const tokenSrc = stats?.tokens ?? stats?.tokensApprox ?? sn.usage?.tokens?.total;
  const waiting = board.filter((c) => c && c.column === 'waiting').length + count(sn.pendingDecisions);
  return {
    company: safeText(company, DEFAULT_COMPANY),
    date: ymd(new Date(now)),
    members,
    tools: count(stats?.tools ?? sn.counters?.tools),
    delegates: count(stats?.delegates ?? sn.counters?.delegates),
    elapsedSec: Math.floor(count(stats?.elapsedSec ?? elapsedFallback)),
    done: count(stats?.done ?? doneCards.length),
    tokensApprox: typeof tokenSrc === 'number' ? fmtTokens(tokenSrc) : null,
    waiting, // 称号「ホワイト企業」の判定用の件数だけ(本文は持たない)
  };
}

// ---------- 称号・一言・MVP ----------
// 優先順は固定(上から最初に当たったもの)。境界は「以上」
export function pickTitle(data) {
  const d = data ?? {};
  if (d.tools >= 200) return '猛烈営業部';
  if (d.delegates >= 6) return '大企業';
  if (d.elapsedSec >= 3 * 3600) return '残業代請求予定';
  if (d.waiting === 0 && (d.members?.length ?? 0) >= 1) return 'ホワイト企業';
  return '本日も平常営業';
}
const QUOTES = {
  busy: ['今日はよく働いた。みんな、ありがとう。', '忙しい一日だった。明日もよろしく。', 'この調子で行こう。'],
  normal: ['まずまずの一日だった。', '堅実に進んだね。', '少しずつ前へ。'],
  quiet: ['静かな一日。明日は動くぞ。', '今日は様子見の日。', 'ゆっくり準備しよう。'],
};
export function pickQuote(data) {
  const d = data ?? {};
  const t = count(d.tools), n = t + count(d.done) + count(d.delegates);
  const tier = t >= 100 ? QUOTES.busy : t >= 10 ? QUOTES.normal : QUOTES.quiet;
  return tier[n % tier.length];
}
// MVP = done 最大。同数は名簿順で先。完了0件だけなら出さない
export function pickMvp(data) {
  let best = null;
  for (const m of data?.members ?? []) if (m.done > 0 && (!best || m.done > best.done)) best = m;
  return best;
}

// ---------- 描画 ----------
export const SIZES = { wide: { w: 1200, h: 675 }, tall: { w: 1080, h: 1350 } };
const FONT = '"Meiryo","Yu Gothic","Hiragino Sans","Noto Sans JP",sans-serif';

// opts: { size:'wide'|'tall', showTitle:true, thumb:描画できる画像|null }
export function renderReportCard(ctx, data, opts = {}) {
  const { w, h } = SIZES[opts.size] ?? SIZES.wide;
  const tall = w < h;
  const m = tall ? 64 : 56;
  // 動的な部分は組み立てる前に1つずつ関門を通す(txt の関門は組み立て後の最終確認)
  data = { ...data, company: safeText(data.company, DEFAULT_COMPANY), members: (data.members ?? []).map((p) => ({ ...p, nickname: safeText(p.nickname), role: safeText(p.role) })) };
  // 文字の出口はここだけ。必ず safeText を通して描く
  const txt = (s, x, y, o = {}) => {
    const weight = o.bold === false ? '' : 'bold ';
    let size = o.size ?? 28;
    const str = safeText(String(s ?? ''), '社員', 80);
    ctx.font = `${weight}${size}px ${FONT}`;
    ctx.fillStyle = o.color ?? '#3a2f22';
    ctx.textAlign = o.align ?? 'left';
    ctx.textBaseline = 'alphabetic';
    if (o.maxW) while (size > 12 && ctx.measureText(str).width > o.maxW) { size -= 2; ctx.font = `${weight}${size}px ${FONT}`; }
    ctx.fillText(str, x, y);
  };
  const rrect = (x, y, rw, rh, r, fill, stroke) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + rw, y, x + rw, y + rh, r); ctx.arcTo(x + rw, y + rh, x, y + rh, r);
    ctx.arcTo(x, y + rh, x, y, r); ctx.arcTo(x, y, x + rw, y, r); ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 3; ctx.stroke(); }
  };

  ctx.fillStyle = '#f6ecd9'; ctx.fillRect(0, 0, w, h);
  rrect(16, 16, w - 32, h - 32, 24, '#fffaf0', '#e8962e');

  // 見出し
  txt(`${data.company} 本日の業務日報`, m, m + 36, { size: tall ? 44 : 46, maxW: w - m * 2 - 200 });
  txt(data.date, m, m + 76, { size: 26, bold: false, color: '#7a6a52' });

  // 大きな数字4つ
  const cells = [
    ['出社人数', String(data.members.length), '人'],
    ['ツール実行', String(data.tools), '回'],
    ['稼働', fmtHM(data.elapsedSec), ''],
    ['完了タスク', String(data.done), '件'],
  ];
  const gx = m, gy = m + 110, gap = 20;
  const cols = tall ? 2 : 4, cw = (w - m * 2 - gap * (cols - 1)) / cols, ch = tall ? 190 : 150;
  cells.forEach(([label, val, unit], i) => {
    const x = gx + (i % cols) * (cw + gap), y = gy + Math.floor(i / cols) * (ch + gap);
    rrect(x, y, cw, ch, 18, '#fff', '#f0d9b0');
    txt(label, x + 20, y + 40, { size: 24, bold: false, color: '#7a6a52' });
    txt(val, x + 20, y + ch - 36, { size: tall ? 84 : 72, maxW: cw - 40 - (unit ? 40 : 0) });
    if (unit) txt(unit, x + cw - 20, y + ch - 40, { size: 26, align: 'right', color: '#7a6a52' });
  });
  let y = gy + (tall ? 2 : 1) * (ch + gap) + 6;

  // MVP
  const mvp = pickMvp(data);
  const title = opts.showTitle === false ? '' : pickTitle(data);
  rrect(m, y, w - m * 2, 96, 18, '#fff3d6');
  if (mvp) {
    ctx.beginPath(); ctx.arc(m + 52, y + 48, 26, 0, Math.PI * 2); ctx.fillStyle = mvp.color; ctx.fill();
    txt('MVP', m + 100, y + 38, { size: 22, color: '#a2701a' });
    txt(`${mvp.role} ${mvp.nickname}`, m + 100, y + 76, { size: 32, maxW: w - m * 2 - 360 });
    txt(`完了${mvp.done}件`, w - m - 24, y + 66, { size: 34, align: 'right', color: '#2f6b45' });
  } else {
    txt('MVP: まだ完了タスクがありません', m + 28, y + 60, { size: 28, bold: false, color: '#7a6a52' });
  }
  y += 96 + 24;

  // 出社社員の色アイコン(最大12 + 「+N」)
  const shown = data.members.slice(0, 12), extra = data.members.length - shown.length;
  shown.forEach((p, i) => { ctx.beginPath(); ctx.arc(m + 24 + i * 56, y + 24, 22, 0, Math.PI * 2); ctx.fillStyle = p.color; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke(); });
  if (extra > 0) txt(`+${extra}`, m + 24 + shown.length * 56 - 10, y + 36, { size: 30 });
  if (!shown.length) txt('本日の出社はありません', m, y + 34, { size: 26, bold: false, color: '#7a6a52' });
  y += 64;

  // 称号と部長の一言
  if (title) {
    rrect(m, y, tall ? w - m * 2 : 420, 64, 32, '#e8962e');
    txt(`称号: ${title}`, m + (tall ? (w - m * 2) / 2 : 210), y + 43, { size: 32, color: '#fff', align: 'center', maxW: tall ? w - m * 2 - 40 : 380 });
  }
  const qx = tall ? m : m + 450, qy = tall ? y + 110 : y + 42;
  txt(`部長「${pickQuote(data)}」`, qx, qy, { size: 26, bold: false, color: '#5a4a36', maxW: w - qx - m });

  // 3Dサムネイル(既定オフ。渡されたときだけ)
  if (opts.thumb) { try { ctx.drawImage(opts.thumb, w - m - 240, h - m - 190, 240, 135); } catch { /* 描けなければ省く */ } }

  // 隅の印と右下の署名
  ctx.save(); ctx.translate(w - m - 70, m + 54); ctx.rotate(-0.12);
  rrect(-92, -30, 184, 60, 10, null, '#c0392b');
  txt('伏せ字済み', 0, 10, { size: 28, color: '#c0392b', align: 'center' });
  ctx.restore();
  txt(FOOTER_TEXT, w - m, h - m - 6, { size: 22, bold: false, color: '#7a6a52', align: 'right' });
  txt(NPX_TEXT, w - m, h - m + 24, { size: 24, color: '#5a4a36', align: 'right' });
}

export function postText(data) {
  return `今日のうちのAI会社: 社員${data.members.length}人/ツール${data.tools}回/${fmtHM(data.elapsedSec)} #mimamori #ClaudeCode`;
}
export const fileName = (data) => `mimamori-report-${data.date.replaceAll('-', '')}.png`;

// プレビューの画像を押すと拡大(横にスクロール)・もう一度押すと元に戻す。スマホでは画像の中の文字が小さいため。画像の中身は変えない
export function makeZoomable(prev) {
  prev.classList.add('rc-zoomable');
  prev.tabIndex = 0;
  prev.setAttribute('role', 'button');
  prev.setAttribute('aria-pressed', 'false');
  prev.title = '押すと拡大します';
  const flip = () => {
    const on = prev.classList.toggle('rc-zoomed');
    prev.setAttribute('aria-pressed', String(on));
    prev.title = on ? '押すと元の大きさに戻します' : '押すと拡大します';
  };
  prev.addEventListener('click', flip);
  prev.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
}

// ---------- 画面(ブラウザだけ) ----------
if (IS_BROWSER) {
  const LS = 'mimamori.report.v1';
  const load = () => { try { return JSON.parse(localStorage.getItem(LS)) ?? {}; } catch { return {}; } };
  // 会社名は、伏せ字を通した結果だけを残す(入力した生の値を保存しない)
  const save = (o) => { try { localStorage.setItem(LS, JSON.stringify({ ...o, company: safeText(o.company, DEFAULT_COMPANY) })); } catch { /* 保存できなくても動く */ } };
  let snap = null;
  const btn = document.getElementById('rc-open');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  if (new URLSearchParams(location.search).has('demo')) {
    const b = el('div', 'rc-demo', 'デモ表示中(架空のデータです)'); b.setAttribute('role', 'status'); document.body.append(b);
  }
  if (btn) { btn.disabled = true; btn.title = 'オフィスの情報を受け取るまでお待ちください'; }
  // 会社名の欄に、実際のプロジェクト名・フォルダ名が入っていたら「AIオフィス」にする。
  // 標準の表示では /projects の名前も伏せてあって画面は本物の名前を知らないので、サーバーに「当たるか」だけを聞く(名前は受け取らない)。聞けなければ安全側(既定の名前)
  const nameHit = async (text) => {
    try {
      const r = await fetch('/name-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      return !r.ok || (await r.json()).hit !== false;
    } catch { return true; }
  };
  // 自分用の表示のときは、従来どおり /projects の名前も照合に使う(読めなければ何もしない)
  fetch('/projects', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : [])).then((list) => { setBlockedNames((Array.isArray(list) ? list : []).flatMap((p) => [p?.name, p?.folderName])); }).catch(() => {});
  window.addEventListener('mimamori:snapshot', (e) => { snap = e.detail; if (btn) { btn.disabled = false; btn.title = '今日の業務日報をカード画像にします'; } });

  const state = { company: DEFAULT_COMPANY, size: 'wide', showTitle: true, thumb: false, ...load() };
  let modal = null, canvas = null, data = null, inputCo = null;

  const draw = async () => {
    if (state.company !== DEFAULT_COMPANY && await nameHit(state.company)) { state.company = DEFAULT_COMPANY; save(state); if (inputCo) inputCo.value = ''; } // 保存済みの会社名も、描く前に確かめる
    // 自分用の表示の snapshot には本物の名前が入るので、カードは標準の表示と同じ許可リストの元データ(サーバーが組み立てたもの)から作る。取れなければ描かない
    const shared = await fetch('/share-snapshot', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!shared) { toast('カードの元データを受け取れませんでした'); return; }
    data = buildReportData(shared, { company: state.company });
    const { w, h } = SIZES[state.size] ?? SIZES.wide;
    canvas.width = w; canvas.height = h; canvas.parentNode.classList.toggle('rc-tall', h > w);
    let thumb = null;
    if (state.thumb && typeof window.mimamori?.capture3D === 'function') { try { thumb = await window.mimamori.capture3D(); } catch { thumb = null; } }
    renderReportCard(canvas.getContext('2d'), data, { size: state.size, showTitle: state.showTitle, thumb });
  };
  const toast = (t) => { modal.querySelector('.rc-msg').textContent = t; };

  function build() {
    modal = el('div', 'rc-modal'); modal.hidden = true; modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '日報カード');
    const box = el('div', 'rc-box');
    const stamp = el('div', 'rc-stamp', '承認');
    const prev = el('div', 'rc-prev'); canvas = el('canvas', 'rc-canvas'); prev.append(canvas); makeZoomable(prev);

    const f = el('div', 'rc-form');
    const lab = (t, input) => { const l = el('label', 'rc-lab'); l.append(el('span', null, t), input); return l; };
    const inCo = el('input'); inCo.type = 'text'; inCo.maxLength = 20; inCo.value = state.company === DEFAULT_COMPANY ? '' : state.company; inCo.placeholder = DEFAULT_COMPANY; inputCo = inCo;
    const note = el('p', 'rc-note', '会社名に、本名やプロジェクト名は入れないでください。');
    const sel = el('select'); for (const [k, t] of [['wide', '横長 1200x675'], ['tall', '縦長 1080x1350']]) { const o = el('option', null, t); o.value = k; sel.append(o); } sel.value = state.size;
    const ckT = el('input'); ckT.type = 'checkbox'; ckT.checked = state.showTitle;
    f.append(lab('会社名', inCo), note, lab('サイズ', sel), lab('称号を表示', ckT));
    let ckD = null;
    if (typeof window.mimamori?.capture3D === 'function') { ckD = el('input'); ckD.type = 'checkbox'; ckD.checked = state.thumb; f.append(lab('3Dの画面を載せる(部署名が写ることがあります)', ckD)); }
    const again = () => { state.company = inCo.value.trim() || DEFAULT_COMPANY; state.size = sel.value; state.showTitle = ckT.checked; state.thumb = !!ckD?.checked; save(state); draw(); };
    for (const x of [inCo, sel, ckT, ckD]) x?.addEventListener('input', again);

    const acts = el('div', 'rc-acts');
    const bSave = el('button', 'rc-btn rc-primary', '画像を保存'); bSave.type = 'button';
    bSave.onclick = () => canvas.toBlob((b) => {
      if (!b) return toast('画像を作れませんでした');
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = fileName(data); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast(`「${fileName(data)}」(${Math.max(1, Math.round(b.size / 1024))}KB)を作り、ブラウザにダウンロードを頼みました。ブラウザのダウンロード欄に「${fileName(data)}」が出て、通常は「ダウンロード」フォルダに入ります。欄に出ないときはブラウザが止めた可能性があるので、許可を確かめてもう一度押してください`);
    }, 'image/png');
    const bCopy = el('button', 'rc-btn', '画像をコピー'); bCopy.type = 'button';
    if (!(navigator.clipboard && typeof window.ClipboardItem === 'function')) bCopy.hidden = true;
    bCopy.onclick = () => canvas.toBlob(async (b) => {
      try { await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': b })]); toast('画像をコピーしました'); } catch { toast('コピーできませんでした(保存を使ってください)'); }
    }, 'image/png');
    const bText = el('button', 'rc-btn', '投稿文をコピー'); bText.type = 'button';
    bText.onclick = async () => { try { await navigator.clipboard.writeText(postText(data)); toast('投稿文をコピーしました'); } catch { toast('コピーできませんでした'); } };
    const bClose = el('button', 'rc-btn rc-close', '閉じる'); bClose.type = 'button'; bClose.onclick = close;
    acts.append(bSave, bCopy, bText, bClose);
    box.append(prev, el('p', 'rc-hint', '画像を押すと拡大・もう一度押すと元に戻ります'), f, el('p', 'rc-msg'), acts, stamp);
    modal.append(box); document.body.append(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });
  }
  function close() { modal.hidden = true; btn?.focus(); }
  async function open() {
    if (!snap) return;
    if (!modal) build();
    modal.querySelector('.rc-msg').textContent = '';
    modal.classList.remove('rc-ready'); modal.hidden = false;
    await draw();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    modal.classList.remove('rc-stamping'); void modal.offsetWidth;
    if (reduce) modal.classList.add('rc-ready');
    else { modal.classList.add('rc-stamping'); setTimeout(() => modal.classList.add('rc-ready'), 850); }
    modal.querySelector('.rc-primary').focus();
  }
  btn?.addEventListener('click', open);
}
