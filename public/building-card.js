// ビル全体の「今日の日報」カード。Canvas2D で1枚の PNG を作る(外部ライブラリなし)。
// 方針: 元データは /building/share-snapshot(サーバーが許可リストで組み立てた BuildingDaily)だけ。
//       取り出すのは 稼働フロア数・同時に働いた最大人数(その日のピーク。画面の今の人数とは別)・ツール実行数・MVPフロア・トークン量 と、社名・フロア名(設定値)。
//       文字は日報カードと同じ関門(safeText)を通す。フォルダ名・パス・金額・本文は扱わない。
import { safeText, fmtTokens, makeZoomable, FOOTER_TEXT, NPX_TEXT, SIZES, DEFAULT_COMPANY } from './report-card.js';
import { exportTimelapse, saveBlob } from './timelapse.js';

const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 9999999) : 0);

// 許可リスト: 型どおりに新しく組み立てる(渡された物のコピーはしない)
export function buildBuildingCardData(daily, { company } = {}) {
  const d = daily && typeof daily === 'object' ? daily : {};
  const tl = d.tools && typeof d.tools === 'object' ? d.tools : {};
  const mvp = d.mvp && typeof d.mvp === 'object' && count(d.mvp.toolRuns) > 0
    ? { name: safeText(d.mvp.name, '開発部'), toolRuns: count(d.mvp.toolRuns) } : null;
  return {
    company: safeText(company ?? d.company, DEFAULT_COMPANY),
    date: typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : '',
    activeFloors: count(d.activeFloors),
    staffTotal: count(d.staffTotal),
    toolRuns: count(d.toolRuns),
    tools: { read: count(tl.read), write: count(tl.write), run: count(tl.run), search: count(tl.search) },
    mvp,
    tokens: fmtTokens(count(d.tokensTotal)),
  };
}

const FONT = '"Meiryo","Yu Gothic","Hiragino Sans","Noto Sans JP",sans-serif';
const TOOL_LABELS = [['read', '読む'], ['write', '書く'], ['run', '実行'], ['search', '検索']];

export function renderBuildingCard(ctx, data, opts = {}) {
  const { w, h } = SIZES[opts.size] ?? SIZES.wide;
  const tall = w < h, m = tall ? 64 : 56;
  data = { ...data, company: safeText(data.company, DEFAULT_COMPANY) };
  const txt = (s, x, y, o = {}) => { // 文字の出口はここだけ
    let size = o.size ?? 28; const weight = o.bold === false ? '' : 'bold ';
    const str = safeText(String(s ?? ''), '社員', 80);
    ctx.font = `${weight}${size}px ${FONT}`; ctx.fillStyle = o.color ?? '#3a2f22'; ctx.textAlign = o.align ?? 'left'; ctx.textBaseline = 'alphabetic';
    if (o.maxW) while (size > 12 && ctx.measureText(str).width > o.maxW) { size -= 2; ctx.font = `${weight}${size}px ${FONT}`; }
    ctx.fillText(str, x, y);
  };
  const rrect = (x, y, rw, rh, r, fill, stroke) => {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + rw, y, x + rw, y + rh, r); ctx.arcTo(x + rw, y + rh, x, y + rh, r); ctx.arcTo(x, y + rh, x, y, r); ctx.arcTo(x, y, x + rw, y, r); ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 3; ctx.stroke(); }
  };
  ctx.fillStyle = '#f6ecd9'; ctx.fillRect(0, 0, w, h);
  rrect(16, 16, w - 32, h - 32, 24, '#fffaf0', '#e8962e');
  txt(`${data.company} 本日のビル日報`, m, m + 36, { size: tall ? 44 : 46, maxW: w - m * 2 - 200 });
  txt(data.date, m, m + 76, { size: 26, bold: false, color: '#7a6a52' });

  const cells = [['今日動いたフロア', String(data.activeFloors), 'フロア'], ['今日のピーク(同時最大)', String(data.staffTotal), '人'], ['ツール実行', String(data.toolRuns), '回']];
  const gy = m + 110, gap = 20, cols = tall ? 1 : 3, cw = (w - m * 2 - gap * (cols - 1)) / cols, ch = tall ? 150 : 130, mh = tall ? 116 : 104, rh = tall ? 40 : 32;
  cells.forEach(([label, val, unit], i) => {
    const x = m + (i % cols) * (cw + gap), y = gy + Math.floor(i / cols) * (ch + gap);
    rrect(x, y, cw, ch, 18, '#fff', '#f0d9b0');
    txt(label, x + 20, y + 36, { size: 24, bold: false, color: '#7a6a52' });
    txt(val, x + 20, y + ch - 24, { size: tall ? 84 : 64, maxW: cw - 130 });
    txt(unit, x + cw - 20, y + ch - 28, { size: 26, align: 'right', color: '#7a6a52' });
  });
  let y = gy + Math.ceil(cells.length / cols) * (ch + gap) + 6;

  rrect(m, y, w - m * 2, mh, 18, '#fff3d6');
  if (data.mvp) {
    txt('MVPフロア', m + 28, y + 32, { size: 22, color: '#a2701a' });
    txt(data.mvp.name, m + 28, y + mh - 16, { size: 32, maxW: w - m * 2 - 360 });
    txt(`ツール${data.mvp.toolRuns}回`, w - m - 24, y + mh - 28, { size: 34, align: 'right', color: '#2f6b45' });
  } else txt('MVPフロア: まだ稼働がありません', m + 28, y + 60, { size: 28, bold: false, color: '#7a6a52' });
  y += mh + 24;

  // ツールの内訳(横棒)
  const max = Math.max(1, ...Object.values(data.tools));
  TOOL_LABELS.forEach(([k, label], i) => {
    const by = y + i * rh, bw = w - m * 2 - 260;
    txt(label, m, by + 26, { size: 24, bold: false, color: '#5a4a36' });
    rrect(m + 90, by + 6, bw, 24, 12, '#f0e6d2');
    if (data.tools[k] > 0) rrect(m + 90, by + 6, Math.max(24, bw * data.tools[k] / max), 24, 12, '#e8962e');
    txt(`${data.tools[k]}回`, w - m - 24, by + 26, { size: 24, align: 'right', color: '#7a6a52' });
  });
  if (data.tokens) txt(`トークン ${data.tokens}`, m, h - m + 24, { size: 24, bold: false, color: '#7a6a52' });

  ctx.save(); ctx.translate(w - m - 70, m + 54); ctx.rotate(-0.12);
  rrect(-92, -30, 184, 60, 10, null, '#c0392b'); txt('伏せ字済み', 0, 10, { size: 28, color: '#c0392b', align: 'center' });
  ctx.restore();
  txt(FOOTER_TEXT, w - m, h - m - 6, { size: 22, bold: false, color: '#7a6a52', align: 'right' });
  txt(NPX_TEXT, w - m, h - m + 24, { size: 24, color: '#5a4a36', align: 'right' });
}

export const buildingPostText = (d) => `今日のうちのAIビル: 今日動いたのは${d.activeFloors}フロア/同時に働いた最大${d.staffTotal}人/ツール${d.toolRuns}回 #mimamori #ClaudeCode`;
export const buildingFileName = (d) => `mimamori-building-${(d.date || 'today').replaceAll('-', '')}.png`;

// ---------- 画面(ブラウザだけ) ----------
let modal = null;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export async function openBuildingCard(daily, { company } = {}) {
  if (!IS_BROWSER) return;
  const data0 = buildBuildingCardData(daily, { company });
  if (!modal) {
    let data = data0;
    modal = el('div', 'rc-modal'); modal.hidden = true; modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'ビル日報カード');
    const box = el('div', 'rc-box'), prev = el('div', 'rc-prev'), canvas = el('canvas', 'rc-canvas'); prev.append(canvas); makeZoomable(prev);
    const size = el('select'); for (const [k, t] of [['wide', '横長 1200x675'], ['tall', '縦長 1080x1350']]) { const o = el('option', null, t); o.value = k; size.append(o); }
    const form = el('div', 'rc-form'); const lab = el('label', 'rc-lab'); lab.append(el('span', null, 'サイズ'), size); form.append(lab);
    const msg = el('p', 'rc-msg'), acts = el('div', 'rc-acts');
    const btn = (t, cls, fn) => { const b = el('button', `rc-btn ${cls}`, t); b.type = 'button'; b.onclick = fn; return b; };
    const draw = () => { const { w, h } = SIZES[size.value]; canvas.width = w; canvas.height = h; prev.classList.toggle('rc-tall', h > w); renderBuildingCard(canvas.getContext('2d'), data, { size: size.value }); };
    size.addEventListener('input', draw);
    const bSave = btn('画像を保存', 'rc-primary', () => canvas.toBlob((b) => { if (!b) { msg.textContent = '画像を作れませんでした'; return; } try { msg.textContent = saveBlob(b, buildingFileName(data)); } catch { msg.textContent = '画像を作れませんでした'; } }, 'image/png'));
    const bText = btn('投稿文をコピー', '', async () => { try { await navigator.clipboard.writeText(buildingPostText(data)); msg.textContent = '投稿文をコピーしました'; } catch { msg.textContent = 'コピーできませんでした'; } });
    const bVideo = btn('タイムラプス動画を保存', '', async () => {
      if (typeof window.MediaRecorder !== 'function') { msg.textContent = 'このブラウザでは動画を書き出せません'; return; }
      bVideo.disabled = true; msg.textContent = '動画を作っています(約12秒)…';
      try {
        const r = await fetch('/building/timeline', { cache: 'no-store' });
        if (!r.ok) throw new Error('timeline');
        msg.textContent = saveBlob(await exportTimelapse(await r.json(), { fps: 30, seconds: 12 }), `mimamori-building-${(data.date || 'today').replaceAll('-', '')}.webm`);
      } catch { msg.textContent = '動画を作れませんでした。保存されていません'; } finally { bVideo.disabled = false; }
    });
    const bClose = btn('閉じる', 'rc-close', () => { modal.hidden = true; });
    acts.append(bSave, bText, bVideo, bClose); box.append(prev, el('p', 'rc-hint', '画像を押すと拡大・もう一度押すと元に戻ります'), form, msg, acts); modal.append(box); document.body.append(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) modal.hidden = true; });
    modal._redraw = (d) => { data = d; msg.textContent = ''; draw(); };
  }
  modal._redraw(data0);
  modal.classList.add('rc-ready'); modal.hidden = false;
  modal.querySelector('.rc-primary').focus();
}
