// 席ごとの声の自動割り当て(画面側。ブラウザ・テストの両方で読む)。席ごとの上書き保存は作らない
export const FALLBACK_NOTICE = 'VOICEVOXに繋がらないため標準の声で読みます';

// 席の名前は安全な短い文字だけ(サーバー側の席 id の形)。それ以外は無いものとして扱う
export const cleanSeat = (v) => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : null);

// FNV-1a。同じ席は、いつ・どの画面でも同じ値
export function seatHash(seat) {
  let h = 2166136261;
  for (const ch of String(seat)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

// エンジンの話者一覧(/voicevox/speakers の speakers)から、話者1人につき先頭のスタイルの id を並べた「声の候補」を作る
export function voicePool(speakers) {
  const out = [];
  for (const sp of Array.isArray(speakers) ? speakers : []) {
    const id = sp?.styles?.[0]?.id;
    if (Number.isInteger(id) && id >= 0 && id <= 9999 && !out.includes(id)) out.push(id);
  }
  return out;
}

// 席 → 話者ID。部長(bucho)・席が無い発言は、設定で選んだ声(base)。それ以外は候補から席名で固定。候補が無ければ base
export function speakerForSeat(seat, pool, base) {
  const s = cleanSeat(seat);
  if (!s || s === 'bucho' || !pool?.length) return base;
  return pool[seatHash(s) % pool.length];
}

// 標準の声に落ちる注意を出すか。読み上げON・PCの画面・VOICEVOXが動いていない(false)とき。分からない間(null)は出さない
export const fallbackVisible = ({ on, isRemote, vvRunning }) => on === true && isRemote !== true && vvRunning === false;
