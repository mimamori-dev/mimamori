// 名札・吹き出しの「名前（担当）」の文を作る部品。DOM を使わない(サーバーの state.mjs と画面の office.js が同じ実装を使う)。
// 名前は必ず全部出す。長いのは担当のほうだけ「…」で切る。名簿に担当が無い席は、Claude Code の担当の種類(agent の名前)を短く出す。
// 種類名の中の番号(agent-3f9a… のような内部の id)は出さない。

export const ROLE_SHOW_MAX = 14; // 担当名として札に出す最大の文字数(超えたら「…」)

// 内部の id のように見える文字(agent-xxxx・16進の長い並び・UUID)は担当名として出さない
const INTERNAL_ID = /^(agent[-_ ]?[0-9a-f]{4,}|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]+)$/i;

/** 担当名を短く整える。出せない(空・内部の id)ときは ''。 */
export function shortRole(raw, max = ROLE_SHOW_MAX) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s || INTERNAL_ID.test(s)) return '';
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

/** 名簿に無い種類(subagent_type)を、席に付ける短い種類名にする。出せないときは ''。 */
export function extTypeOf(type) {
  const t = String(type ?? '').trim();
  if (!/^[A-Za-z][\w.:-]{0,40}$/.test(t)) return '';
  return shortRole(t);
}

/**
 * 札の1行目の部品。m は snapshot の席({ nickname, role, roleFull?, extType?, count? })、nick は表示する名前。
 * 戻り値: { name: '名前(×N)', role: '（担当）' または '' , title: 全文(ツールチップ用) }
 * 担当が名前と同じ・名前の一部(「ムサシ部長」の「部長」)のときは括弧を付けない。
 */
export function tagHead(m, nick) {
  const n = Number.isFinite(m?.count) && m.count > 1 ? Math.floor(m.count) : 1;
  const nameOnly = String(nick ?? '');
  const times = n > 1 ? `×${n}` : '';
  const name = n > 1 ? `${nick} ×${n}` : nameOnly;
  const base = m?.extType ? m.extType : String(m?.role ?? m?.name ?? '');
  const short = shortRole(base);
  const full = String(m?.extType ? m.extType : m?.roleFull ?? base ?? '').trim();
  if (!short || short === '担当' || short === nick || String(nick ?? '').includes(short)) return { name, nameOnly, times, role: '', title: name };
  return { name, nameOnly, times, role: `（${short}）`, title: `${name}（${full}）` };
}

/** 吹き出し・活動の「〇〇に依頼」の相手の言い方: 「名前（担当）」(担当が出せなければ名前だけ) */
export function whoWithRole(nick, role) {
  const h = tagHead({ role }, nick);
  return `${h.name}${h.role}`;
}

// ---------- 通知欄・活動ログ・確認カードの「名前（担当）」(担当が二重に付かない) ----------
const GENERIC_TAIL = /[（(]\s*担当\s*[）)]\s*$/; // 末尾の「（担当）」(標準表示で担当名が伏せられた形)
const ROLE_TAIL = /[（(][^（()）]*担当[）)]\s*$/; // 末尾の「（実装担当）」など、名前にすでに付いている担当

/** 担当名の末尾に付いた「（担当）」を全部外す */
export function cleanRole(raw) {
  let s = String(raw ?? '').trim();
  for (let i = 0; i < 5 && GENERIC_TAIL.test(s); i++) s = s.replace(GENERIC_TAIL, '').trim();
  return s;
}

/** 通知用「名前（担当）」。名前にすでに「（…担当）」が付いていても、担当が「担当」だけでも、二重にしない(何度通しても同じ) */
export function withRole(nick, role) {
  let n = String(nick ?? '').trim();
  let kept = ''; // 名前に付いていた担当(「（担当）」だけのものは除く)
  for (let i = 0; i < 5 && ROLE_TAIL.test(n); i++) {
    const g = n.match(ROLE_TAIL)[0].trim().slice(1, -1).trim();
    if (!kept && g !== '担当') kept = g;
    n = n.replace(ROLE_TAIL, '').trim();
  }
  let r = cleanRole(role);
  if (!r || r === '担当') r = kept;
  if (!r || r === n || n.includes(r)) return n;
  return `${n}（${r}）`;
}

// ---------- 同じ担当が同時に何人も動いているとき、札を1枚にまとめる ----------
const prog = (m) => { const v = m?.progress?.percent ?? m?.progress?.pct; return Number.isFinite(v) ? v : null; };
export const groupKeyOf = (m) => `${m?.nickname ?? ''}\u0000${m?.extType || (m?.role ?? m?.name ?? '')}`;

/**
 * 作業中で、名前も担当も同じ席が2席以上あるとき、1枚の札にまとめる。
 * members: snapshot の席の並び。isWorking(m): 札を出す作業中か。canShow(m): 画面に札を出せる席か(出せない席は数えない)。
 * 戻り値: Map(席の ID -> { leader: 札を出す席か, total: まとめた人数(席の count の合計), slow: 進み具合を採る席(いちばん遅い人), members: まとめた席の並び })
 * 部長・社長はまとめない。進み具合は「いちばん遅い人」(全員が終わるまで終わりと見せない。%を持つ人がいなければ先頭の人)。
 */
export function groupWorking(members, isWorking, canShow = () => true) {
  const byKey = new Map();
  for (const m of members ?? []) {
    if (!m || m.seat === 'bucho' || m.seat === 'president' || !isWorking(m) || !canShow(m)) continue;
    const k = groupKeyOf(m);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(m);
  }
  const out = new Map();
  for (const ms of byKey.values()) {
    if (ms.length < 2) continue;
    const total = ms.reduce((n, m) => n + (Number.isFinite(m.count) && m.count > 1 ? Math.floor(m.count) : 1), 0);
    const withPct = ms.filter((m) => prog(m) !== null);
    const slow = withPct.length ? withPct.reduce((a, b) => (prog(b) < prog(a) ? b : a)) : ms[0];
    ms.forEach((m, i) => out.set(m.seat, { leader: i === 0, total, slow, members: ms }));
  }
  return out;
}

/**
 * 同じ種類・同じ文の吹き出しが何人にも出るとき、先頭の1枚だけ残して「文 ×N」にする(ほかは kind を null にして消す)。
 * items: [{ seat, kind, text }](配列の中の要素を書き換え、同じ配列を返す)。kinds に無い種類・部長の吹き出しはそのまま。
 */
export function mergeSameBubbles(items, kinds) {
  const dup = new Map();
  for (const it of items) {
    if (it.seat === 'bucho' || !it.kind || !kinds.includes(it.kind)) continue;
    const k = `${it.kind}\u0000${it.text}`;
    if (!dup.has(k)) dup.set(k, []);
    dup.get(k).push(it);
  }
  for (const xs of dup.values()) {
    if (xs.length < 2) continue;
    xs[0].text = `${xs[0].text} ×${xs.length}`;
    for (const x of xs.slice(1)) { x.kind = null; x.text = ''; }
  }
  return items;
}

/**
 * 絵の上に出す札・吹き出しの数に上限(max)をかけ、出さないものの id の Set を返す。
 * items: [{ id, prio, at }]。優先は prio(大きいほど先)→ at(大きいほど新しい)→ 並び順。prio 9 以上(部長など)は必ず残す(数には入る)。
 * 上限に収まっているときは空の Set。
 */
export function capByPriority(items, max) {
  const list = (items ?? []).map((x, i) => ({ ...x, i }));
  if (list.length <= max) return new Set();
  const must = list.filter((x) => (x.prio ?? 0) >= 9);
  const rest = list.filter((x) => (x.prio ?? 0) < 9).sort((a, b) => (b.prio ?? 0) - (a.prio ?? 0) || (b.at ?? 0) - (a.at ?? 0) || a.i - b.i);
  const keepN = Math.max(0, max - must.length);
  return new Set(rest.slice(keepN).map((x) => x.id));
}
export const OVERLAY_MAX = 6; // 絵の上の大きな札・吹き出しは、それぞれ6枚まで
