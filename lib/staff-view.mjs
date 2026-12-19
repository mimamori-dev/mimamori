// 社員の名簿(staff)と、部長が担当を呼んだ記録(runs)から、画面に出す席の一覧を作る。名簿が無ければ null。
// runs の title(担当を呼んだときの説明)は一致の判定にだけ使い、画面へは送らない。
const WORKING_MAX_MS = 3 * 60 * 60 * 1000; // 終了の合図が来ないまま3時間たった呼び出しは、作業中とみなさない
const TEMP_MAX = 12;

export function staffView(staff, runs, nowMs) {
  if (!Array.isArray(staff) || !staff.length) return null;
  // 先頭が一致する名前のうち、いちばん長いものに付ける(「担当Aの目」は「担当A」ではなく前者)
  const byLen = [...staff].sort((a, b) => b.name.length - a.name.length);
  const stat = new Map(staff.map((m) => [m.name, { working: 0, lastAt: null }]));
  const temp = new Map();
  for (const r of Array.isArray(runs) ? runs : []) {
    const title = typeof r?.title === 'string' ? r.title.trim() : '';
    const hit = byLen.find((m) => title.startsWith(m.name));
    const active = r.doneAt == null && Number.isFinite(nowMs) && nowMs - r.at < WORKING_MAX_MS;
    const at = Number.isFinite(r.doneAt) ? r.doneAt : r.at;
    if (hit) {
      const s = stat.get(hit.name);
      if (active) s.working++;
      if (Number.isFinite(at) && (s.lastAt === null || at > s.lastAt)) s.lastAt = at;
    } else if (active) {
      const k = typeof r.type === 'string' && r.type ? r.type.slice(0, 40) : '臨時';
      temp.set(k, (temp.get(k) ?? 0) + 1);
    }
  }
  return {
    members: staff.map((m) => ({ name: m.name, role: m.role, note: m.note, working: stat.get(m.name).working, lastAt: stat.get(m.name).lastAt })),
    temp: [...temp].slice(0, TEMP_MAX).map(([type, working]) => ({ type, working })),
  };
}
