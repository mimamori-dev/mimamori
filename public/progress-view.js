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

/** 予想の文(一覧が無い席): 「あと約N分(予想)」。残り3分以下の再予想は「あと約N分(再予想)」、履歴にも無いほど長引いたら「あと約N分(再予想・目安)」。% は出さない */
export function estimateText(est) {
  if (!est || !Number.isInteger(est.min) || est.min < 0 || est.min > ETA_MAX) return '';
  if (est.re === true && est.min >= 1) return est.guess === true ? `あと約${est.min}分(再予想・目安)` : `あと約${est.min}分(再予想)`;
  return est.min === 0 ? 'もうすぐ(予想)' : `あと約${est.min}分(予想)`;
}

/** 一覧が無い席の目安の %: 経過 ÷ (経過 + 予想の残り)。1〜95(終わりは見えないので 100 にしない)。出せなければ null */
export function estimatePct(workedMin, est) {
  if (!Number.isInteger(workedMin) || workedMin < 1 || !est || !Number.isInteger(est.min) || est.min < 0 || est.min > ETA_MAX) return null;
  return Math.max(1, Math.min(95, Math.round((workedMin / (workedMin + Math.max(est.min, 0.5))) * 100)));
}

const etaOk = (v) => (Number.isInteger(v) && v >= 1 && v <= ETA_MAX ? v : null);

/** 上の欄(作業中)用の短い進み具合。「40%・約15分」「作業中・経過N分」(完了数は出さない。分は目安があるときだけ) */
export function boardProgressText(pm) {
  if (!pm) return '作業中';
  if (pm.kind === 'pct' && Number.isFinite(pm.pct)) return pm.etaMin ? `${pm.pct}%・約${pm.etaMin}分` : `${pm.pct}%`;
  return pm.tagLine || '作業中'; // 一覧が無い席: 作業中・経過N分
}

/** 札・上の欄の枠に収めるための2行表示: 「作業中・経過12分・あと約8分(予想)」→「作業中・経過12分」の次の行に「あと約8分(予想)」(CSS の white-space: pre-line で折る)。予想が無い文はそのまま */
export const breakEta = (s) => String(s ?? '').replace(/・(あと約\d+分\((?:予想|再予想|再予想・目安)\)|もうすぐ\(予想\))/, '\n$1');

/** 上の欄(作業中の列。見出しが「作業中」なので語は省く): 「作業中・経過12分」→「経過12分」。ほかの文はそのまま */
export const boardShort = (s) => String(s ?? '').replace(/^作業中・/, '');

/** 上の欄の名前。役職名は付けず、同じ席が複数なら「 ×N」 */
export function boardNameText(nick, count = 1) {
  const n = String(nick ?? '').trim();
  return Number.isFinite(count) && count > 1 ? `${n} ×${Math.floor(count)}` : n;
}

/** 席の progress から表示の形を作る。kind: 'pct'(数字あり) / 'busy'(進行中・数字なし) / 'none'(出さない) */
/** 一覧が無い作業中の席の札: 「作業中・経過N分」(経過は作業開始からの実測。1分未満は「作業中」だけ。% は出さない) */
export const workingLabel = (workedMin) => (Number.isInteger(workedMin) && workedMin >= 1 && workedMin <= 9999 ? `作業中・経過${workedMin}分` : '作業中');

export function progressModel(p, { own = false, working = true, state = null, workedMin = null, doing = '', estimate = null } = {}) {
  const base = { pct: null, label: '', eta: '', etaMin: null, tagLine: '', agentsNote: '', current: own ? clip(doing, 40) : '', todos: [] }; // 自分用だけ、いま何をしているかの1行
  if (!working) return { kind: 'none', ...base };
  const raw = p && typeof p === 'object' ? (Number.isFinite(p.pct) ? p.pct : Number.isFinite(p.percent) ? p.percent : null) : null;
  if (raw === null) {
    // progressState は、一覧(progress)が無いときだけサーバーが付ける。準備中(動き始め)と、一覧が来ない作業を分ける
    const wl = workingLabel(workedMin);
    const et = estimateText(estimate);
    const tl = et ? `${wl}・${et}` : wl;
    base.eta = et;
    // 一覧が無い席にも、経過と予想の残りから出す目安の % とゲージを出す。「(目安)」を添え、95% で止める
    const guessPct = state !== 'preparing' ? estimatePct(workedMin, estimate) : null;
    if (guessPct !== null) return { kind: 'pct', ...base, pct: guessPct, etaMin: etaOk(estimate.min), label: `${guessPct}%`, tagLine: `${guessPct}%・${et}`, agentsNote: '(目安)', estimated: true };
    if (state === 'preparing') return { kind: 'prep', ...base, label: wl, tagLine: tl };
    if (state === 'none') return { kind: 'nolist', ...base, label: wl, tagLine: tl };
    return { kind: 'busy', ...base, label: wl, tagLine: tl };
  }
  const pct = Math.max(0, Math.min(100, Math.round(raw)));
  const counted = Number.isInteger(p.done) && Number.isInteger(p.total) && p.total > 0;
  const todos = own && Array.isArray(p.todos)
    ? p.todos.filter((t) => t && typeof t === 'object').map((t) => {
      const s = TODO_STATE[t.status] ?? PENDING;
      const text = clip(t.status === 'in_progress' ? (t.activeForm || t.content) : (t.content || t.activeForm), 40);
      return { text, status: TODO_STATE[t.status] ? t.status : 'pending', state: s.state, mark: s.mark };
    })
    : [];
  const etaMin = etaOk(p.etaMin);
  return {
    kind: 'pct', pct, etaMin,
    label: counted ? `${pct}%(${p.done}/${p.total}${p.basis === 'agents' ? '・目安' : ''})` : `${pct}%`,
    tagLine: (() => { const pc = p.basis === 'agents' ? `${pct}%(目安)` : `${pct}%`; return p.soon === true ? `${pc}・もうすぐ` : etaMin ? `${pc}・あと約${etaMin}分` : pc; })(), // 札の1行。分は目安があるときだけ。「もうすぐ」は一覧があり完了数が全体−1のときだけ(サーバーが soon を付ける)
    soon: p.soon === true,
    agentsNote: p.basis === 'agents' ? '(担当数・目安)' : '', // 担当の数から出した%(一覧の進みではない)ことを小さく添える
    eta: etaText(p.etaMin),
    current: own ? clip(p.current || doing, 40) : '',
    todos,
  };
}
