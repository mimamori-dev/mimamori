import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw, openSse } from './helpers.mjs';
import { buildReportData } from '../public/report-card.js';
import { redactOutput } from '../lib/redact.mjs';

// 伏せ忘れの総当たり。わざと秘密を混ぜた架空データでサーバーを動かし、
// API 応答・SSE(画面に出す文字)・書き出したファイル・シェア画像の元データ(描く前の文字列)を走査する。1件でも出たら不合格。
// 値はすべて架空(実在の名前・トークン・金額ではない)。トークン類は実行時に組み立てる
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const U = 'leakuser';
const tok = (p) => `${p}LEAKTOKEN0123456789abcdefABCDEF`;
const RANDOM = 'Z9y8X7w6V5u4T3s2R1q0LEAKRANDOMabcd';
const LEAKY_PATHS = [
  `C:\\Users\\${U}\\work\\a.txt`,
  `c:/users/${U}/work/b.txt`,
  `/mnt/c/Users/${U}/secret/c.txt`,
  `\\\\wsl$\\Ubuntu\\home\\${U}\\d.txt`,
  `\\\\wsl.localhost\\Ubuntu\\home\\${U}\\e.txt`,
  `/home/${U}/f.txt`,
  `/Users/${U}/g.txt`,
  // 書き方の違い: 空白入りの名前・ハイフン形・URLエンコード・全角の区切り・Cygwin・OneDrive の会社名
  `C:\\Users\\Leak Person\\h.txt`,
  `/Users/Leak Person/i.txt`,
  `C--Users-${U}-OneDrive-Desktop`,
  `C%3A%5CUsers%5C${U}%5Cj.txt`,
  `C:¥Users¥${U}¥k.txt`,
  `/cygdrive/c/Users/${U}/l.txt`,
  `C:\\Users\\${U}\\OneDrive - 株式会社リーク\\m.txt`,
];
const LEAKY_WORDS = [
  `${U}@example.com`, tok('sk-'), tok('ghp_'), tok('npm_'), RANDOM,
  '<task-notification>LEAKXML</task-notification>', '¥12,345', '$9,876.50', '1,234,567円',
  '口座番号 7654321', '収支 +98万', '回収率 987%', '090-7777-6666',
  'https://hooks.slack.com/services/T0LEAK/B0LEAK/XXXXLEAKXXXX', `${U}＠example.com`, '&lt;task-notification&gt;LEAKXML2&lt;/task-notification&gt;',
];
const all = [...LEAKY_PATHS, ...LEAKY_WORDS];
// 出てはいけない目印(伏せ字を通れば、どれも残らない)
const FORBIDDEN = [
  /leakuser/i, /LEAK/, /\/mnt\//, /wsl/i, /12,345/, /9,876/, /1,234,567/, /Z9y8X7w6/, /@example\.com/,
  /C:\\Users/i, /\/home\//, /\/Users\//,
  /Leak Person/, /Person/, /7654321/, /98万/, /987%/, /7777-6666/, /T0LEAK|XXXXLEAK/, /LEAKXML2/, /株式会社リーク/, /C--Users/, /%5CUsers/i, /¥Users/, /cygdrive/,
];
const scan = (label, v) => {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  const hits = FORBIDDEN.filter((re) => re.test(text)).map(String);
  // 失敗時に秘密そのものを出さないよう、目印の名前だけを示す
  assert.deepEqual(hits, [], `${label}: 伏せ忘れ ${hits.join(' ')}`);
};
const post = (s, p, body, headers = J) => raw(s.port, p, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const ev = (kind, o = {}) => ({ ts: Date.now(), kind, agentId: null, agentType: null, text: '', ...o });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('漏えい走査: 画面・API・書き出しファイル・シェア画像の元データに秘密が1件も出ない', { timeout: 60_000 }, async () => {
  const root = path.join(dir, 'tree');
  fs.mkdirSync(path.join(root, '成果物'), { recursive: true });
  fs.writeFileSync(path.join(root, '成果物', 'r.txt'), 'x');
  const snsFile = path.join(dir, 'data', 'sns-queue.json');
  const estFile = path.join(dir, 'data', 'estimates.jsonl');
  const cfg = path.join(dir, 'approval.json');
  fs.writeFileSync(cfg, JSON.stringify({ enabled: true }));
  const apLog = path.join(dir, 'data', 'approvals.jsonl');
  const tp = path.join(dir, 'main.jsonl');
  const say = (t) => JSON.stringify({ type: 'assistant', uuid: `u${Math.random()}`, isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text: t }] } }) + '\n';
  fs.writeFileSync(tp, say([
    `作業しました。${LEAKY_PATHS.join(' と ')} を直しました。費用は ¥12,345 と $9,876.50 と 1,234,567円 です。`,
    '```js', `const key = "${RANDOM}"; // ${LEAKY_WORDS[0]}`, '```',
    '```bash', 'git push --force origin LEAKCMD', '```',
    '実行したのは `git push --force origin LEAKCMD2` です。',
    `ファイルの中身: LEAKBODY ${tok('sk-')}`,
  ].join('\n')));
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, snsFile, estimatesFile: estFile, approvalConfigFile: cfg, approvalLogFile: apLog, approvalGraceMs: 60 });
  const sse = await openSse(s);
  const seen = []; // 画面に届いた全文字列
  try {
    seen.push(await sse.snapshot());
    const events = [
      ev('prompt', { text: all.join(' '), title: all.join(' '), body: all.join(' '), transcriptPath: tp }),
      ev('tool', { text: `コマンド実行: git push ${all[0]}`, toolName: 'Bash', toolArg: `git push --force ${LEAKY_PATHS[2]}` }),
      ev('tool', { text: `${LEAKY_PATHS[3]}を書いています`, toolName: 'Write', toolArg: LEAKY_PATHS[3] }),
      ev('delegate', { text: 'implementerに依頼します', title: all.join(' '), body: all.join(' '), targetType: 'implementer' }),
      ev('waiting', { text: '社長の確認待ち', message: all.join(' ') }),
      ev('ask', { text: '社長のご判断待ち', questions: [{ question: all.join(' '), header: LEAKY_PATHS[2], options: [{ label: LEAKY_WORDS[0], description: LEAKY_WORDS[6] }], multiSelect: false }] }),
    ];
    for (const e of events) await post(s, '/event', e);

    // 成果物・見積もり・判断カード・承認カード(題・メモ・選択肢に秘密を入れる)
    assert.equal((await post(s, '/deliverable', { title: LEAKY_PATHS[2], path: path.join(root, '成果物', 'r.txt'), sns: true, postText: `${LEAKY_PATHS[3]} ${LEAKY_WORDS[1]} ${LEAKY_WORDS[6]}`, note: all.join(' ') })).status, 201);
    assert.equal((await post(s, '/estimate', { title: LEAKY_PATHS[3], note: `${LEAKY_WORDS[0]} ${LEAKY_WORDS[1]} ${LEAKY_PATHS[2]} ${LEAKY_WORDS[7]}`, tokens: 1000 })).status, 201);
    assert.equal((await post(s, '/decision', { header: LEAKY_PATHS[2], question: all.join(' '), options: [{ label: LEAKY_WORDS[0], description: LEAKY_PATHS[3] }, { label: 'B', description: LEAKY_WORDS[6] }] })).status, 201);
    await post(s, '/approval', { command: `git push --force ${LEAKY_PATHS[2]} ${LEAKY_WORDS[1]}`, targets: [LEAKY_PATHS[4]] });
    await sleep(600); // transcript の発言を取り込む時間

    // 画面に届いた SSE を集める(取りこぼしを避けるため、接続し直した snapshot も見る)
    const sse2 = await openSse(s);
    try { seen.push(await sse2.snapshot()); } finally { sse2.close(); }
    scan('SSE snapshot(接続直後)', seen[0]);
    scan('SSE snapshot(取り込み後)', seen[1]);
    for (let i = 0; i < events.length; i++) {
      try { seen.push(await Promise.race([sse.office(() => true), sleep(300).then(() => null)])); } catch { /* 無ければ読み飛ばし */ }
    }
    scan('SSE office', seen.slice(2).filter(Boolean));
    assert.ok(seen[1].talk?.length >= 1, '部長の発言が取り込まれている');
    const talkText = seen[1].talk.map((t) => t.text).join('\n');
    assert.ok(!/git push|const key/.test(talkText), '発言にコマンド全文・コードの中身が出ない');

    // API 応答
    for (const p of ['/projects', '/commands', '/tree', '/health']) scan(`GET ${p}`, (await raw(s.port, p)).text);
    scan('POST /estimate 応答', (await post(s, '/estimate', { title: LEAKY_PATHS[0] })).text);
    scan('POST /deliverable 400 応答', (await post(s, '/deliverable', { title: LEAKY_PATHS[0] })).text);

    // 書き出したファイル(sns-queue.json は再び開くための path だけ対象外: 本人のPC内の data/ にだけ置く)
    const sns = JSON.parse(fs.readFileSync(snsFile, 'utf8'));
    for (const list of Object.values(sns.projects)) for (const d of list) { const { path: _p, postText, ...rest } = d; scan('sns-queue.json', rest); assert.ok(postText.includes(LEAKY_PATHS[3]) && postText.includes(LEAKY_WORDS[6]), '保存の postText は元の文のまま(仕様)'); assert.ok(!/LEAKTOKEN|sk-/.test(postText), '保存の postText の秘密の値は伏せ字'); }
    scan('estimates.jsonl', fs.readFileSync(estFile, 'utf8'));
    if (fs.existsSync(apLog)) scan('approvals.jsonl', fs.readFileSync(apLog, 'utf8'));

    // シェア画像・日報カードの元データ(描く前の文字列): 愛称・役名に秘密を入れた snapshot から作る
    const dirty = { members: [{ seat: 'a', nickname: all[0], role: all[2], status: 'working' }], board: [{ column: 'done', title: all.join(' ') }], company: all.join(' '), talk: [{ text: all.join(' ') }], activity: [{ text: all.join(' ') }] };
    scan('日報カードの元データ', buildReportData(dirty, { company: all[0] }));
  } finally { sse.close(); await s.close(); }
});

test('漏えい走査: 共通の出口(redactOutput)は個々の規則を通り抜けない', { timeout: 20_000 }, () => {
  for (const v of all) scan(`redactOutput: ${v.slice(0, 6)}…`, redactOutput(`前 ${v} 後`));
  scan('redactOutput(入れ子)', redactOutput({ a: [{ b: all.join(' ') }], c: { d: LEAKY_PATHS } }));
  assert.equal(redactOutput('```\nconst x = 1;\n```'), '(コード・ファイルの中身を省略)');
  assert.equal(redactOutput('```bash\nrm -rf x\n```'), '(コマンドを実行しました)');
  assert.match(redactOutput('実行: `git push --force origin main`'), /コマンド\(git\)/);
});
