// 定時の係(週に1回など、決まった時刻にだけ動く担当)の「次の出番」の文言。名簿の schedule(例: 金曜 21:00)。
// 画面(標準・撮影・スマホを含む)に出る文なので、短い日本語・英数字・時刻の記号だけを通す。パスや記号・タグは通さない。
export const SCHEDULE_MAX = 20;
const SAFE = /^[0-9A-Za-z:\u3040-\u30ff\u4e00-\u9fff ]+$/;

/** 通れば整えた文字列、だめなら null */
export function cleanSchedule(v) {
  if (typeof v !== 'string') return null;
  const t = v.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const n = [...t].length;
  return n >= 1 && n <= SCHEDULE_MAX && SAFE.test(t) ? t : null;
}

// 絶対パス(自分用の画面でだけ読む置き場)。画面には送らない
export const cleanAbsPath = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 500 && !v.includes('\0') && /^(?:[A-Za-z]:[\\/]|\/)/.test(v) ? v : null);

// 週報のファイル名に含まれる印(例: _広報_週報)。同じフォルダに別の報告が混ざるときの絞り込み。パス区切りは通さない
export const cleanMatch = (v) => (typeof v === 'string' && v.length >= 1 && v.length <= 30 && !/[\\/:*?"<>|\0]/.test(v) ? v : null);
