// 起動に失敗したとき、利用者が原因(どのファイルの何が悪いか)を分かるようにする短い文を作る。
// 画面・ログに出るので、ユーザー名入りのパスやコマンド全文は伏せ字の共通関数を通して落とし、ファイルは作業フォルダからの相対名にする。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactText } from './redact.mjs';

const LOC = /(file:\/\/\/[^\s:()]+|[A-Za-z]:[\/][^\s:()]+|\/[^\s:()]+\.(?:mjs|js|cjs|json)):(\d+)/;
const ERR = /^(?:Uncaught\s+)?((?:[A-Za-z]*Error|Error \[[A-Z_]+\])[^\n]*)/m;

function relName(raw, root) {
  let p = raw;
  try { if (raw.startsWith('file:///')) p = fileURLToPath(raw); } catch { /* そのまま使う */ }
  const rel = path.relative(root, p).split(path.sep).join('/');
  // 作業フォルダの外のファイルは、フォルダを出さずファイル名だけ
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : path.basename(p);
}

/** @param {string} errText 子プロセスの stderr @param {string} root 作業フォルダ @returns {string} 例: 「lib/floor.mjs の 4 行目: SyntaxError: …」(読み取れなければ空) */
export function explainStartupError(errText, root) {
  const text = String(errText ?? '');
  const m = ERR.exec(text);
  const loc = LOC.exec(text);
  const msg = m ? m[1].trim() : '';
  const where = loc ? `${relName(loc[1], root)} の ${loc[2]} 行目` : '';
  const out = [where, msg].filter(Boolean).join(': ');
  if (out) return redactText(out.slice(0, 300));
  // 形が読めないときは、最後の1行だけ(伏せ字を通す)
  const last = text.trim().split('\n').filter((l) => l.trim() && !/^\s*at |^Node\.js v/.test(l)).slice(-1)[0] ?? '';
  return redactText(last.trim().slice(0, 300));
}
