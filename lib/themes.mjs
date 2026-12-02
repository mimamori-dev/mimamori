// 会社の見立て(テーマ)。同じ作業でも「アイドル事務所」「学校」などの見立てで、会社名・部署・社員名が変わる。
// 文字列はすべて固定の架空語。利用者入力(フォルダ名・エージェント定義の name)は画面の名前に使わない(漏えい低減)。

const NICK = {
  it: ['ハルト', 'ユイ', 'レン', 'アオイ', 'ソウタ', 'ミオ', 'ダイチ', 'ナナ', 'コウ', 'リク', 'サクラ', 'ケイ', 'アカリ', 'シン', 'ヒナ', 'トウマ', 'カエデ', 'ユウト'],
  idol: ['ミライ', 'ココナ', 'リリカ', 'ノゾミ', 'ハナビ', 'ルナ', 'セイラ', 'マリン', 'ヒビキ', 'アイリ', 'スミレ', 'キララ', 'ユズ', 'ポム', 'レイナ', 'ミルク', 'ティナ', 'ソラネ'],
  school: ['タロウ', 'ハナコ', 'ケンタ', 'ミドリ', 'ヨシオ', 'フミ', 'アキラ', 'チヒロ', 'シゲル', 'マユ', 'トモヤ', 'サチ', 'ゴロウ', 'リサ', 'ヒロシ', 'エミ', 'タクミ', 'ノリコ'],
  factory: ['テツオ', 'ゲンタ', 'ダイゴ', 'マサル', 'ゴウ', 'タケル', 'イサム', 'リュウ', 'ハヤト', 'ジロウ', 'ケンジ', 'ヤスオ', 'コウジ', 'ムサシ', 'ツヨシ', 'オサム', 'ヒデオ', 'ナオキ'],
};

// 席の割り当て(画面側)は dept の先頭が「開発」「調査」かで決まるので、implement と research の部署名はその語で始める
export const THEMES = {
  it: { id: 'it', company: '株式会社AIオフィス', bossTitle: '社長', managerTitle: '部長', depts: { implement: '開発部', review: '品質管理部', research: '調査部', other: '総務部' }, nicknames: NICK.it },
  idol: { id: 'idol', company: 'AIプロダクション', bossTitle: '社長', managerTitle: 'マネージャー', depts: { implement: '開発レッスン部', review: 'オーディション審査部', research: '調査スカウト部', other: 'ステージ運営部' }, nicknames: NICK.idol },
  school: { id: 'school', company: 'AI学園', bossTitle: '校長', managerTitle: '教頭', depts: { implement: '開発実習科', review: '採点・検定科', research: '調査図書科', other: '事務室' }, nicknames: NICK.school },
  factory: { id: 'factory', company: 'AI製作所', bossTitle: '工場長', managerTitle: '班長', depts: { implement: '開発製造ライン', review: '検査ライン', research: '調査資材係', other: '事務所' }, nicknames: NICK.factory },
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

const seatKind = (d) => (/^(dev|開発)/.test(String(d ?? '')) ? 'dev' : /^(research|調査)/.test(String(d ?? '')) ? 'research' : null);

// 名簿の nickname・dept・company だけを置き換える(type・color・席の数と順序は変えない)。未知の themeId は名簿をそのまま返す
export function applyTheme(roster, themeId, { seed = '' } = {}) {
  const th = Object.hasOwn(THEMES, themeId) ? THEMES[themeId] : null;
  if (!th || !Array.isArray(roster?.members)) return roster;
  const rand = rng(hash(`${seed}|${th.id}`));
  const pool = [...th.nicknames];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  let k = 0;
  const members = roster.members.map((m) => {
    const cat = m.type === 'bucho' ? 'other' : categoryOf(m.type);
    let dept = th.depts[cat];
    // 元が開発部・調査部の席に座っていた人は、席を動かさないよう元の区分を保つ
    const kind = seatKind(m.dept);
    if (kind && seatKind(dept) !== kind) dept = `${kind === 'dev' ? '開発' : '調査'}・${dept}`;
    const n = pool[k % pool.length];
    const nick = m.type === 'bucho' ? `${n}${th.managerTitle}` : `${n}${k >= pool.length ? Math.floor(k / pool.length) + 1 : ''}${rand() < 0.5 ? 'くん' : 'さん'}`;
    k++;
    return { ...m, nickname: nick, dept };
  });
  return { ...roster, company: th.company, members };
}
