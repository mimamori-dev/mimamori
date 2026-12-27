import { reviewList, splitReviews } from './exchange-view.js';
import { reviewBadges } from './review-ui.js';
import { isOutsideClick, escAction, rejectedLabel } from './sns-ui.js';
// (mountPanels: フロアに入るたびに呼び、戻り値なしで scope.dispose() が全部片付ける)
// 成果物ボードと部長の発言パネル。floor.js が張るフロアのストリーム(window の mimamori:snapshot)を読むだけ(読み取りのみ)。
// 文字はすべて textContent で入れる(HTMLとして解釈しない)。パスは扱わない(題・ファイル名・一言だけ)。
export function mountPanels(scope) {
const { window, document, setInterval, setTimeout, requestAnimationFrame } = scope.globals;
(() => {
  'use strict';
  const feed = document.getElementById('feed');
  if (!feed) return;

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const KIND = { video: ['動画', '▶'], pdf: ['PDF', 'P'], pptx: ['資料', '▤'], xlsx: ['表', '▦'], html: ['ページ', '◎'], doc: ['文書', '≡'], image: ['画像', '◧'], other: ['その他', '◆'] };
  const pad = (n) => String(n).padStart(2, '0');
  const fmtDT = (ts) => { const d = new Date(ts); return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmtTime = (ts) => { const d = new Date(ts); return Number.isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  const mount = el('div', 'pn-mount');
  const answers = document.getElementById('answers');
  feed.insertBefore(mount, answers ? answers.nextSibling : feed.firstChild);

  // ---------- 成果物ボード ----------
  const dv = el('section', 'pn-sec pn-deliv');
  dv.setAttribute('aria-label', '成果物');
  const dvHead = el('h2', 'pn-h');
  const dvList = el('ul', 'pn-dv-list');
  const mobileMq = window.matchMedia('(max-width: 760px)'); // office.js・CSSと同じ境界。スマホは閲覧のみ
  mobileMq.addEventListener('change', () => { dvSig = ''; renderDeliverables(); });
  const dvFold = el('div', 'pn-fold-wrap');
  dv.append(dvHead, dvList, dvFold);

  // ---------- 部長の発言 ----------
  const tk = el('details', 'pn-sec pn-talk');
  tk.open = true;
  const tkSum = el('summary', null);
  const tkCount = el('small', null, '');
  tkSum.append(el('span', null, '部長の発言'), tkCount);
  const tkList = el('ul', 'pn-tk-list');
  tk.append(tkSum, tkList);

  // ---------- SNS用(Xなどに社長が自分で投稿するもの。未投稿 / 投稿済みを分けて見せる) ----------
  // 通知欄の外。画面上部の常設ボタン(件数バッジ)と、右に重ねて開く専用ドロワー
  const sn = el('aside', 'pn-sns-drawer panel'); // 3Dの広さは変えず、上に重ねる
  sn.id = 'sns-drawer';
  sn.setAttribute('aria-label', 'SNS用');
  sn.hidden = true;
  const snHead = el('h2', 'pn-h');
  const snClose = el('button', 'pn-sns-x', '閉じる');
  snClose.type = 'button';
  const snTop = el('div', 'pn-sns-top');
  snTop.append(snHead, snClose);
  const snList = el('ul', 'pn-dv-list pn-sns-list');
  const snErr = el('span', 'pn-err pn-sns-err');
  sn.append(snTop, snErr, snList);
  const snBtn = el('button', 'pn-sns-btn');
  snBtn.type = 'button';
  snBtn.id = 'sns-btn';
  snBtn.setAttribute('aria-controls', 'sns-drawer');
  snBtn.setAttribute('aria-expanded', 'false');
  snBtn.hidden = true;
  const snBtnN = el('span', 'pn-sns-n', '0');
  snBtn.append(document.createTextNode('SNS'), snBtnN);
  const snSetOpen = (on) => { sn.hidden = !on || mobileMq.matches; snBtn.setAttribute('aria-expanded', String(!sn.hidden)); };
  snBtn.addEventListener('click', () => { if (!mobileMq.matches) snSetOpen(sn.hidden); });
  snClose.addEventListener('click', () => { snSetOpen(false); snBtn.focus(); });
  // Esc: 差し戻しの入力欄の中なら入力欄だけ閉じる(入力中の文字を守る)。そうでなければ欄を閉じる(下の rjCloseByEsc は後で定義)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const inForm = !!(e.target && e.target.closest && e.target.closest('.pn-rj'));
    const act = escAction({ drawerOpen: !sn.hidden, inRejectForm: inForm });
    if (act === 'form') { if (!sn.hidden && sn.contains(e.target)) { e.preventDefault(); rjCloseByEsc(e.target); } }
    else if (act === 'drawer') { snSetOpen(false); snBtn.focus(); }
  });
  // 欄の外を押したら閉じる(フォーカスは動かさない。押した先の操作を邪魔しない)
  document.addEventListener('pointerdown', (e) => { if (!sn.hidden && isOutsideClick(e.target, [sn, snBtn])) snSetOpen(false); });
  const snBadge = (n) => { snBtnN.textContent = String(n); snBtn.classList.toggle('has', n > 0); snBtn.setAttribute('aria-label', `SNS用 未投稿${n}件`); };
  feed.insertBefore(snBtn, feed.firstChild); // 右の通知欄の上端(入力欄・3Dの右下には置かない)
  document.body.append(sn);
  scope.onDispose(() => sn.remove()); // body に足した SNS 用の枠は、フロアを出るとき消す

  // ---------- 作業見積もり(予想と実績の差。PC の画面だけ。数値・メモは遠隔には出ない) ----------
  const es_ = el('section', 'pn-sec pn-est');
  es_.setAttribute('aria-label', '作業見積もり');
  const esHead = el('h2', 'pn-h', '作業見積もり');
  const esList = el('ul', 'pn-dv-list pn-est-list');
  const esNote = el('p', 'pn-est-note', '予想は過去の同種作業からの感覚値(目安±2倍)');
  es_.append(esHead, esList, esNote);
  let esSig = '';
  const fmtTok = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n));
  const fmtPct = (n) => `${+Number(n).toFixed(1)}%`;
  const ratio = (a, e) => (a != null && e != null && e > 0 ? `${+(a / e).toFixed(1)}倍` : null);
  const line = (label, t, f, w, fmtT = fmtTok) => {
    const parts = [t != null ? `${fmtT(t)}トークン` : null, f != null ? `5時間 ${fmtPct(f)}` : null, w != null ? `週 ${fmtPct(w)}` : null].filter(Boolean);
    return el('div', 'pn-est-line', `${label} ${parts.length ? parts.join(' / ') : '未入力'}`);
  };
  function renderEstimates() {
    const list = snap?.estimates;
    if (!Array.isArray(list)) { es_.hidden = true; return; }
    es_.hidden = false;
    const sig = JSON.stringify(list);
    if (sig === esSig) return;
    esSig = sig;
    esList.replaceChildren(...(list.length ? list.slice().reverse().map((e) => {
      const li = el('li', `pn-card pn-est-card${e.done ? ' done' : ''}`);
      li.append(el('div', 'pn-card-title', e.title));
      if (e.auto) { // hook の事実だけから作った目安(分で出す。5時間枠は取れたときだけ)
        li.append(el('div', 'pn-est-line', `予想 ${e.predictedMin != null ? `約${e.predictedMin}分` : '履歴がまだありません'}(自動(目安))`));
        if (e.done) li.append(el('div', 'pn-est-line', `実績 ${e.actualMin ?? 0}分${e.actualFiveHourPct != null ? ` / 5時間 +${fmtPct(e.actualFiveHourPct)}` : ''}`));
        else li.append(el('div', 'pn-est-line pn-est-wait', '実績待ち'));
        return li;
      }
      li.append(line('予想', e.tokens, e.fiveHourPct, e.weekPct));
      if (e.actualTokens != null || e.actualFiveHourPct != null || e.actualWeekPct != null) {
        li.append(line('実績', e.actualTokens, e.actualFiveHourPct, e.actualWeekPct));
        const d = [ratio(e.actualTokens, e.tokens) && `トークン ${ratio(e.actualTokens, e.tokens)}`, ratio(e.actualFiveHourPct, e.fiveHourPct) && `5時間 ${ratio(e.actualFiveHourPct, e.fiveHourPct)}`, ratio(e.actualWeekPct, e.weekPct) && `週 ${ratio(e.actualWeekPct, e.weekPct)}`].filter(Boolean);
        li.append(el('div', 'pn-est-line pn-est-diff', `差(実績÷予想) ${d.length ? d.join(' / ') : '比べられません'}`));
      } else li.append(el('div', 'pn-est-line pn-est-wait', e.done ? '実績なし' : '実績待ち'));
      if (e.note) li.append(el('div', 'pn-card-meta', e.note));
      return li;
    }) : [el('li', 'pn-empty', 'まだ見積もりはありません')]));
  }

  // ---------- 動画の採点(成果物に結べない採点は、成果物の欄の下に「採点」として出す。評価ファイルに review が無ければ何も出さない) ----------
  const rvSec = el('section', 'pn-sec pn-rv');
  rvSec.setAttribute('aria-label', '採点');
  rvSec.hidden = true;
  let rvById = new Map();
  let rvSig = '';
  const openReview = (rv) => window.dispatchEvent(new CustomEvent('mimamori:review-click', { detail: { i: rv.i } }));
  function renderReviews() {
    const list = reviewList(snap?.evaluations);
    const delivs = Array.isArray(snap?.deliverables) && !mobileMq.matches ? snap.deliverables : [];
    const { byId, loose } = splitReviews(list, delivs);
    rvById = byId;
    const sig = `${JSON.stringify(list)}|${loose.length}`;
    if (sig === rvSig) return;
    rvSig = sig;
    rvSec.hidden = !loose.length;
    if (!loose.length) { rvSec.replaceChildren(); return; }
    const ul = el('ul', 'pn-rv-list');
    for (const rv of loose) { const li = el('li', 'pn-rv-item'); li.append(reviewBadges(document, rv, { title: rv.own ? rv.title : `採点 ${rv.i + 1}`, onOpen: openReview })); ul.append(li); }
    rvSec.replaceChildren(el('h2', 'pn-h', '採点'), ul);
  }
  mount.append(dv, rvSec, es_, tk);

  let snap = null;
  let dvSig = '';
  let tkSig = '';
  const expanded = new Set(); // 長文を広げた発言
  const busy = new Set();

  // ---------- 成果物の承認・差し戻し(コメント本文は画面のメモリだけ。console・保存・ログには出さない) ----------
  const RJ_MAX = 300;
  const rjLen = (v) => Array.from(String(v).trim()).length; // サーバーと同じ: 前後の空白を除いたコードポイント数
  const ACTIVE = new Set(['new', 'opened', 'approving', 'rejecting']);
  const rjOpen = new Set(); // 差し戻しの入力欄を開いている成果物 id
  const rjNodes = new Map(); // id -> { wrap, ta, count, send }(再描画しても同じ欄を使い回し、入力中の文字を守る)
  const errs = new Map(); // id -> 送れなかったときの短い文
  const fold = { approved: false, rejected: false, snsRejected: false };
  let dvLocal = 0; // 画面側の状態が変わったら再描画する印

  async function post(path, body, id) {
    if (busy.has(id)) return false;
    busy.add(id);
    errs.delete(id);
    let ok = false;
    try {
      // いまのフロアへ送る(印が無いと、見ているフロアではなく既定のフロアに届いてしまう)
      const fk = /^#\/floor\/([A-Za-z0-9_-]{1,64})/.exec(window.location.hash)?.[1];
      const r = await fetch(fk ? `${path}?floor=${encodeURIComponent(fk)}` : path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      ok = r.ok;
      if (!ok) errs.set(id, r.status === 409 ? 'すでに操作済みです' : `送れませんでした(エラー ${r.status})`);
    } catch { errs.set(id, '送れませんでした(通信エラー)'); }
    busy.delete(id);
    dvLocal++; dvSig = ''; renderDeliverables();
    return ok;
  }

  function rjCheck(id, n) {
    const len = rjLen(n.ta.value);
    const over = len > RJ_MAX;
    n.count.textContent = `${len}/${RJ_MAX}`;
    n.count.classList.toggle('over', over);
    n.send.disabled = n.ta.disabled || over || busy.has(id);
  }

  function rjCloseByEsc(ta) {
    const hit = [...rjNodes.entries()].find(([, n]) => n.ta === ta);
    if (!hit) return;
    rjOpen.delete(hit[0]);
    dvLocal++; dvSig = ''; renderDeliverables();
  }

  function rejectForm(d, confirming) {
    let n = rjNodes.get(d.id);
    if (!n) {
      const wrap = el('div', 'pn-rj');
      const label = el('label', 'pn-rj-l', '差し戻しのコメント(任意)');
      const ta = el('textarea', 'pn-rj-ta');
      ta.rows = 2;
      ta.placeholder = '直してほしい点を書いてください';
      ta.setAttribute('autocomplete', 'off');
      ta.setAttribute('aria-label', '差し戻しのコメント');
      const row = el('div', 'pn-rj-row');
      const count = el('span', 'pn-rj-count', `0/${RJ_MAX}`);
      const send = el('button', 'pn-btn main', '差し戻しを送る');
      send.type = 'button';
      row.append(count, send);
      wrap.append(label, ta, row);
      n = { wrap, ta, count, send };
      const id = d.id;
      ta.addEventListener('input', () => rjCheck(id, n));
      send.addEventListener('click', () => {
        const comment = ta.value.trim();
        if (rjLen(comment) > RJ_MAX) return;
        rjOpen.add(id);
        post('/deliverable-reject', comment ? { id, comment } : { id }, id);
      });
      rjNodes.set(d.id, n);
    }
    n.ta.disabled = confirming;
    rjCheck(d.id, n);
    return n.wrap;
  }

  // 投稿済みの自動削除までの残り(サーバーの猶予 snap.snsGraceMs と postedAt から出す)。1分未満は秒、以上は分(切り上げ)
  function tickExpire(sp) {
    const left = Number(sp.dataset.until) - Date.now();
    sp.textContent = left <= 0 ? 'まもなく掲示板から消えます' : left < 60000 ? `あと${Math.ceil(left / 1000)}秒で掲示板から消えます` : `あと${Math.ceil(left / 60000)}分で掲示板から消えます`;
  }

  function tickUndo(btn) {
    const until = Number(btn.dataset.until);
    btn.textContent = btn.dataset.until !== '' && Number.isFinite(until) ? `取り消す(あと${Math.max(0, Math.ceil((until - Date.now()) / 1000))}秒)` : '取り消す';
  }

  // 投稿文の表示とコピー。clipboard が使えない・拒否されたときは文を選択状態にして、手で Ctrl+C できるようにする
  function snsText(d) {
    const box = el('div', 'pn-sns-post');
    const p = el('p', 'pn-sns-text', d.postText);
    const bar = el('div', 'pn-sns-bar');
    const msg = el('span', 'pn-sns-msg', '');
    msg.setAttribute('role', 'status');
    const cp = el('button', 'pn-btn ghost', 'コピー');
    cp.type = 'button';
    const select = () => { try { const s = window.getSelection(); s.removeAllRanges(); const r = document.createRange(); r.selectNodeContents(p); s.addRange(r); } catch { /* 無視 */ } };
    cp.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(d.postText); msg.textContent = 'コピーしました'; }
      catch { select(); msg.textContent = 'コピーできませんでした。選択したので Ctrl+C で'; }
    });
    bar.append(el('small', null, `${Array.from(d.postText).length}字`), msg, cp);
    box.append(p, bar);
    return box;
  }

  function card(d) {
    const [label, icon] = KIND[d.kind] ?? KIND.other;
    const st = d.status;
    const approving = st === 'approving';
    const rejecting = st === 'rejecting';
    const final = st === 'approved' || st === 'rejected';
    const li = el('li', `pn-card${d.sns ? (st === 'rejected' ? ' sns done' : d.posted ? ' sns posted' : ' sns pending') : final ? ' done' : st === 'new' ? ' new' : ''}`);
    const top = el('div', 'pn-card-top');
    const ic = el('span', 'pn-ic', icon);
    ic.setAttribute('aria-hidden', 'true');
    const tx = el('div', 'pn-card-tx');
    if (d.candidate) tx.append(el('span', 'pn-sns-badge pending', '候補'));
    if (d.sns) tx.append(st === 'rejected' && !d.posted ? el('span', 'pn-sns-badge rejected', '差し戻し済み') : el('span', `pn-sns-badge ${d.posted ? 'posted' : 'pending'}`, d.posted ? `投稿済み ${fmtDT(d.postedAt)}`.trim() : '未投稿'));
    tx.append(el('b', 'pn-card-title', d.title ?? ''));
    tx.append(el('small', 'pn-card-meta', [label, d.fileName, fmtTime(d.createdAt)].filter(Boolean).join(' ・ ')));
    if (d.note) tx.append(el('span', 'pn-card-note', d.note));
    top.append(ic, tx);
    li.append(top);
    const rvd = rvById.get(d.id);
    if (rvd) li.append(reviewBadges(document, rvd, { onOpen: openReview }));
    if (d.sns && d.postText) li.append(snsText(d));
    const row = el('div', 'pn-card-act');
    let dangerRow = null;
    if (approving || rejecting) {
      const bar = el('div', `pn-confirm${rejecting ? ' rej' : ''}`);
      bar.setAttribute('role', 'status');
      bar.append(el('span', 'pn-confirm-tx', approving ? '承認を送りました。' : '差し戻しを送りました。'));
      const u = el('button', 'pn-btn undo', '取り消す');
      u.type = 'button';
      u.dataset.until = d.confirmAt != null ? String(d.confirmAt) : '';
      u.addEventListener('click', () => post('/deliverable-undo', { id: d.id }, d.id));
      bar.append(u);
      row.append(bar);
      tickUndo(u);
    } else {
      if (st === 'approved') row.append(el('span', 'pn-ok', '承認済み'));
      else if (st === 'rejected') row.append(el('span', 'pn-ng', rejectedLabel(d)));
      else if (st === 'opened') row.append(el('span', 'pn-ok', '確認中(開きました)'));
      const o = el('button', `pn-btn ${final ? 'ghost' : 'main'}`, '開く');
      o.type = 'button';
      o.addEventListener('click', () => post('/deliverable-open', { id: d.id }, d.id));
      row.append(o);
      if (d.sns) {
        // SNSに添付するファイルを選ぶため、置き場のフォルダをエクスプローラーで開く(ファイルは選択済み)
        const fo = el('button', 'pn-btn folder', '📁 画像の場所を開く(SNSに添付)');
        fo.type = 'button';
        fo.title = 'このファイルのあるフォルダをエクスプローラーで開き、ファイルを選択した状態にします。Xの投稿画面に添付するときに使います';
        fo.addEventListener('click', () => post('/deliverable-reveal', { id: d.id }, d.id));
        row.append(fo);
      }
      if (!final) {
        const a = el('button', 'pn-btn ok', '承認');
        a.type = 'button';
        a.addEventListener('click', () => post('/deliverable-approve', { id: d.id }, d.id));
        const r = el('button', `pn-btn ghost${rjOpen.has(d.id) ? ' on' : ''}`, '差し戻し');
        r.type = 'button';
        r.setAttribute('aria-expanded', String(rjOpen.has(d.id)));
        r.addEventListener('click', () => { if (rjOpen.has(d.id)) rjOpen.delete(d.id); else rjOpen.add(d.id); dvLocal++; dvSig = ''; renderDeliverables(); });
        row.append(a, r);
        if (d.sns) {
          // 却下: コメント無しで1回で下げる(SNS の下書きを使わないとき)。送ったあとの「取り消す」の猶予は差し戻しと同じ
          // 承認・差し戻しのすぐ隣だと押し間違えるので、別の段に離し、危険色にする
          const ng = el('button', 'pn-btn reject', '却下');
          ng.type = 'button';
          ng.title = 'この投稿案を使わないことにします(コメントなし。送ったあと数秒は「取り消す」で戻せます)';
          ng.addEventListener('click', () => { rjOpen.delete(d.id); post('/deliverable-reject', { id: d.id }, d.id); });
          dangerRow = el('div', 'pn-card-danger');
          dangerRow.append(el('small', 'pn-danger-cap', 'この案を使わないとき'), ng);
        }
      }
      if (st === 'rejected') {
        // 差し戻し済みは履歴から消せる(既存の dismiss 経路。猶予つき)
        const x = el('button', 'pn-btn ghost', '消す');
        x.type = 'button';
        x.addEventListener('click', () => post('/deliverable-dismiss', { id: d.id }, d.id));
        row.append(x);
      }
      if (d.sns && !(st === 'rejected' && !d.posted)) {
        // 社長が自分で X に投稿した後に押す記録(AI は投稿しない)
        const pb = el('button', `pn-btn ${d.posted ? 'ghost' : 'amber'}`, d.posted ? '未投稿に戻す' : '投稿済みにする');
        pb.type = 'button';
        pb.addEventListener('click', () => post(d.posted ? '/deliverable-unposted' : '/deliverable-posted', { id: d.id }, d.id));
        row.append(pb);
        if (d.posted && Number.isFinite(d.postedAt) && Number.isFinite(snap?.snsGraceMs)) {
          const ex = el('span', 'pn-sns-expire');
          ex.setAttribute('role', 'status');
          ex.dataset.until = String(d.postedAt + snap.snsGraceMs);
          tickExpire(ex);
          row.append(ex);
        }
      }
    }
    li.append(row);
    if (dangerRow) li.append(dangerRow);
    if (errs.has(d.id)) li.append(el('span', 'pn-err', errs.get(d.id)));
    if (rejecting || (!final && !approving && rjOpen.has(d.id))) li.append(rejectForm(d, rejecting));
    return li;
  }

  function foldSec(key, title, items) {
    const det = el('details', 'pn-fold');
    det.open = fold[key];
    det.append(el('summary', null, `${title} ${items.length}件`));
    det.addEventListener('toggle', () => { fold[key] = det.open; });
    const ul = el('ul', 'pn-dv-list pn-dv-fold');
    ul.append(...items.map(card));
    det.append(ul);
    return det;
  }

  function renderDeliverables() {
    renderReviews();
    if (!snap || (!Array.isArray(snap.deliverables) && !Number.isFinite(snap.deliverableCount))) { dv.hidden = true; snBtn.hidden = true; snSetOpen(false); return; }
    snBtn.hidden = false;
    snBadge((snap.snsCounts ?? { pending: 0 }).pending);
    if (mobileMq.matches) snSetOpen(false);
    dv.hidden = false;
    // 撮影モード(Cookie mimamori_view=std。画面共有・録画向け)も、スマホ幅・遠隔と同じ件数だけ。開く・承認などのボタンを出さない(NT-12・DL-15)
    if (!Array.isArray(snap.deliverables) || mobileMq.matches || document.cookie.split(';').some((c) => c.trim() === 'mimamori_view=std')) {
      // 遠隔・スマホ幅: 件数だけ(ボタン・入力欄・取り消しバーなし。入力中の下書きは残す)
      const n = Array.isArray(snap.deliverables) ? snap.deliverables.filter((d) => ACTIVE.has(d.status)).length : snap.deliverableCount;
      const sc = snap.snsCounts ?? { pending: 0, posted: 0 };
      const sig = `r${n}|${sc.pending}|${sc.posted}`;
      if (sig === dvSig) return;
      dvSig = sig;
      // SNS用は件数と状態バッジだけ(閲覧専用。題・文面・ボタンなし)
      snHead.replaceChildren(document.createTextNode('SNS用 '), el('span', 'pn-sns-badge pending', `未投稿 ${sc.pending}`), document.createTextNode(' '), el('span', 'pn-sns-badge posted', `投稿済み ${sc.posted}`));
      snErr.textContent = '';
      snList.replaceChildren();
      dvHead.replaceChildren(document.createTextNode(`成果物 ${n}件`), el('small', null, '(PCで確認)'));
      dvList.replaceChildren();
      dvFold.replaceChildren();
      return;
    }
    const all = snap.deliverables.filter((d) => d.status !== 'dismissed');
    const items = all.filter((d) => !d.sns);
    const snsAll = all.filter((d) => d.sns);
    const snsNg = snsAll.filter((d) => d.status === 'rejected' && !d.posted);
    const snsItems = snsAll.filter((d) => !snsNg.includes(d)).sort((a, b) => (a.posted === b.posted ? b.createdAt - a.createdAt : a.posted ? 1 : -1)); // 未投稿を上、新しい順
    const sig = `${JSON.stringify(all)}|${snap.snsError ?? ''}|${dvLocal}|${[...rjOpen].join(',')}|${JSON.stringify(snap.evaluations?.reviews ?? null)}`;
    if (sig === dvSig) return;
    dvSig = sig;
    const act = items.filter((d) => ACTIVE.has(d.status));
    const okd = items.filter((d) => d.status === 'approved');
    const ngd = items.filter((d) => d.status === 'rejected');
    const keep = new Set([...act, ...snsItems.filter((d) => ACTIVE.has(d.status))].map((d) => d.id));
    // 入力中の欄は、並べ直しで一度外れても、文字・カーソル・フォーカスを戻す
    const ae = document.activeElement;
    const focused = [...rjNodes.entries()].find(([, n]) => n.ta === ae);
    const sel = focused ? [ae.selectionStart, ae.selectionEnd] : null;
    for (const id of [...rjOpen]) if (!keep.has(id)) rjOpen.delete(id);
    for (const id of [...rjNodes.keys()]) if (!keep.has(id)) rjNodes.delete(id); // 確定・消えた分の下書きは捨てる
    dvHead.replaceChildren(document.createTextNode(`成果物 ${act.length}件(確認待ち)`));
    dvList.replaceChildren(...(act.length ? act.map(card) : [el('li', 'pn-empty', '確認待ちの成果物はありません')]));
    dvFold.replaceChildren(...(okd.length ? [foldSec('approved', '承認済み', okd)] : []), ...(ngd.length ? [foldSec('rejected', '差し戻し', ngd)] : []));
    const sc = snap.snsCounts ?? { pending: 0, posted: 0 };
    snHead.replaceChildren(document.createTextNode('SNS用 '), el('span', 'pn-sns-badge pending', `未投稿 ${sc.pending}`), document.createTextNode(' '), el('span', 'pn-sns-badge posted', `投稿済み ${sc.posted}`));
    snErr.textContent = snap.snsError ?? '';
    snList.replaceChildren(...snsItems.map(card), ...(snsNg.length ? [(() => { const li = el('li', 'pn-sns-ngwrap'); li.append(foldSec('snsRejected', '差し戻し済み', snsNg)); return li; })()] : []));
    if (focused) {
      const t = rjNodes.get(focused[0])?.ta;
      if (t && t.isConnected && !t.disabled) { t.focus(); try { t.setSelectionRange(sel[0], sel[1]); } catch { /* 無視 */ } }
    }
  }

  function renderTalk() {
    const list = snap?.talk;
    if (!Array.isArray(list)) { tk.hidden = true; return; }
    tk.hidden = false;
    const sig = JSON.stringify(list);
    if (sig === tkSig) return;
    const atTop = tkList.scrollTop < 30; // 新しい発言が一番上。読み返し(下へスクロール)中は動かさない
    tkSig = sig;
    tkCount.textContent = list.length ? `${list.length}件` : '';
    // 新しい順に表示する。key は元の並びの番号 i を使い、「続きを読む」の開閉状態を保つ
    tkList.replaceChildren(...(list.length ? list.map((t, i) => [t, i]).reverse().map(([t, i]) => {
      const key = `${t.ts}|${i}`;
      const li = el('li', 'pn-msg');
      const head = el('div', 'pn-msg-head');
      head.append(el('b', null, t.who ?? ''), el('small', null, t.ts != null ? fmtTime(t.ts) : ''));
      const body = el('p', 'pn-msg-text', t.text ?? '');
      const s = String(t.text ?? '');
      const long = s.length > 90 || s.split('\n').length > 3;
      if (long && !expanded.has(key)) body.classList.add('clamp');
      li.append(head, body);
      if (long) {
        const b = el('button', 'pn-more', expanded.has(key) ? '閉じる' : '続きを読む');
        b.type = 'button';
        b.addEventListener('click', () => {
          if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
          tkSig = '';
          renderTalk();
        });
        li.append(b);
      }
      return li;
    }) : [el('li', 'pn-empty', 'まだ発言はありません')]));
    if (atTop) tkList.scrollTop = 0;
  }

  function render() { renderDeliverables(); renderEstimates(); renderTalk(); }

  // 接続は floor.js(office.js)が張った1本のフロアのストリームを使う(接続を増やさない)
  window.addEventListener('mimamori:snapshot', (e) => { try { if (e.detail) { snap = e.detail; render(); } } catch { /* 無視 */ } });
  setInterval(() => {
    if (snap?.deliverables) renderDeliverables();
    for (const b of dvList.querySelectorAll('.pn-btn.undo')) tickUndo(b);
    for (const x of snList.querySelectorAll('.pn-sns-expire')) tickExpire(x);
  }, 1000);
})();

// 左カラムの項目の折りたたみ。開閉は localStorage に記憶(使えなくても動く)。フォルダ構成(#explorer)は自前の開閉があるので対象外。
(() => {
  const col = document.getElementById('leftcol');
  if (!col) return;
  const KEY = 'mimamori.folded';
  const heads = { hud: '.hud-head', instr: '.in-head' };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch {} };
  const setup = (p) => {
    if (p.classList.contains('fold-on') || !p.id || !heads[p.id]) return;
    const head = p.querySelector(':scope > ' + heads[p.id]);
    if (!head) return;
    p.classList.add('fold-on');
    head.classList.add('fold-head');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'fold-btn';
    const label = p.getAttribute('aria-label') || p.id;
    const apply = (f) => { p.classList.toggle('folded', f); b.setAttribute('aria-expanded', String(!f)); b.title = f ? '開く' : '閉じる'; b.setAttribute('aria-label', label + (f ? 'を開く' : 'を閉じる')); };
    apply(!!saved[p.id]);
    b.addEventListener('click', () => { const f = !p.classList.contains('folded'); apply(f); if (f) saved[p.id] = 1; else delete saved[p.id]; save(); });
    p.appendChild(b);
  };
  const run = () => col.querySelectorAll(':scope > .panel').forEach(setup);
  run();
  const mo = new MutationObserver(run);
  mo.observe(col, { childList: true });
  scope.onDispose(() => mo.disconnect());
})();
}
