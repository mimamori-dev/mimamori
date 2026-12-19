import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { restrictToOwner } from './platform.mjs';
import { stripPasteMarks, stripAgentTags } from './redact.mjs';

// 待ち受けが止まっている間にたまる量。10件では、部長が離席している間の連続指示で足りなくなるため増やした
export const QUEUE_MAX = 50;
export const TEXT_MAX = 2000;
export const BODY_MAX = 8 * 1024;
// 保存先を自分だけに絞れなかったとき、ファイルに残す本文の長さ(平文を長く残さない)
export const UNSAFE_SAVE_TEXT_MAX = 200;
const LISTEN_WINDOW_MS = 40_000;
const RECENT_MAX = 200; // 渡し終えた id の記憶(二重に渡さない・二重に受け付けない)
const ID_MAX = 100;

// 画面からの指示キュー。file を渡すとファイルに保存し、サーバーが落ちても残す。本文はログ・例外に出さない
// 渡した指示は、待ち受けが受け取った確認(confirm / ack)が来るまでファイルから消さない
export function createInbox({ now = Date.now, waitMaxSec = 30, timers = { setTimeout, clearTimeout }, file = null, restrictDir = restrictToOwner } = {}) {
  const queue = []; // { id, text, ts, ref, view, source }。まだ渡していない
  const inflight = new Map(); // id -> item。渡したが確認がまだ
  const recent = new Set(); // 確認済みの id(新しい順に追加)
  const waiters = []; // { res, timer, deliver }
  let lastListenAt = null;
  let dropped = 0;

  // 保存の失敗は握りつぶす(メモリのキューは動き続ける)。指示の本文が入るので自分だけが読める権限で書く
  let dirSafe = null; // 保存先のフォルダを自分だけに絞れたか(最初の保存で1回だけ試す)
  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (dirSafe === null) dirSafe = restrictDir(path.dirname(file)) === true;
      const items = [...inflight.values(), ...queue].map(({ id, text, ts, view, source }) => ({ id, text: dirSafe ? text : [...text].slice(0, UNSAFE_SAVE_TEXT_MAX).join(''), ts, view, source }));
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, items }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* ignore */ }
  }

  const known = (id) => inflight.has(id) || recent.has(id) || queue.some((q) => q.id === id);
  const remember = (id) => { recent.add(id); if (recent.size > RECENT_MAX) recent.delete(recent.values().next().value); };

  // 起動時に読む。壊れたファイル・不正な項目は捨てて空から始める(起動を止めない)。渡し途中だったものも未配達として戻す
  function load() {
    if (!file) return;
    let items = [];
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && Array.isArray(j.items)) items = j.items;
    } catch { return; }
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      const text = validText(it.text);
      if (text === null || typeof it.id !== 'string' || !it.id || it.id.length > ID_MAX || known(it.id)) continue;
      queue.push({ id: it.id, text, ts: Number.isFinite(it.ts) ? it.ts : now(), ref: null, view: typeof it.view === 'string' ? it.view : null, source: it.source === 'remote' ? 'remote' : null });
    }
    if (queue.length > QUEUE_MAX) { dropped += queue.length - QUEUE_MAX; queue.splice(0, queue.length - QUEUE_MAX); }
  }
  load();

  function pump() {
    while (queue.length && waiters.length) {
      const w = waiters.shift();
      timers.clearTimeout(w.timer);
      if (w.res.destroyed || w.res.writableEnded) continue; // 切れた待ち受けには渡さない
      const item = queue.shift();
      inflight.set(item.id, item);
      persist(); // 渡し中の印は残す(確認が来るまで消えない)
      w.deliver(item);
    }
  }

  return {
    pending: () => queue.length,
    listening: () => lastListenAt !== null && now() - lastListenAt <= LISTEN_WINDOW_MS,
    isFull: () => queue.length >= QUEUE_MAX,
    dropped: () => dropped,
    // ref: state 側の一覧項目の id(待ち受けには渡さない)
    // source: 出所('remote' = 遠隔・スマホ)。PC は null
    // view: 画面・ログ・遠隔に出す伏せた版の文(「その他」の入力文を出さないため)。無ければ text をそのまま使う
    // id: 既に知っている id なら、二重に入れずその id を返す
    // あふれたら断らず、いちばん古い未配達を捨てる(最新の指示ほど今の意図に近く、断ると送った人が気づけないため)
    enqueue(text, ref = null, view = null, source = null, id = null) {
      if (typeof id === 'string' && id && known(id)) return id;
      const item = { id: typeof id === 'string' && id && id.length <= ID_MAX ? id : crypto.randomUUID(), text, ts: now(), ref, view, source };
      if (queue.length >= QUEUE_MAX) { queue.shift(); dropped++; }
      queue.push(item);
      persist();
      pump();
      return item.id;
    },
    // 渡した確認。待ち受けが受け取れたとき(応答を最後まで書き終えた・次の待ち受けで ack を付けた)に呼ぶ。何度呼んでも同じ
    confirm(id) {
      if (inflight.delete(id)) { remember(id); persist(); return true; }
      return false;
    },
    // 渡し終えたが、待ち受けからの確認(ack)はまだ。次の待ち受けが ack を付けずに来たら戻す対象にする
    awaitAck(id) {
      const item = inflight.get(id);
      if (item) item.awaitingAck = true;
    },
    // ack を付ける待ち受けが来たとき、渡し終えたのに確認が来ていない指示を先頭に戻す(受け取った直後に落ちた待ち受けの分)。acked は今回の確認 id
    releaseUnacked(acked = []) {
      const back = [...inflight.values()].filter((it) => it.awaitingAck && !acked.includes(it.id));
      for (const it of back) inflight.delete(it.id);
      if (!back.length) return 0;
      for (const it of back.reverse()) { delete it.awaitingAck; queue.unshift(it); }
      persist();
      return back.length;
    },
    // 渡せなかった(接続が途中で切れた)指示を、先頭に戻す
    release(id) {
      const item = inflight.get(id);
      if (!item) return false;
      inflight.delete(id);
      queue.unshift(item);
      persist();
      pump();
      return true;
    },
    // deliver(item): 指示を1件渡す側。timeout(): 時間切れ。どちらも1回だけ呼ばれる
    listen(res, waitSec, { deliver, timeout }) {
      lastListenAt = now();
      const sec = Math.min(Number.isFinite(waitSec) ? Math.max(waitSec, 0) : 25, waitMaxSec);
      const w = { res, deliver, timer: null };
      const drop = () => {
        const i = waiters.indexOf(w);
        if (i >= 0) waiters.splice(i, 1);
        timers.clearTimeout(w.timer);
      };
      w.timer = timers.setTimeout(() => { drop(); timeout(); }, sec * 1000);
      res.once('close', drop);
      waiters.push(w);
      pump();
    },
    // サーバー停止: 待機中の接続とタイマーを全部解放する。キューはファイルに残す(メモリだけ空にする)
    closeAll() {
      for (const w of waiters.splice(0)) { timers.clearTimeout(w.timer); w.res.destroy(); }
      if (!file) { queue.length = 0; inflight.clear(); }
    },
  };
}

// text を検査して返す。不正なら null。文字数は文字単位(サロゲートペアを1文字と数える)
export function validText(v) {
  if (typeof v !== 'string') return null;
  const t = stripAgentTags(stripPasteMarks(v)).trim(); // 貼り付けの印のタグだけ外す(中身は残す)
  const n = [...t].length;
  return n >= 1 && n <= TEXT_MAX ? t : null;
}
