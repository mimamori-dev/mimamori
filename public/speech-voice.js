// ブラウザの声の選び方(ブラウザ・node 両用の純粋関数)。
// 読み上げる文を提供元のサーバーへ送らないよう、PC の中の声(localService が true)の日本語だけを選ぶ。
// localService が未定義の環境は、PC の中の声と確かめられないので選ばない。
export function pickLocalJaVoice(voices) {
  if (!Array.isArray(voices)) return null;
  return voices.find((v) => v && v.localService === true && typeof v.lang === 'string' && /^ja/i.test(v.lang)) ?? null;
}
