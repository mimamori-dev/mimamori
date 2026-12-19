// 「お休み中」の席の表示用の部品(DOM を使わない。import なし)。
// 名簿に登録した担当は、動いていないときも席に出る。動いている間は通常の作業中表示。定時の係(schedule あり)は「次の出番」付き。
// 撮影・スマホにも出るのは、席・「お休み中」・次の出番(安全な短い文言)だけ。週報の題・日時・数字は自分用の表示のときだけ。

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 席の「お休み中」の文。schedule は サーバーが安全な文言に絞って渡す */
export function restLabel(m) {
  const s = typeof m?.schedule === 'string' ? m.schedule.trim() : '';
  return s ? `お休み中・次の出番:${s}` : 'お休み中';
}

/** 名札(3D の席)に出す文。部長と、動いている・確認待ち・完了の席は出さない */
export const tagRestText = (m, status) => (m?.seat === 'bucho' || status !== 'idle' ? '' : restLabel(m));

/** 休み席の一覧に出す担当: 3D に人形が無い席(休み席の目印 rest か、席が足りない席)。部長は除く */
export const shelfMembers = (members, hasAvatar) => (Array.isArray(members) ? members : []).filter((m) => m && m.seat && m.seat !== 'bucho' && (m.rest === true || !hasAvatar(m.seat)));

/** 休み席の1行の状態文: 動いている間は作業中、そのほかは「お休み中(・次の出番)」 */
export const shelfStatusText = (m) => (m?.status === 'working' ? '作業中' : m?.status === 'waiting' ? '確認待ち' : m?.status === 'done' ? '完了' : restLabel(m));

const fmtAt = (t) => { const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return num(t) === null || Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };

/** 週報・数字の動きの表示用の形。自分用でない・データが無いときは null(何も出さない) */
export function reportModel(feed, seat, own) {
  if (!own) return null;
  const f = feed && typeof feed === 'object' ? feed[seat] : null;
  if (!f || typeof f !== 'object') return null;
  const numbers = (Array.isArray(f.numbers) ? f.numbers : []).filter((n) => n && typeof n.label === 'string' && num(n.value) !== null).map((n) => {
    const d = num(n.diff);
    return { label: n.label, text: `${n.value}${d === null ? '' : d === 0 ? '(±0)' : `(${d > 0 ? '▲+' : '▼-'}${Math.abs(d)})`}` };
  });
  const title = typeof f.title === 'string' ? f.title : '';
  if (!title && !numbers.length) return null;
  return { title, at: fmtAt(f.at), numbers };
}
