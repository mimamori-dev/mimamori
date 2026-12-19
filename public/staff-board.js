// 「社員の席」の表示用の部品(DOM を使わない。import なし)。サーバーが送る staff({ members, temp })を、島ごとの並びにする。
// 名簿の社員は動いていないときも席にいる(idle=灰色)。作業中は working。島は role の括弧の前の語(専門家・レビュー・顧客役・広報…)

const islandOf = (role) => String(role ?? '').replace(/[（(].*$/, '').trim() || 'その他';

export function staffBoardModel(staff) {
  const list = Array.isArray(staff?.members) ? staff.members.filter((m) => m && typeof m.name === 'string') : [];
  if (!list.length) return null;
  const islands = [];
  for (const m of list) {
    const title = islandOf(m.role);
    let isl = islands.find((i) => i.title === title);
    if (!isl) { isl = { title, members: [] }; islands.push(isl); }
    const lastAt = Number.isFinite(m.lastAt) ? m.lastAt : null;
    isl.members.push({ name: m.name, role: String(m.role ?? ''), note: String(m.note ?? ''), state: m.working > 0 ? 'working' : 'idle', working: Number(m.working) || 0, lastAt });
  }
  const temp = (Array.isArray(staff.temp) ? staff.temp : []).filter((x) => x && Number(x.working) > 0).map((x) => ({ type: String(x.type ?? '臨時'), working: Number(x.working) }));
  return { count: list.length, islands, temp };
}

const p2 = (n) => String(n).padStart(2, '0');
/** 最後に働いた時刻の文。まだ呼ばれていなければ「まだ働いていません」 */
export const lastAtText = (t) => { const d = new Date(t); return Number.isFinite(t) && !Number.isNaN(d.getTime()) ? `最後に働いた時刻: ${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}` : 'まだ働いていません'; };
