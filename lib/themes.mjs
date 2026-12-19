import { applyBossOverride } from './boss-override.mjs';
// 会社の見立て(テーマ)。同じ作業でも「アイドル事務所」「学校」などの見立てで、会社名・部署・社員名が変わる。
// 文字列はすべて固定の架空語。利用者入力(フォルダ名・エージェント定義の name)は画面の名前に使わない(漏えい低減)。

const NICK = {
  it: ['ハルト', 'ユイ', 'レン', 'アオイ', 'ソウタ', 'ミオ', 'ダイチ', 'ナナ', 'コウ', 'リク', 'サクラ', 'ケイ', 'アカリ', 'シン', 'ヒナ', 'トウマ', 'カエデ', 'ユウト'],
  idol: ['ミライ', 'ココナ', 'リリカ', 'ノゾミ', 'ハナビ', 'ルナ', 'セイラ', 'マリン', 'ヒビキ', 'アイリ', 'スミレ', 'キララ', 'ユズ', 'ポム', 'レイナ', 'ミルク', 'ティナ', 'ソラネ'],
  school: ['タロウ', 'ハナコ', 'ケンタ', 'ミドリ', 'ヨシオ', 'フミ', 'アキラ', 'チヒロ', 'シゲル', 'マユ', 'トモヤ', 'サチ', 'ゴロウ', 'リサ', 'ヒロシ', 'エミ', 'タクミ', 'ノリコ'],
  factory: ['テツオ', 'ゲンタ', 'ダイゴ', 'マサル', 'ゴウ', 'タケル', 'イサム', 'リュウ', 'ハヤト', 'ジロウ', 'ケンジ', 'ヤスオ', 'コウジ', 'ムサシ', 'ツヨシ', 'オサム', 'ヒデオ', 'ナオキ'],
};

// 19人目からの追加の候補(最初の18人は上の NICK のまま変えない)。1つの階の最大人数(席17+休み席 REST_MAX 24 = 41)以上になるよう、各テーマ 18+24 = 42 人分。数字を含めない
const NICK_EXTRA = {
  it: ['ミナト', 'カナタ', 'ヨウ', 'アスカ', 'ルイ', 'ハヤテ', 'マオ', 'シオン', 'ツバサ', 'ナツキ', 'イツキ', 'アヤネ', 'レオ', 'ミユ', 'カズキ', 'ヒロト', 'サナ', 'ユキト', 'モモカ', 'タイガ', 'リン', 'ショウ', 'メイ', 'ケンゴ'],
  idol: ['モカ', 'ナツミ', 'リコ', 'エマ', 'ミント', 'カノン', 'ヒカリ', 'ペコ', 'ルルカ', 'ミナモ', 'アンズ', 'ネネ', 'ココア', 'サユリ', 'チェリ', 'ハルカ', 'ユメカ', 'リオン', 'マイカ', 'フウカ', 'ポポ', 'ララ', 'キナコ', 'ミツバ'],
  school: ['ジロウ', 'ミキ', 'ススム', 'アヤコ', 'マコト', 'ユリ', 'カズオ', 'ヨウコ', 'ヒデキ', 'トシコ', 'サブロウ', 'キョウコ', 'ノブオ', 'ハルミ', 'タカシ', 'ミチコ', 'ユウジ', 'レイコ', 'シンジ', 'アユミ', 'ショウタ', 'チエ', 'ヤスシ', 'ナオミ'],
  factory: ['ゲン', 'テツヤ', 'ダイスケ', 'マモル', 'ゴウキ', 'タイゾウ', 'イワオ', 'リョウマ', 'ハジメ', 'シュウ', 'ケイゴ', 'ヤスヒコ', 'コウタ', 'ムネ', 'ツカサ', 'オサヒロ', 'ヒデキ', 'ナオト', 'バンジ', 'トモオ', 'シンペイ', 'カツミ', 'タダシ', 'マサキ'],
};

// 席の割り当て(画面側)は dept の先頭が「開発」「調査」かで決まるので、implement と research の部署名はその語で始める
export const THEMES = {
  it: { id: 'it', company: '株式会社AIオフィス', bossTitle: '社長', managerTitle: '部長', depts: { implement: '開発部', review: '品質管理部', research: '調査部', other: '総務部' }, nicknames: NICK.it, extraNicknames: NICK_EXTRA.it },
  idol: { id: 'idol', company: 'AIプロダクション', bossTitle: '社長', managerTitle: 'マネージャー', depts: { implement: '開発レッスン部', review: 'オーディション審査部', research: '調査スカウト部', other: 'ステージ運営部' }, nicknames: NICK.idol, extraNicknames: NICK_EXTRA.idol },
  school: { id: 'school', company: 'AI学園', bossTitle: '校長', managerTitle: '教頭', depts: { implement: '開発実習科', review: '採点・検定科', research: '調査図書科', other: '事務室' }, nicknames: NICK.school, extraNicknames: NICK_EXTRA.school },
  factory: { id: 'factory', company: 'AI製作所', bossTitle: '工場長', managerTitle: '班長', depts: { implement: '開発製造ライン', review: '検査ライン', research: '調査資材係', other: '事務所' }, nicknames: NICK.factory, extraNicknames: NICK_EXTRA.factory },
};
export const COMPANY_THEME_IDS = Object.keys(THEMES);

const hash = (str) => { let h = 2166136261; for (const ch of String(str)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; };
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export function categoryOf(type) {
  const t = String(type ?? '');
  if (/^(implementer|ui-builder)$/.test(t)) return 'implement';
  if (/qa|check|review|audit/i.test(t)) return 'review';
  if (/^(researcher|general-purpose)$/.test(t)) return 'research';
  return 'other';
}

const seatKind = (d) => (/^(dev|開発)/.test(String(d ?? '')) ? 'dev' : /^(research|調査)/.test(String(d ?? '')) ? 'research' : /^(score|採点部)/.test(String(d ?? '')) ? 'score' : null);

// 名簿の nickname・dept・company だけを置き換える(type・color・席の数と順序は変えない)。未知の themeId は名簿をそのまま返す
export function applyTheme(roster, themeId, { seed = '', bossOverride = null } = {}) {
  const th = Object.hasOwn(THEMES, themeId) ? THEMES[themeId] : null;
  if (!th || !Array.isArray(roster?.members)) return roster;
  const rand = rng(hash(`${seed}|${th.id}`));
  const pool = [...th.nicknames];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  // 19人目からは別の乱数で追加の候補から取る(最初の18人の名前・並べ替えの乱数は前の版と同じ)
  const extra = [...(th.extraNicknames ?? [])];
  const rand2 = rng(hash(`${seed}|${th.id}|extra`));
  for (let i = extra.length - 1; i > 0; i--) { const j = Math.floor(rand2() * (i + 1)); [extra[i], extra[j]] = [extra[j], extra[i]]; }
  const all = [...pool, ...extra];
  const used = new Set();
  const stripDigits = (v) => String(v ?? '').replace(/[0-9０-９]/g, '');
  let k = 0;
  const members = roster.members.map((m) => {
    const cat = m.type === 'bucho' ? 'other' : categoryOf(m.type);
    let dept = th.depts[cat];
    // 元が開発部・調査部の席に座っていた人は、席を動かさないよう元の区分を保つ
    const kind = seatKind(m.dept);
    if (kind === 'score') dept = '採点部'; // 採点部はどの見立てでも同じ名前(画面の席の割り当てがこの名前で決まる)
    else if (kind && seatKind(dept) !== kind) dept = `${kind === 'dev' ? '開発' : '調査'}・${dept}`;
    const suffix = m.type === 'bucho' ? '' : rand() < 0.5 ? 'くん' : 'さん'; // 部長は乱数を使わない(最初の18人の名前を前の版と同じにするため)
    const make = (n) => (m.type === 'bucho' ? `${n}${th.managerTitle}` : `${n}${suffix}`);
    let nick = k < all.length ? make(all[k]) : null;
    if (nick === null || used.has(nick)) {
      // 候補も尽きたら(H): その人の役割名を愛称にする。重なれば「役割名+候補名」で重ならない最初の組。数字だけの「2」は付けない
      const role = stripDigits(m.name || m.nickname) || '担当';
      nick = role;
      for (const n of all) { if (!used.has(nick)) break; nick = `${role}${n}`; }
    }
    used.add(nick);
    k++;
    return { ...m, nickname: nick, dept };
  });
  // 部長の上書き(自動交代・手で替えた愛称・色・声・口調と、引退した部長の一覧)があれば、計算した部長より優先する
  return applyBossOverride({ ...roster, company: th.company, members }, bossOverride);
}
