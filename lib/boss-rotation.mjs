import { BUCHO_POOL } from './roster-from-folder.mjs';
import { THEMES } from './themes.mjs';

// 部長の自動交代。新しいセッション(SessionStart の source が startup / clear)のたびに、いまの部長を「引退」にして、
// 担当と重ならない名前の新しい部長に替える。resume・compact(--continue は resume)・source 不明では替えない。
// 名前はすべて固定の架空語(roster-from-folder の BUCHO_POOL、見立て(テーマ)のあるフロアはそのテーマの名前)。

export const ROTATE_SOURCES = new Set(['startup', 'clear']);
import { RETIRED_LABEL } from './boss-override.mjs';
export { RETIRED_LABEL };
const DEFAULT_VOICE = 11; // 画面側の部長の既定の話者(mimamori.tts.speaker の既定)
const VOICES = [11, 2, 8, 13, 3, 14, 9, 10]; // 読み上げの話者番号の候補(画面側で未設定の席に使う。声の仕組みが無い環境では保存だけ)
const TONES = ['落ち着いた', '元気な', 'やさしい', '力強い', 'ていねいな', '朗らかな'];
const BOSS_COLORS = ['#f2c879', '#e58f8f', '#8fb8e5', '#9ed8a0', '#c9a4e6', '#f0a56a', '#7fd0d6', '#f4a58f'];
const DEDUPE_KEY_MS = 30_000; // 同じセッションの SessionStart を複数の hook が送ってきたときの、同じ交代とみなす幅
const DEDUPE_NOKEY_MS = 5_000; // セッションの印が無いとき

// 設定: 環境変数 OFFICE_BOSS_ROTATE=0(off / false / no も可)で「替えない」。既定は「替える」
export const bossRotateEnabled = (env = process.env) => !/^(0|off|false|no)$/i.test(String(env.OFFICE_BOSS_ROTATE ?? '').trim());

const TITLES = ['部長', ...Object.values(THEMES).map((t) => t.managerTitle)];
const titleOf = (roster) => THEMES[roster?.companyTheme]?.managerTitle ?? '部長';
// 「ゲンジ部長」→「ゲンジ」、「ミナトくん」→「ミナト」、「ハル2さん」→「ハル」
const baseNameOf = (nick) => String(nick ?? '').replace(new RegExp(`(?:${TITLES.join('|')}|(?:\\d{0,3}(?:くん|さん)))$`), '');
const takenBy = (name, nick) => baseNameOf(nick) === name;

function poolOf(roster) {
  const th = THEMES[roster?.companyTheme];
  return [...new Set([...(th ? th.nicknames : []), ...BUCHO_POOL])];
}

// 転記する前の判定。戻り値は新しい名簿({ roster, retired, from, to })か、替えない理由が null
export function rotateBoss(roster, { ts = Date.now() } = {}) {
  const members = Array.isArray(roster?.members) ? roster.members : [];
  const boss = members.find((m) => m.type === 'bucho');
  if (!boss) return null;
  const retiredList = Array.isArray(roster.retiredBosses) ? roster.retiredBosses : [];
  const staff = [...members.filter((m) => m.type !== 'bucho'), ...(Array.isArray(roster.restMembers) ? roster.restMembers : [])];
  const staffTaken = (n) => staff.some((m) => takenBy(n, m.nickname));
  const bossName = baseNameOf(boss.nickname);
  const pool = poolOf(roster);
  const retiredNames = new Set(retiredList.map((r) => baseNameOf(r.nickname)));
  // 担当・いまの部長・引退した部長のどれとも重ならない最初の名前。使い切ったら引退の分だけ忘れる(担当・いまの部長とは重ねない)
  const name = pool.find((n) => n !== bossName && !staffTaken(n) && !retiredNames.has(n))
    ?? pool.find((n) => n !== bossName && !staffTaken(n));
  if (!name) return null;
  const used = new Set([boss.color, ...retiredList.map((r) => r.color)]);
  const color = BOSS_COLORS.find((c) => !used.has(c)) ?? BOSS_COLORS.find((c) => c !== boss.color) ?? boss.color;
  const pick = (list, taken) => list.find((v) => !taken.includes(v)) ?? list.find((v) => v !== taken[0]) ?? list[0];
  const voice = pick(VOICES, [boss.voice ?? DEFAULT_VOICE, ...retiredList.map((r) => r.voice).filter((v) => v !== undefined)]);
  const tone = pick(TONES, [boss.tone, ...retiredList.map((r) => r.tone)].filter(Boolean));
  const title = titleOf(roster);
  const nickname = `${name}${title}`;
  const retired = { type: 'bucho-retired', retired: true, nickname: boss.nickname, name: RETIRED_LABEL, label: RETIRED_LABEL, ...(boss.color ? { color: boss.color } : {}), ...(boss.voice !== undefined ? { voice: boss.voice } : {}), ...(boss.tone ? { tone: boss.tone } : {}), retiredAt: ts };
  const next = {
    ...roster,
    members: members.map((m) => (m === boss ? { ...m, nickname, color, voice, tone } : m)),
    retiredBosses: [...retiredList, retired],
  };
  return { roster: next, nickname, color, voice, tone, ts, from: { nickname: boss.nickname, color: boss.color } };
}

// 同じセッションの重複(複数 hook)を1回にまとめる。last は { key, source, ts }
export function isDuplicateStart(last, { key, source, ts }) {
  if (!last) return false;
  const gap = Math.abs(ts - last.ts);
  if (key && last.key) return key === last.key && source === last.source && gap < DEDUPE_KEY_MS;
  return gap < DEDUPE_NOKEY_MS;
}
