// 3D の席の割り当て(DOM・3D を使わない純関数。テストはこの関数を直接確かめる)。
// 戻り値: Map(名簿の席 id -> 3D の人形 id。座れない人は '')。部長・社長室は対象外。
// 優先: 作業中 > 確認待ち・レビュー中 > 待機・完了・休み。席が足りないときは、優先の低い人から降ろして(休み席へ回す)、動いている人を必ず座らせる。
const rankOf = (m) => (m.status === 'working' ? 0 : m.status === 'waiting' || m.status === 'reviewing' ? 1 : 2);
// 採点部は「採点部」で始まる名前か score だけ(学校の見立ての「採点・検定科」は検証の部署なので含めない)
export const deptKind = (d) => (/^(dev|開発)/.test(String(d ?? '')) ? 'dev' : /^(research|調査)/.test(String(d ?? '')) ? 'research' : /^(score|採点部)/.test(String(d ?? '')) ? 'score' : null);

/** @param {{seat:string,status?:string,dept?:string}[]} members @param {string[]} avatarIds */
export function planSeats(members, avatarIds) {
  const ids = new Set(avatarIds.filter((id) => id !== 'bucho' && id !== 'president'));
  const out = new Map();
  const owner = new Map(); // 人形 id -> 座っている人(rank と並び順つき)
  const list = (Array.isArray(members) ? members : []).map((m, i) => ({ m, i, rank: rankOf(m) })).filter((o) => o.m?.seat && o.m.seat !== 'bucho');
  const sorted = [...list].sort((p, q) => p.rank - q.rank || p.i - q.i);
  const sit = (o, id) => { out.set(o.m.seat, id); owner.set(id, o); };
  // 1) 自分の席の人形がある人は、そこへ
  for (const o of sorted) if (ids.has(o.m.seat) && !owner.has(o.m.seat)) sit(o, o.m.seat);
  // 2) 開発部・調査部・採点部の人は、その部署の空き席へ(動いている人から)
  const pool = (k) => [...ids].filter((id) => id.startsWith(`${k}-`)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const wait = [];
  for (const o of sorted) {
    if (out.has(o.m.seat)) continue;
    const k = deptKind(o.m.dept);
    const free = k && pool(k).find((id) => !owner.has(id));
    if (free) sit(o, free); else wait.push(o);
  }
  // 3) 席の無い人: 空いている人形へ。無ければ、優先の低い人を降ろして座る(自分より優先の低い人だけ)
  for (const o of wait) {
    const free = [...ids].find((id) => !owner.has(id));
    if (free) { sit(o, free); continue; }
    let worst = null;
    for (const [id, w] of owner) if (w.rank > o.rank && (!worst || w.rank > worst.w.rank || (w.rank === worst.w.rank && w.i > worst.w.i))) worst = { id, w };
    if (worst) { out.set(worst.w.m.seat, ''); sit(o, worst.id); } else out.set(o.m.seat, '');
  }
  return out;
}
