// フロアの上の帯: PC作業中(書き出し中)を、作業ごとに1行ずつ。止まっているかもの行・完了の行。snapshot.pcJobs だけを読む(接続は増やさない)。
// 文は textContent にだけ入れる(HTML にしない)。通知音は attention.js の beep(通知音の設定がオンの時だけ鳴る)を共有する。
import { bandModel, createDoneTracker, DONE_SHOW_MS, DONE_CONFIRM_MS } from './pc-jobs-view.js';

export function mountPcBand(scope) {
  const { window, document, setTimeout } = scope.globals;
  const clearTimeout = (id) => globalThis.clearTimeout(id); // scope が追跡する setTimeout の id は、そのまま止められる
  const bar = document.getElementById('pcband');
  if (!bar) return;
  const rowsEl = bar.querySelector('.pcband-rows');
  const more = bar.querySelector('.pcband-more');
  const panel = document.getElementById('pcpanel');
  const panelRows = panel?.querySelector('.pcpanel-rows');
  const panelX = panel?.querySelector('.pcpanel-x');
  const tracker = createDoneTracker();
  const confirming = new Map(); // id -> { job, timer }(消えて、完了と見なすのを待っている)
  const done = new Map(); // id -> { job, timer }(「完了」を出している最中)
  let jobs = []; let remote = false; let panelOpen = false;

  const mkRow = (r) => {
    const row = document.createElement('div');
    row.className = `pcrow${r.stale ? ' is-stale' : ''}${r.done ? ' is-done' : ''}`;
    const t = document.createElement('span'); t.className = 'pcrow-t'; t.textContent = r.text;
    row.append(t);
    if (!r.done && !r.unknown) {
      const b = document.createElement('span'); b.className = 'pcrow-bar'; b.setAttribute('role', 'progressbar');
      b.setAttribute('aria-valuemin', '0'); b.setAttribute('aria-valuemax', '100'); b.setAttribute('aria-valuenow', String(r.percent)); b.setAttribute('aria-label', 'PC作業の進み具合');
      const i = document.createElement('i'); i.style.width = `${r.percent}%`; b.append(i); row.append(b);
    }
    return row;
  };
  const fill = (el, list) => { el.textContent = ''; for (const r of list) el.append(mkRow(r)); };
  const setH = () => {
    const root = document.documentElement;
    const h = bar.hidden ? 0 : Math.ceil(bar.getBoundingClientRect?.().height || 0);
    root.style?.setProperty?.('--pc-h', `${h || 44}px`);
  };

  function render() {
    const shownJobs = [...jobs, ...[...confirming.values()].map((c) => c.job).filter((j) => !jobs.some((x) => x.id === j.id))];
    const m = bandModel(shownJobs, { remote, doneJobs: [...done.values()].map((d) => d.job) });
    if (!m) { bar.hidden = true; document.documentElement.classList?.toggle('has-pc', false); closePanel(false); return; }
    bar.dataset.state = m.state;
    bar.classList.toggle('is-many', m.overflow);
    fill(rowsEl, m.visible);
    if (more) {
      more.hidden = !m.overflow;
      more.textContent = m.overflow ? `全部の一覧を開く(全${m.total}件)` : '';
      more.setAttribute('aria-expanded', String(panelOpen));
    }
    if (panelRows) fill(panelRows, m.rows);
    if (!m.overflow) closePanel(false);
    bar.hidden = false;
    document.documentElement.classList?.toggle('has-pc', true);
    setH();
  }
  function openPanel() { if (!panel || panelOpen) return; panelOpen = true; panel.hidden = false; more?.setAttribute('aria-expanded', 'true'); panelX?.focus?.(); }
  function closePanel(refocus = true) { if (!panel || !panelOpen) return; panelOpen = false; panel.hidden = true; more?.setAttribute('aria-expanded', 'false'); if (refocus) more?.focus?.(); }

  function onSnap(snap) {
    remote = !!snap && snap.inbox?.canSend === false;
    jobs = Array.isArray(snap?.pcJobs) ? snap.pcJobs.filter((j) => j && typeof j === 'object') : [];
    const ev = tracker.update(jobs);
    for (const id of ev.back) {
      const c = confirming.get(id); if (c) { clearTimeout(c.timer); confirming.delete(id); }
      const d = done.get(id); if (d) { clearTimeout(d.timer); done.delete(id); }
    }
    for (const j of ev.gone) {
      if (confirming.has(j.id) || done.has(j.id)) continue;
      // 一覧から消えても、書き換え中の一瞬のこともあるので、少し待ってまだ無ければ「完了」にする(その行だけ)
      const timer = setTimeout(() => {
        confirming.delete(j.id);
        if (jobs.some((x) => x.id === j.id)) return;
        const dt = setTimeout(() => { done.delete(j.id); render(); }, DONE_SHOW_MS);
        done.set(j.id, { job: j, timer: dt });
        window.__attn?.beep?.();
        render();
      }, DONE_CONFIRM_MS);
      confirming.set(j.id, { job: j, timer });
    }
    // 完了待ちの作業は、待っている間も行として残す(ほかの行だけが動く)。消えた行は待ち時間のあいだ、直前の姿のまま出す
    render();
  }
  more?.addEventListener('click', () => (panelOpen ? closePanel() : openPanel()));
  bar.addEventListener('click', (e) => { if (!bar.classList.contains('is-many') || e.target === more) return; panelOpen ? closePanel() : openPanel(); });
  panelX?.addEventListener('click', () => closePanel());
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panelOpen) { e.stopPropagation(); closePanel(); } }, true);
  window.addEventListener('resize', () => { if (!bar.hidden) setH(); });
  window.addEventListener('mimamori:snapshot', (e) => { try { onSnap(e.detail); } catch { /* 無視 */ } });
  scope.onDispose(() => {
    for (const c of [...confirming.values(), ...done.values()]) clearTimeout(c.timer);
    confirming.clear(); done.clear();
    document.documentElement.classList?.toggle('has-pc', false);
    document.documentElement.style?.removeProperty?.('--pc-h');
  });
}
