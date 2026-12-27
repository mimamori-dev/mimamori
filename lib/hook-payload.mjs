// hook が /event へ送る本体を作る共通の関数。office-hook.mjs とテストの試験場(lab)の両方がこれを使う(設計書 floor-design.md 2・6章)。
// 送る値: sid(会話の鍵。session_id の短いハッシュで生の値は送らない)・launchDir(起動場所 = CLAUDE_PROJECT_DIR。絶対パスのときだけ)・dk(入力の全文のハッシュ。二重到着の見分け用で中身は送らない)
import crypto from 'node:crypto';
import path from 'node:path';
import { toOfficeEvent } from './describe.mjs';
import { sanitizeEvent } from './guard.mjs';

const hex = (s, n) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n);
export const sidOf = (sessionId) => (typeof sessionId === 'string' && sessionId ? hex(`sid:${sessionId}`, 16) : null);
// 全体の hook とプロジェクトの hook が同じ入力を2回受けても同じ値になる(入力の全文。tool_use_id を含むので、同じ道具の正当な2回目は別の値)
export const dkOf = (raw) => hex(`dk:${raw}`, 16);

// raw: hook が受け取った入力の文字列(無ければ input を JSON にして使う)。env: CLAUDE_PROJECT_DIR を読む環境変数。戻り値: 送る本体か null
export function buildHookEvent(input, { now = Date.now(), project = null, raw = null, env = process.env } = {}) {
  const built = toOfficeEvent(input, now);
  if (!built) return null;
  const launch = typeof env?.CLAUDE_PROJECT_DIR === 'string' && path.isAbsolute(env.CLAUDE_PROJECT_DIR) ? env.CLAUDE_PROJECT_DIR : null;
  const sid = sidOf(input.session_id);
  return sanitizeEvent({
    ...built,
    ...(project ? { project } : {}),
    ...(typeof input.cwd === 'string' ? { cwd: input.cwd } : {}),
    ...(launch ? { launchDir: launch } : {}),
    ...(sid ? { sid } : {}),
    dk: dkOf(raw ?? JSON.stringify(input)),
  });
}

// PostToolUse は Bash と Write/Edit だけを受ける(ほかの道具は何もしない)。登録側の matcher と二重にして、手で足された設定でも広がらないようにする。
// 中身の表示は別の段階。ここでは「受けてよい入力か」の判定だけ
export const POST_TOOLS = new Set(['Bash', 'Write', 'Edit']);
export const isRecordablePostTool = (input) => !!input && typeof input === 'object' && input.hook_event_name === 'PostToolUse' && POST_TOOLS.has(input.tool_name);
