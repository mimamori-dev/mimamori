// 重い承認カード(kind:'approve')。floor.js が張るフロアのストリーム(window の mimamori:snapshot)を読む。
// 実コマンド・対象・補足などサーバー由来の文字は、すべて textContent で入れる(innerHTML は使わない=表示の偽装を防ぐ)。
// 操作(POST)はPCの画面だけ。スマホ幅・遠隔では「PC画面で承認してください」を出し、ボタンは出さない。
// key: 表示中の階のキー。承認の操作は、この階のカードにだけ届く(別の階のカードは触れない。設計書 floor-design.md 11章)
export function mountApprove(scope, { key = null } = {}) {
const { window, document, setInterval, setTimeout, requestAnimationFrame } = scope.globals;
(() => {
  'use strict';
  const anchor = document.getElementById('decision');
  if (!anchor) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  // 表示の直前にも、サーバーと同じ伏せ字の共通関数(/shared/redact.mjs)を通す。読み込めるまでは中身を出さない
  let redactText = () => '';
  import('/shared/redact.mjs').then((m) => { redactText = m.redactText; }).catch(() => {});
  const safe = (v) => redactText(String(v ?? ''));
  const mobileMq = window.matchMedia('(max-width: 760px)');
  const box = el('section', 'panel');
  box.id = 'approval';
  box.setAttribute('aria-label', '重い承認');
  box.hidden = true;
  anchor.parentNode.insertBefore(box, anchor);

  let snap = null;
  let sig = '';
  let curId = null;
  let live = {}; // 毎ティック更新する要素
  const typed = new Map(); // 承認カード id -> 入力中の確認語(再描画で消さない)
  let busy = false;
  let errMsg = '';

  const fmtLeft = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const TERMINAL = new Set(['rejected', 'expired']);
  // 標準の表示では、サーバーがコマンドの中身を送らない(許可リスト)。中身を見ずに承認しないよう、承認は「自分用の表示」でだけ行う(拒否はどちらでも可)
  const ownView = () => document.cookie.split(';').some((c) => c.trim() === 'mimamori_view=own');
  const OWN_HINT = '標準の表示ではコマンドの中身を出していません。承認するときは「⚙ 通知・読み上げの設定」の「👁 自分用の表示」をONにして、中身を確かめてください(撮影用の表示では承認・拒否のボタンを出しません)';

  async function post(path, body) {
    if (busy) return;
    busy = true; errMsg = '';
    try {
      const r = await fetch(key ? `${path}?floor=${encodeURIComponent(key)}` : path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) errMsg = r.status === 403 ? 'PC本人の画面の操作として受け付けられませんでした(画面を読み込み直してください)'
        : r.status === 409 ? 'すでに状態が変わっています(画面を見直してください)'
        : r.status === 400 ? '確認の語が違います'
        : r.status === 422 ? '事前審査に不合格があるため許可できません'
        : `送れませんでした(エラー ${r.status})`;
    } catch { errMsg = '送れませんでした(通信エラー)'; }
    busy = false;
    sig = ''; render();
  }

  function checksRow(a) {
    const row = el('div', 'ap-checks');
    row.append(el('span', 'ap-k', '事前審査(部長の申告)'));
    for (const c of Array.isArray(a.checks) ? a.checks : []) {
      const st = c.ok === true ? 'ok' : c.ok === false ? 'ng' : 'na';
      row.append(el('span', `ap-chip ${st}`, `${String(c.name ?? '')} ${st === 'ok' ? '合格' : st === 'ng' ? '不合格' : '未実施'}`));
    }
    return row;
  }

  function body(a) {
    const frag = document.createDocumentFragment();
    frag.append(el('div', 'ap-k', '実行されるコマンド(全文)'));
    frag.append(el('pre', 'ap-cmd', String(a.commandText ?? '')));
    const meta = el('dl', 'ap-meta');
    const row = (k, v, cls) => { meta.append(el('dt', '', k), el('dd', cls ?? '', v)); };
    row('対象', safe(a.target).trim() || '(コマンドから読み取れませんでした)', 'ap-target');
    if (a.amount != null && a.amount !== '') row('金額', Number.isFinite(Number(a.amount)) ? `${Number(a.amount).toLocaleString('ja-JP')} 円` : String(a.amount), 'ap-amt'); // 標準の表示ではサーバーが「(金額)」に伏せる
    row('戻せるか', a.reversible ? '戻せる' : '戻せない(取り消せない操作です)', a.reversible ? '' : 'ap-warn');
    frag.append(meta, checksRow(a));
    if (a.note) { const n = el('div', 'ap-note'); n.append(el('span', 'ap-k', '部長の補足(参考)'), el('p', '', safe(a.note))); frag.append(n); }
    return frag;
  }

  function build(a, canAct, extra) {
    box.className = `panel ap-${a.tier === 'critical' ? 'critical' : 'heavy'} ap-step-${a.step}`;
    live = {};
    const head = el('div', 'ap-head');
    head.append(el('b', 'ap-title', a.tier === 'critical' ? '最重の承認が必要です' : '重い操作の承認が必要です'));
    if (extra > 0) head.append(el('span', 'ap-more', `ほか ${extra} 件`));
    box.replaceChildren(head);
    if (a.step === 'mismatch') box.append(el('p', 'ap-alert', '承認と違うコマンドが実行されかけたため止めました(1文字でも違えば通りません)。内容を確かめて、もう一度進めてください。'));
    const step = a.step;
    if (TERMINAL.has(step)) {
      box.append(el('p', 'ap-result', step === 'rejected' ? '拒否しました。このコマンドは実行されません' : '期限が切れました。必要なら部長にもう一度依頼してください'));
      box.append(el('pre', 'ap-cmd dim', String(a.commandText ?? '')));
      return;
    }
    if (step === 'approved') box.append(el('p', 'ap-result ok', '許可済みです。部長のコマンド実行を待っています(1回だけ有効)'));
    box.append(body(a));
    const left = el('p', 'ap-exp'); live.exp = left;
    if (step !== 'grace') box.append(left);
    if (!canAct) { box.append(el('p', 'ap-pc', 'PC画面で承認してください(スマホ・遠隔は閲覧のみ)')); return; }
    const bar = el('div', 'ap-bar');
    const mk = (cls, text, fn) => { const b = el('button', `ap-btn ${cls}`, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const spacer = el('span', 'ap-gap');
    if (!ownView() && step !== 'grace' && step !== 'approved') {
      // 撮影モード・標準の表示では、許可を与える側(承認・拒否)の操作ボタンを描かない(NT-12・SH-11。画面共有での押し間違いを防ぐ)。取り消す側(grace・approved)は残す
      box.append(el('p', 'ap-pc', OWN_HINT));
      // 依頼そのものを取り消すボタンだけは出す(grace の「取り消す」と同じ経路。承認する側は出さない)
      if (step === 'card' || step === 'confirm') { bar.append(cancelBtn()); box.append(bar); }
      return;
    } else if (step === 'card' || step === 'mismatch') {
      bar.append(mk('deny', '拒否', () => post('/approve-cancel', { id: a.id })), spacer, mk('go', '承認へ進む', () => post('/approve-step', { id: a.id })));
    } else if (step === 'confirm') {
      let word = null;
      if (a.tier === 'critical' && a.confirmWord) {
        const w = el('div', 'ap-word');
        const lab = el('label', 'ap-k', `最重の操作です。確認のため、${String(a.amount ?? '') === String(a.confirmWord) ? 'コマンドに含まれる金額の数字' : '上のコマンドの末尾の4文字(空白を除く)'}を入力してください${a.confirmWord === '(金額)' ? '(標準の表示では伏せています。本物を確かめるには「⚙ 通知・読み上げの設定」の「自分用の表示」をONにしてください)' : ''}`);
        const inp = el('input', 'ap-input'); inp.type = 'text'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.id = `ap-w-${a.id}`; inp.value = typed.get(a.id) ?? '';
        lab.htmlFor = inp.id; word = inp; w.append(lab, inp); box.append(w);
      }
      const fail = (a.checks ?? []).some((c) => c.ok === false);
      const grant = mk('go grant', '実行を許可', () => post('/approve-confirm', { id: a.id, ...(word ? { word: word.value.trim() } : {}) }));
      const upd = () => { if (word) typed.set(a.id, word.value); grant.disabled = fail || (word != null && word.value.trim() === ''); }; // 照合はサーバー(標準の表示では確認の言葉が伏せてあるため、画面では比べない)
      if (word) word.addEventListener('input', upd);
      upd();
      bar.append(mk('deny', '拒否', () => post('/approve-cancel', { id: a.id })), spacer, grant);
      if (fail) box.append(el('p', 'ap-alert', '事前審査に不合格があるため、許可できません'));
    } else if (step === 'grace') {
      const c = el('p', 'ap-count'); live.count = c; box.append(c);
      bar.append(cancelBtn());
    } else if (step === 'approved') {
      bar.append(mk('deny', '許可を取り消す', () => post('/approve-cancel', { id: a.id })));
    }
    box.append(bar);
    if (errMsg) box.append(el('p', 'ap-err', errMsg));
    function cancelBtn() { return mk('deny big', '取り消す', () => post('/approve-cancel', { id: a.id })); }
  }

  function render() {
    const list = snap?.approvalOn === false || !Array.isArray(snap?.approvals) ? [] : snap.approvals.filter((a) => a && a.kind === 'approve' && typeof a.id === 'string');
    if (!list.length) { box.hidden = true; sig = ''; curId = null; return; }
    // 動かせる段階のものを先に、終わったものは後ろへ
    const rank = (a) => (TERMINAL.has(a.step) ? 2 : a.step === 'approved' ? 1 : 0);
    const sorted = [...list].sort((x, y) => rank(x) - rank(y));
    const a = sorted[0];
    const canAct = snap?.inbox?.canSend === true && !mobileMq.matches;
    const s = `${a.id}|${a.step}|${canAct}|${sorted.length}|${errMsg}|${a.commandText}|${a.note}|${(a.checks ?? []).map((c) => c.ok).join()}`;
    const appeared = box.hidden;
    box.hidden = false;
    curId = a.id;
    if (s !== sig) { sig = s; build(a, canAct, sorted.length - 1); }
    tick();
    if (appeared && mobileMq.matches && window.scrollY < 30) { // スマホは3Dの下に出るので、見落とさないよう帯の見える位置まで送る(office.js の確認カードと同じ)
      requestAnimationFrame(() => { const st = document.getElementById('stage'); const top = box.getBoundingClientRect().top + window.scrollY - coveredTop(st) - 8; if (top > 0 && window.scrollY < 30) window.scrollTo({ top, behavior: 'auto' }); });
    }
  }

  // 画面の上で固定の物が覆っている高さ: 上の帯(と吹き出し)の下端と、その下に貼りつく3Dの舞台の下端のうち大きいほう。カードの上端をこの下に出す
  function coveredTop(st) {
    const bottom = (id) => { const e = document.getElementById(id); return e ? Math.max(0, e.getBoundingClientRect().bottom) : 0; };
    const bar = bottom('building-bar');
    return Math.max(bar + (st ? st.offsetHeight : 0), bottom('quota-notice'));
  }

  function tick() {
    const a = curId && Array.isArray(snap?.approvals) ? snap.approvals.find((x) => x && x.id === curId) : null;
    if (!a) return;
    const now = Date.now();
    if (live.exp) live.exp.textContent = a.step === 'approved' ? `許可の有効期限まで ${fmtLeft(a.expiresAt - now)}` : `承認待ちの期限まで ${fmtLeft(a.expiresAt - now)}`;
    if (live.count) live.count.textContent = `あと ${Math.max(0, Math.ceil((a.graceUntil - now) / 1000))} 秒で許可が確定します。やめるなら「取り消す」`;
  }
  setInterval(() => { if (!box.hidden) tick(); }, 250);
  mobileMq.addEventListener('change', () => { sig = ''; render(); });

  window.addEventListener('mimamori:snapshot', (e) => { try { if (e.detail) { snap = e.detail; render(); } } catch { /* 無視 */ } });
  scope.onDispose(() => box.remove());
})();
}
