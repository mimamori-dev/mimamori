// 進み具合(何%・あと約N分の目安)の「表示用の形」を作る部品。DOM を使わない(テストはこの形を直接確かめる)。
// 数字(% ・ 完了数 ・ 目安)は全表示で出す。やることの文(todos・current)は自分用の表示(own)のときだけ。
// 一覧が無い作業(progress が null)は、% を作らず「進行中」と出す。

export const ETA_MAX = 999;
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return [...t].length > n ? `${[...t].slice(0, n - 1).join('')}…` : t; };
const TODO_STATE = { completed: { state: '完了', mark: '✓' }, in_progress: { state: '作業中', mark: '▶' } };
const PENDING = { state: '未着手', mark: '○' };

/** 目安の文。etaMin が 1〜999 の整数のときだけ。null・0・999 超は空文字(「約0分」は出さない) */
export function etaText(etaMin) {
  return Number.isInteger(etaMin) && etaMin >= 1 && etaMin <= ETA_MAX ? `約${etaMin}分(目安)` : '';
}

/** 席の progress から表示の形を作る。kind: 'pct'(数字あり) / 'busy'(進行中・数字なし) / 'none'(出さない) */
export function progressModel(p, { own = false, working = true } = {}) {
  if (!working) return { kind: 'none', pct: null, label: '', eta: '', current: '', todos: [] };
  const raw = p && typeof p === 'object' ? (Number.isFinite(p.pct) ? p.pct : Number.isFinite(p.percent) ? p.percent : null) : null;
  if (raw === null) return { kind: 'busy', pct: null, label: '進行中', eta: '', current: '', todos: [] };
  const pct = Math.max(0, Math.min(100, Math.round(raw)));
  const counted = Number.isInteger(p.done) && Number.isInteger(p.total) && p.total > 0;
  const todos = own && Array.isArray(p.todos)
    ? p.todos.filter((t) => t && typeof t === 'object').map((t) => {
      const s = TODO_STATE[t.status] ?? PENDING;
      const text = clip(t.status === 'in_progress' ? (t.activeForm || t.content) : (t.content || t.activeForm), 40);
      return { text, status: TODO_STATE[t.status] ? t.status : 'pending', state: s.state, mark: s.mark };
    })
    : [];
  return {
    kind: 'pct', pct,
    label: counted ? `${pct}%(${p.done}/${p.total})` : `${pct}%`,
    eta: etaText(p.etaMin),
    current: own ? clip(p.current, 40) : '',
    todos,
  };
}
