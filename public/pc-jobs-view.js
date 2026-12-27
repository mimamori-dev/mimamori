// PC作業中(書き出しなど)の帯の「表示用の形」を作る部品。DOM を使わない(テストはこの形を直接確かめる)。
// 止まっているかもの基準(10分)は、サーバーの lib/pc-jobs.mjs の STALE_MS だけが持ち、job.stale として届く。ここでは時計を見ない。
// 遠隔(スマホ)には率・残り分・状態だけが届く。題・担当は遠隔では出さない(届いても使わない)。

export const DONE_SHOW_MS = 4000; // 「完了」を出す長さ
export const DONE_CONFIRM_MS = 3000; // 一覧から消えてから「完了」と見なすまでの待ち(ファイルの書き換え中の一瞬の欠けを完了にしない)
export const BAND_FULL_MAX = 4; // この件数までは、帯に全部を1行ずつ出す
export const BAND_ROWS_WHEN_MANY = 3; // これより多いときは、帯には先頭のこの行数だけ出し、残りは全部の一覧(パネル)で見る

/** 止まっているか。stale が真、または更新時刻が分からない(壊れた)ときは止まっているかも */
export const isStale = (j) => !j || j.stale === true || !Number.isFinite(j.updatedAt);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (s, n) => { const a = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim()); return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };

/** 最後の更新の時:分(日本時間)。壊れていれば「不明」 */
export function hhmm(ms) {
  if (!Number.isFinite(ms)) return '不明';
  try {
    const p = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const g = (t) => p.find((x) => x.type === t)?.value ?? '00';
    return `${g('hour')}:${g('minute')}`;
  } catch { return '不明'; }
}

/**
 * 1件の行。戻り値 { id, stale, done:false, percent, text }
 *   text(textContent にだけ入れる): 「{title}　{percent}%　あと{remainingMin}分　担当:{worker}」(止まっているときは末尾に「止まっているかも(最後の更新 HH:MM)」)
 *   remainingMin が無いときは「あと〜分」を省く。遠隔では題・担当を出さず「作業N」とする
 */
export function rowModel(j, index = 0, { remote = false } = {}) {
  const pct = num(j.percent) === null ? null : Math.max(0, Math.min(100, Math.round(j.percent)));
  const rm = num(j.remainingMin) !== null && j.remainingMin >= 0 ? Math.round(j.remainingMin) : null;
  const title = remote ? '' : clip(j.title, 24);
  const worker = remote ? '' : clip(j.worker, 30);
  const stale = isStale(j);
  const el = num(j.elapsedMin) !== null && j.elapsedMin >= 0 ? Math.round(j.elapsedMin) : null; // hook から作った作業(% が無い)は経過時間だけ
  const parts = [title || `作業${index + 1}`];
  if (pct !== null) parts.push(`${pct}%`);
  else if (el !== null) parts.push(`経過${el}分`);
  if (rm !== null) parts.push(`あと${rm}分`);
  if (worker) parts.push(`担当:${worker}`);
  if (stale) parts.push(`止まっているかも(最後の更新 ${hhmm(j.updatedAt)})`);
  return { id: String(j.id ?? `i${index}`), stale, done: false, percent: pct ?? 0, unknown: pct === null, text: parts.join('\u3000') };
}

/** 完了の行(作業名だけ。遠隔では題を出さない) */
export function doneRow(j, index = 0, { remote = false } = {}) {
  const title = remote ? '' : clip(j?.title, 24);
  return { id: String(j?.id ?? `d${index}`), stale: false, done: true, percent: 100, text: [title || `作業${index + 1}`, '完了'].join('\u3000') };
}

/**
 * 帯の形。表示する行が無ければ null。
 * jobs: 今の作業(全部)。doneJobs: 完了を出している最中の作業。
 * 戻り値: { state:'run'|'done', rows(全部), visible(帯に出す行), overflow, total }
 *   帯の地は、止まっている行があっても動作中('run')のまま。全部が完了の行のときだけ 'done'。
 *   BAND_FULL_MAX 件までは全部を出す。それより多いときは先頭の BAND_ROWS_WHEN_MANY 行だけ出し、残りは全部の一覧で見る
 */
export function bandModel(jobs, { remote = false, doneJobs = [] } = {}) {
  const list = (Array.isArray(jobs) ? jobs : []).filter((j) => j && typeof j === 'object');
  const dones = (Array.isArray(doneJobs) ? doneJobs : []).filter((j) => j && typeof j === 'object');
  const rows = [...list.map((j, i) => rowModel(j, i, { remote })), ...dones.map((j, i) => doneRow(j, list.length + i, { remote }))];
  if (!rows.length) return null;
  const overflow = rows.length > BAND_FULL_MAX;
  return { state: list.length ? 'run' : 'done', rows, visible: overflow ? rows.slice(0, BAND_ROWS_WHEN_MANY) : rows, overflow, total: rows.length };
}

/** 窓の印・全体の状態の見出し(帯の読み上げ用)。全部止まっているかも、は文だけ変える(帯の地は変えない) */
export function summaryText(m) {
  if (!m) return '';
  return m.overflow ? `PC作業 全${m.total}件` : '';
}

/**
 * 完了の判定。画面を開いたあとの変化だけ: 最初に受け取った snapshot は基準にするだけで、完了にしない(再読み込みでは出さない)。
 * update(jobs) は { gone:[今回消えた作業], back:[消えていたが戻った id] } を返す。件ごとに追う(ほかの行は影響しない)
 */
export function createDoneTracker() {
  let prev = null; // null = まだ最初の snapshot を受け取っていない。Map(id -> job)
  return {
    update(jobs) {
      const list = (Array.isArray(jobs) ? jobs : []).filter((j) => j && typeof j === 'object' && typeof j.id === 'string');
      const cur = new Map(list.map((j) => [j.id, j]));
      const out = { gone: [], back: [] };
      if (prev !== null) {
        for (const [id, j] of prev) if (!cur.has(id)) out.gone.push(j);
        for (const id of cur.keys()) if (!prev.has(id)) out.back.push(id);
      }
      prev = cur;
      return out;
    },
  };
}
