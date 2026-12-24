// 回答掲示板へ「相談の要約(100字まで)」と「回答の要点(300字まで)」を送る。送れなくても終了コード0。階を決められずサーバーに断られたときだけ、理由を標準エラーに出して終了コード1。
// 使い方(日本語は標準入力で渡す。引数は Windows の PowerShell で文字コードが食い違い化けることがある):
//   '{"question":"..","answer":".."}' | node tools/post-answer.mjs --stdin   (引数なしで標準入力があるときも同じ)
// 英数字だけなら従来どおり: node tools/post-answer.mjs "question" "answer"
import { toolFloor } from '../lib/tool-floor.mjs';
const port = Number(process.env.OFFICE_PORT ?? 4317);
const clip = (v, n) => (typeof v === 'string' ? [...v.trim()].slice(0, n).join('') : '');
// 既定は従来どおり。負荷の高いテスト機でだけ環境変数で延ばす
const sendMs = Number(process.env.OFFICE_SEND_TIMEOUT_MS) || 2000;
setTimeout(() => process.exit(0), sendMs + 1000).unref();

try {
  let question = process.argv[2];
  let answer = process.argv[3];
  if (process.argv.includes('--stdin') || (!question && !process.stdin.isTTY)) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    // PowerShell 5.1 の UTF-8 出力は先頭に BOM が付き、そのままだと JSON.parse が落ちて黙って何も出ない(ANS-1)ので外す
    ({ question, answer } = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')) ?? {});
  }
  question = clip(question, 100);
  answer = clip(answer, 300);
  if (question && answer) {
    // 階は 環境変数(OFFICE_FLOOR・OFFICE_PROJECT) > --cwd > 起動場所 > 今の作業フォルダ。サーバーが決められなければ理由つきで断る(終了コード1)
    const tf = toolFloor({ argv: process.argv.slice(2) });
    if (tf.error) { process.stderr.write(`階を決められなかったため、回答を出せませんでした: ${tf.error}\n`); process.exit(1); }
    const where = tf.floor ? { project: tf.floor } : { cwd: tf.place };
    const r = await fetch(`http://127.0.0.1:${port}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ts: Date.now(), kind: 'answer', agentId: null, agentType: null, text: '', title: '', question, answer, ...where }),
      signal: AbortSignal.timeout(sendMs),
    });
    if (r.status === 409) {
      let why = '';
      try { why = (await r.json()).reason ?? ''; } catch { /* 理由なし */ }
      process.stderr.write(`回答を出せませんでした(階を決められません)${why ? `: ${why}` : ''}\n`);
      process.exit(1);
    }
    if (r.status >= 400) { process.stderr.write(`回答を出せませんでした(${r.status})\n`); process.exit(1); }
  }
} catch { /* 黙って終わる */ }
process.exit(0);
