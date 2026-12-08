// SNS 投稿文(postText)は、本人が自分で外に出す文なので、自分用の表示と保存では元の文のまま扱い、
// 「秘密の値」だけを伏せる(redact.mjs の redactSecretValues)。出口の一般の伏せ字(名前・パス・URL・メールなど)は、投稿文にはかけない。
// 出口は文字列を一括で伏せるので、投稿文は目印(私用領域の文字で囲んだ文字列)に置き換えて通し、文字列にしたあとで戻す。
import crypto from 'node:crypto';

export const newTextGuard = () => ({ nonce: crypto.randomBytes(4).toString('hex'), texts: [] });

// secrets: 文字列 -> 文字列(秘密の値だけ伏せる)。空の文はそのまま
export function tokenizePostText(text, secrets, guard) {
  if (typeof text !== 'string' || !text) return text;
  guard.texts.push(secrets(text));
  return `${guard.nonce}${guard.texts.length - 1}`;
}

// JSON にした文字列の中の目印を、(JSON の形に直した)投稿文へ戻す
export function restoreJsonTexts(json, guard) {
  return guard.texts.reduce((s, t, i) => s.split(`${guard.nonce}${i}`).join(JSON.stringify(t).slice(1, -1)), json);
}
