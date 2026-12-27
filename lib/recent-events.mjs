// 立ち上げ直しで「作業中」が消えないよう、階ごとに最近の合図(hook のイベント)を data に残し、起動時に読み戻す。
// 状態そのものでなく合図を残す理由: 席の割り当て・担当の対応などの規則を二重に持たず、applyEvent をそのまま再生すれば同じ状態になるため。
// 読み戻すのは windowMs(既定10分)以内のものだけ。ファイルが無い・壊れている・形が違うときは空として扱い、起動は止めない。
import fs from 'node:fs';
import path from 'node:path';

export const RESTORE_WINDOW_MS = 10 * 60 * 1000;
const KINDS = new Set(['prompt', 'delegate', 'todo', 'subagent_start', 'subagent_done', 'tool', 'ask', 'waiting', 'stop', 'session_start']);
const MAX_EVENTS = 300;
const WRITE_DELAY_MS = 2000;

const fileOf = (dir, id) => path.join(dir, `${String(id).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);

/** 保存済みの合図を、新しい順に並べず古い順のまま返す。壊れた行は捨てる */
export function loadRecent(file, nowMs, windowMs = RESTORE_WINDOW_MS) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || !Array.isArray(j.events)) return [];
    return j.events
      .filter((e) => e && typeof e === 'object' && !Array.isArray(e) && KINDS.has(e.kind) && Number.isFinite(e.ts) && nowMs - e.ts <= windowMs && e.ts <= nowMs + 60_000)
      .map((e) => { const { startSource, ...rest } = e; return rest; }) // 部長の自動交代は、再生では起こさない
      .slice(-MAX_EVENTS);
  } catch { return []; }
}

export function createRecentWriter({ dir, id, now = Date.now, timers = { setTimeout, clearTimeout }, windowMs = RESTORE_WINDOW_MS }) {
  if (!dir) return { push() {}, flush() {}, file: null };
  const file = fileOf(dir, id);
  let list = loadRecent(file, now(), windowMs);
  let timer = null;
  const write = () => {
    timer = null;
    const cut = now() - windowMs;
    list = list.filter((e) => e.ts >= cut).slice(-MAX_EVENTS);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, events: list }), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* 保存できなくても表示は止めない */ }
  };
  return {
    file,
    push(ev) {
      if (!ev || !KINDS.has(ev.kind) || !Number.isFinite(ev.ts)) return;
      const { transcriptPath, agentTranscriptPath, answer, jobKey, ...safe } = ev; // answer(最後の返答)・jobKey は復元に要らないのでディスクに残さない
       // 会話の記録のパスはユーザー名入り。席の復元(applyEvent)は使わないので残さない
      list.push(JSON.parse(JSON.stringify(safe)));
      if (timer === null) { timer = timers.setTimeout(write, WRITE_DELAY_MS); timer?.unref?.(); } // 書き込みは間引く(2秒に1回まで)
    },
    flush() { if (timer !== null) { timers.clearTimeout(timer); write(); } },
  };
}

export const recentDirOf = (etaFile) => (etaFile ? path.join(path.dirname(etaFile), 'recent-events') : null);
