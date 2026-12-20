// 試験の段階ログ(どの段階で何ミリ秒かかったか)を、逐次ファイルに書き、run-all が落ちたあとに読んで CI の注釈へ載せる共通部分。
// 試験が60秒で時間切れになると子プロセスごと殺され、標準出力は読めない。ファイルなら、殺されるまでに書いた分が残る。
// このフォルダ(tests/helpers)は試験として拾われない。
import fs from 'node:fs';
import os from 'node:os';

export const STAGE_LOG_ENV = 'TAG_DOM_STAGE_LOG';
const TAIL_LINES = 30;
const OUT_TAIL_LINES = 40;
const LINE_MAX = 200;

export function appendStage(file, line) {
  if (!file) return;
  try { fs.appendFileSync(file, line + '\n'); } catch { /* 診断の書き込みで試験を落とさない */ }
}

export function readStageTail(file, n = TAIL_LINES) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-n).join('\n'); } catch { return ''; }
}

// 公開の CI 注釈に出るので、パス(ドライブ・/Users・/home・一時フォルダ)とユーザー名を伏せる
export function redactDiag(s) {
  let out = String(s);
  let user = ''; try { user = os.userInfo().username; } catch { /* 取れなければ飛ばす */ }
  if (user) out = out.split(user).join('<user>');
  return out.replace(/[A-Za-z]:[\\/][^\s'"`)]*/g, '<path>').replace(/\/(?:Users|home|tmp|var|private)\/[^\s'"`)]*/g, '<path>');
}

const clip = (text, n) => text.split('\n').slice(-n).map((l) => redactDiag(l).slice(0, LINE_MAX)).join('\n');

const reason = (out) => out.split('\n').filter((l) => /^\s*(✖|AssertionError|TypeError|Error|not ok|error:|failureType:|cause:|message:)|ERR_|expected|actual|timed out/.test(l)).slice(0, 8).join('\n').slice(0, 1200);

// GitHub の注釈の1行。理由 → 段階ログの末尾(最大30行) → 出力の末尾(最大40行)。出力サイズは約64KBまでなので、全体を約40KBに収める
export function buildAnnotation(level, name, out, stageLog = '') {
  const esc = (v) => v.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  let msg = redactDiag(reason(out)) || '(理由の行なし。出力の末尾) ' + redactDiag(out.slice(-400));
  if (stageLog) msg += '\nstage:\n' + clip(stageLog, TAIL_LINES);
  const tail = clip(out.trimEnd(), OUT_TAIL_LINES);
  if (tail) msg += '\nout-tail:\n' + tail;
  return `::${level} title=${esc(name).replace(/[:,]/g, '_')}::${esc(msg.slice(0, 40_000))}`;
}
