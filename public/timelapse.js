// ビルの1日を「窓の明かり」のタイムラプス動画(webm)にする。外部ライブラリなし。
// 方針: 元データは /building/timeline(許可リスト版)の「フロア名と0〜3の整数144個」だけ。
//       フロア名は日報カードと同じ関門(safeText)を通し、窓の明かりの強さ以外の情報は描かない。
import { safeText } from './report-card.js';

export const SLOTS = 144; // 10分 x 144 = 1日
const clampLevel = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(3, Math.round(v))) : 0);

// 形の合わないデータは空の明かりにそろえる(最大フロア数も絞る)
export function sanitizeTimeline(timeline, maxFloors = 40) {
  const t = timeline && typeof timeline === 'object' ? timeline : {};
  const date = typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : '';
  const floors = (Array.isArray(t.floors) ? t.floors : []).slice(0, maxFloors).map((f, i) => {
    const raw = Array.isArray(f?.slots) ? f.slots : [];
    return { name: safeText(f?.name, `第${i + 1}開発部`), slots: Array.from({ length: SLOTS }, (_, k) => clampLevel(raw[k])) };
  });
  return { date, floors };
}

// 窓ごとに決まった並び(同じ窓はいつも同じ順で点く)。0〜1
const winRank = (fi, wi) => { let h = Math.imul(fi + 1, 73856093) ^ Math.imul(wi + 1, 19349663); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const LIT_RATIO = [0, 0.3, 0.65, 1.01];
export const isLit = (level, fi, wi) => winRank(fi, wi) < LIT_RATIO[clampLevel(level)];
export const clockLabel = (slot) => { const m = Math.max(0, Math.min(SLOTS - 1, slot)) * 10; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

const FONT = '"Meiryo","Yu Gothic","Hiragino Sans","Noto Sans JP",sans-serif';
export const WINDOWS_PER_FLOOR = 12;

// progress: 0〜1(1日のどこか)。ctx は Canvas2D(テストでは見本でも可)
export function drawTimelapseFrame(ctx, tl, progress, { w = 1280, h = 720 } = {}) {
  const slot = Math.max(0, Math.min(SLOTS - 1, Math.floor(progress * SLOTS)));
  const night = slot < 36 || slot >= 120; // 6時前と20時以降は夜空
  ctx.fillStyle = night ? '#0e1426' : '#233a5e'; ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#e8eefc'; ctx.font = `bold 40px ${FONT}`; ctx.textAlign = 'left';
  ctx.fillText('ビルの1日', 48, 76);
  ctx.font = `28px ${FONT}`; ctx.fillStyle = '#9db0d6'; ctx.fillText(tl.date || '', 48, 114);
  ctx.font = `bold 64px ${FONT}`; ctx.fillStyle = '#ffd36b'; ctx.textAlign = 'right'; ctx.fillText(clockLabel(slot), w - 48, 90);

  const n = Math.max(1, tl.floors.length);
  const top = 150, bottom = h - 80, bw = Math.min(w - 96, 900), bx = (w - bw) / 2;
  const fh = Math.min(110, (bottom - top) / n);
  const by = bottom - fh * n;
  ctx.fillStyle = '#161d33'; ctx.fillRect(bx - 12, by - 12, bw + 24, fh * n + 24);
  tl.floors.forEach((f, fi) => {
    const y = by + fi * fh, level = f.slots[slot];
    ctx.fillStyle = '#9db0d6'; ctx.font = `${Math.max(12, Math.min(22, fh * 0.4))}px ${FONT}`; ctx.textAlign = 'left';
    ctx.fillText(f.name, bx + 8, y + fh * 0.62);
    const ox = bx + bw * 0.28, ww = (bw * 0.7) / WINDOWS_PER_FLOOR;
    for (let wi = 0; wi < WINDOWS_PER_FLOOR; wi++) {
      const lit = isLit(level, fi, wi);
      ctx.fillStyle = lit ? (level >= 3 ? '#ffe08a' : '#f5c04e') : '#222b46';
      ctx.fillRect(ox + wi * ww + 3, y + fh * 0.12, ww - 6, fh * 0.76);
    }
  });
  ctx.fillStyle = '#9db0d6'; ctx.font = `22px ${FONT}`; ctx.textAlign = 'right';
  ctx.fillText('mimamori — Claude Code の作業を見守る非公式ツール', w - 48, h - 32);
}

// webm の Blob を返す。deps は試験用(偽の時計・偽の録画器)
export async function exportTimelapse(timeline, { fps = 30, seconds = 12, width = 1280, height = 720, deps = {} } = {}) {
  const g = typeof window !== 'undefined' ? window : globalThis;
  const Recorder = deps.MediaRecorder ?? g.MediaRecorder;
  if (typeof Recorder !== 'function') throw new Error('この環境では動画を書き出せません');
  const canvas = deps.canvas ?? (() => { const c = document.createElement('canvas'); c.width = width; c.height = height; return c; })();
  const ctx = canvas.getContext('2d');
  const tl = sanitizeTimeline(timeline);
  const setTimer = deps.setInterval ?? g.setInterval.bind(g), clearTimer = deps.clearInterval ?? g.clearInterval.bind(g);
  const stream = canvas.captureStream(fps);
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => typeof Recorder.isTypeSupported !== 'function' || Recorder.isTypeSupported(m)) ?? 'video/webm';
  const rec = new Recorder(stream, { mimeType: mime, videoBitsPerSecond: 3_000_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve, reject) => { rec.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' })); rec.onerror = () => reject(new Error('録画に失敗しました')); });
  const total = Math.max(1, Math.round(fps * seconds));
  let frame = 0;
  drawTimelapseFrame(ctx, tl, 0, { w: canvas.width, h: canvas.height });
  rec.start();
  const timer = setTimer(() => {
    frame++;
    drawTimelapseFrame(ctx, tl, Math.min(frame / total, 0.9999), { w: canvas.width, h: canvas.height });
    if (frame >= total) { clearTimer(timer); try { rec.stop(); } catch { /* 止まっていれば何もしない */ } }
  }, 1000 / fps);
  return done;
}

// 書き出した Blob をダウンロードさせる。ブラウザは「保存が終わった」を知らせてくれないので、
// 中身が空でないことを確かめ、ダウンロードの開始まで成功にする(空なら失敗として投げる)。
// 戻り値の文は、保存先がブラウザの設定で決まることも伝える
export function saveBlob(blob, name, { doc = typeof document !== 'undefined' ? document : null, url = typeof URL !== 'undefined' ? URL : null } = {}) {
  if (!blob || !(blob.size > 0)) throw new Error('empty');
  if (!doc || !url?.createObjectURL) throw new Error('no-dom');
  const a = doc.createElement('a');
  a.href = url.createObjectURL(blob);
  a.download = name;
  a.rel = 'noopener';
  doc.body.append(a); // body に付けないと押しても動かないブラウザがある
  a.click();
  a.remove();
  setTimeout(() => url.revokeObjectURL(a.href), 10000);
  // 確かめたのは「中身のあるファイルを作り、ダウンロードを始めた」ところまで。保存が終わったかは分からないので、そう書く
  return `「${name}」(${Math.max(1, Math.round(blob.size / 1024))}KB)を作り、ブラウザにダウンロードを頼みました。ブラウザのダウンロード欄に「${name}」が出て、通常は「ダウンロード」フォルダに入ります。欄に出ないときはブラウザが止めた可能性があるので、許可を確かめてもう一度押してください`;
}
