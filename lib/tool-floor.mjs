// 道具(tools/*.mjs)とステータス hook が、送り先の階をサーバーに伝えるための共通部品(設計書 floor-design.md 11章 (2))。
// 順: 階の指定(JSON の floor・project > 環境変数 OFFICE_FLOOR > OFFICE_PROJECT) > --cwd > 環境変数 CLAUDE_PROJECT_DIR(起動場所) > 自分の cwd。
// 階のキーは会話の側が知らないので、普通は場所(絶対パス)をサーバーに送り、サーバーが合図(hook)と同じ決まりで階を決める。決められなければサーバーが理由つきで断る。
import path from 'node:path';
import crypto from 'node:crypto';

const KEY_OK = /^[A-Za-z0-9_-]{1,64}$/;
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);

// argv: process.argv.slice(2)。explicit: JSON などで明示された階の指定(先に見る)。戻り: { query, floor?, place? } か { error }
export function toolFloor({ argv = [], env = process.env, cwd = process.cwd(), explicit = [] } = {}) {
  const raw = [...explicit, env.OFFICE_FLOOR, env.OFFICE_PROJECT].find((v) => v !== undefined && v !== null && v !== '');
  if (raw !== undefined) {
    if (typeof raw !== 'string' || !KEY_OK.test(raw)) return { error: 'フロアの指定が正しくありません' };
    return { floor: raw, query: `floor=${encodeURIComponent(raw)}` };
  }
  const i = argv.indexOf('--cwd');
  const fromArg = i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
  const place = str(fromArg) ?? str(env.CLAUDE_PROJECT_DIR) ?? str(cwd);
  // ネットワーク(UNC)の場所は fs に渡さない(共有への接続を起こさない)。floor-registry の isNetworkPath と同じ判定
  if (place !== null && /^[\\/]{2}/.test(place)) return { error: '作業フォルダにネットワークの場所は使えません' };
  if (place === null || !path.isAbsolute(place)) return { error: '作業フォルダ(--cwd)は絶対パスにしてください' };
  return { place, query: `cwd=${encodeURIComponent(place)}` };
}

export const withQuery = (p, q) => `${p}${p.includes('?') ? '&' : '?'}${q}`;

// サーバーが階を決められずに断ったときの理由(JSON { error:'floor', reason })。そうでなければ null
export function floorRefusal(status, text) {
  if (status !== 409) return null;
  try { const j = JSON.parse(text); return j?.error === 'floor' && typeof j.reason === 'string' ? j.reason : null; } catch { return null; }
}

// 待ち受けの既読の記録など「階ごと」に分けるものの名前の部品(場所そのものは名前に出さない)
export const tagOf = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 10);
