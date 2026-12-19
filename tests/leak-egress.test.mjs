import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';

// 出口(サーバーからブラウザへ送るもの)の伏せ忘れ検査。「悪意ある閲覧者」が抜き出せた形を、架空の値で再現する。
// 標準の表示と「自分用の表示」(Cookie)の両方で、API の応答・SSE の通知・承認カード・フォルダ選択・書き出したファイルを走査し、1件でも出たら不合格
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-egress-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const osUser = (() => { try { return os.userInfo().username; } catch { return ''; } })();
const post = (s, p, body, headers = {}) => raw(s.port, p, { method: 'POST', headers: { ...J, ...headers }, body: JSON.stringify(body) });
const ev = (kind, o = {}) => ({ ts: Date.now(), kind, agentId: null, agentType: null, text: '', ...o });

const CODE = 'def secret(): return "TOPSECRET"';
// 関数名の頭がプロジェクト名の語(secret)の形。名前の置き換えが先だと識別子が崩れて残りが漏れる
const CODE2 = 'ファイルの中身 def secret_key_loader(): return "x"';
const GIT = 'https://github.com/taro/secret-proj.git';
// どちらの表示でも出てはいけない(鍵・コード・他人のユーザー名・金額の書式・実在のユーザー名)
const ALWAYS = [/TOPSECRET/, /taro/, /hanako/, /1,234,567/, /ghp_/, /u:p@/, /def secret/, /key_loader/, /secret_/, /def/];
if (osUser.length >= 3) ALWAYS.push(new RegExp(osUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
// 標準の表示では、さらに ~ の下の名前・リポジトリ名・金額の数字も出てはいけない
// SNS の投稿文(postText)は、自分用の表示と保存では元の文のまま出す仕様(秘密の値だけ伏せる)。自分用・保存の走査からは、その postText だけを外す(標準の表示では外さない)
const withoutPost = (v) => JSON.parse(JSON.stringify(v), function (k, x) { return k === 'postText' && this.sns === true ? '' : x; }); // sns:true の成果物の postText だけ
const POST_SECRETS = [/ghp_/, /u:p@/, /TOPSECRET/, /LEAKKEY/]; // 投稿文に入れた架空の秘密の値。自分用・保存の postText にも出てはいけない
const STANDARD = [...ALWAYS, /secret-proj/, /~\/(?!…)/, /\/work\b/]; // ~/ の後ろは … だけ(フォルダ名・ファイル名を出さない)
const scan = (label, v, list) => {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  const hits = list.filter((re) => re.test(text)).map(String);
  assert.deepEqual(hits, [], `${label}: 伏せ忘れ ${hits.join(' ')}`); // 失敗時に値そのものは出さない
};

test('出口の走査: 標準の表示・自分用の表示の両方で、API・SSE・承認カード・フォルダ選択・書き出しに秘密が出ない', { timeout: 60_000 }, async () => {
  const root = path.join(dir, 'tree');
  fs.mkdirSync(path.join(root, '成果物'), { recursive: true });
  fs.writeFileSync(path.join(root, '成果物', 'r.txt'), 'x');
  const snsFile = path.join(dir, 'data', 'sns-queue.json');
  const estFile = path.join(dir, 'data', 'estimates.jsonl');
  const apLog = path.join(dir, 'data', 'approvals.jsonl');
  const cfg = path.join(dir, 'approval.json');
  fs.writeFileSync(cfg, JSON.stringify({ enabled: true }));
  const tp = path.join(dir, 'main.jsonl');
  // 部長の発言: 行の途中のコード・ホームの下のパス・コマンド
  fs.writeFileSync(tp, JSON.stringify({ type: 'assistant', uuid: 'u1', isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text: `body: ${CODE} と C:\\Users\\taro\\secret-proj\\main.py と /mnt/c/Users/taro/work と ${CODE2} を直しました` }] } }) + '\n');
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, snsFile, estimatesFile: estFile, approvalConfigFile: cfg, approvalLogFile: apLog, approvalGraceMs: 60 });
  const sseStd = await openSse(s);
  const sseOwn = await openSse(s, { headers: OWN });
  try {
    await sseStd.snapshot(); await sseOwn.snapshot();
    const events = [
      ev('prompt', { text: CODE, title: CODE, body: CODE, transcriptPath: tp }), // 「社長から『…』の指示を受けました」
      ev('tool', { text: 'x', toolName: 'C:\\Users\\taro\\secret-proj\\main', toolArg: CODE }), // 名前でないツール名と、コードの引数
      ev('prompt', { text: CODE2, title: CODE2, body: CODE2 }),
      ev('waiting', { text: '確認待ち', message: `Claude needs your permission to use Bash ${CODE2}` }),
      ev('tool', { text: 'x', toolName: 'Write', toolArg: '~/secret-proj/main.py' }),
      ev('tool', { text: 'x', toolName: 'Bash', toolArg: `git push --force ${GIT}` }),
      ev('waiting', { text: '確認待ち', message: `Claude needs your permission to use Bash ${CODE} C:\\Users\\hanako\\work` }),
    ];
    for (const e of events) assert.ok([200, 202, 204].includes((await post(s, '/event', e)).status));
    assert.equal((await post(s, '/deliverable', { title: 'C:\\Users\\taro\\secret-proj\\main.py', path: path.join(root, '成果物', 'r.txt'), sns: true, postText: `ghp_FAKE ${GIT} https://u:p@example.com/x token=TOPSECRET?x api_key=LEAKKEY99`, note: '\\\\wsl$\\Ubuntu\\home\\hanako\\work' })).status, 201);
    assert.equal((await post(s, '/estimate', { title: '~/secret-proj/main.py', note: GIT, tokens: 10 })).status, 201);
    // 承認カード: 金額・確認の言葉・URL・コマンド全文
    await post(s, '/approval', { command: `rm -rf ~/secret && git push ${GIT} main # 1,234,567円 送金`, targets: ['~/secret-proj'] });
    await sleep(700);

    // SSE(接続し直した snapshot と、届いた通知)
    for (const [name, headers, list] of [['標準', {}, STANDARD], ['自分用', OWN, ALWAYS]]) {
      const sse = await openSse(s, { headers });
      try {
        const snap = await sse.snapshot();
        const { approvals: _a, ...rest } = snap;
        scan(`SSE snapshot(${name})`, name === '自分用' ? withoutPost(rest) : rest, list);
        const pt = snap.deliverables.find((d) => d.sns)?.postText ?? '';
        if (name === '自分用') { assert.ok(pt.includes(GIT), '自分用の postText は元の URL が出る(仕様)'); scan('自分用の postText の秘密の値', pt, POST_SECRETS); } else assert.ok(!pt.includes('github.com'), '標準の表示の postText に URL は出ない');
        assert.ok(!/git push/.test(JSON.stringify(rest)), `${name}: 発言・活動ログにコマンド全文が出ない`);
        assert.ok(Array.isArray(snap.approvals) && snap.approvals.length >= 1, '承認カードが載る');
        assert.ok(snap.talk?.length >= 1, '部長の発言が取り込まれている(走査の対象にある)');
        scan(`承認カード(${name})`, snap.approvals, list);
        if (name === '標準') {
          assert.equal(snap.approvals[0].amount, '(金額)');
          assert.equal(snap.approvals[0].confirmWord, '(金額)');
        }
      } finally { sse.close(); }
    }
    for (const [name, sse, list] of [['標準', sseStd, STANDARD], ['自分用', sseOwn, ALWAYS]]) {
      const seen = [];
      for (let i = 0; i < 6; i++) { try { seen.push(await Promise.race([sse.office(() => true), sleep(250).then(() => null)])); } catch { /* 無ければ読み飛ばし */ } }
      scan(`SSE 通知(${name})`, name === '自分用' ? withoutPost(seen.filter(Boolean)) : seen.filter(Boolean), list);
    }

    // API の応答(標準・自分用)
    const home = path.dirname(root); // テスト用の場所(ホームの下にあることが多い)
    for (const [name, headers, list] of [['標準', {}, STANDARD], ['自分用', OWN, ALWAYS]]) {
      for (const p of ['/projects', '/commands', '/tree', '/health', '/remote-info']) scan(`GET ${p}(${name})`, (await raw(s.port, p, { headers })).text, list);
      scan(`POST /estimate(${name})`, (await post(s, '/estimate', { title: GIT }, headers)).text, list);
      const b = await raw(s.port, `/browse?path=${encodeURIComponent(home)}`, { headers });
      assert.equal(b.status, 200);
      scan(`GET /browse(${name})`, b.text, ALWAYS); // ユーザー名入りの本物のパスを返さない
      scan(`GET /browse?from=root(${name})`, (await raw(s.port, '/browse?path=&from=root', { headers })).text, ALWAYS);
    }
    // 本物のホームの場所を指しても、応答は ~/… の形
    const own = JSON.parse((await raw(s.port, `/browse?path=${encodeURIComponent(os.homedir())}`, { headers: OWN })).text);
    assert.equal(own.path, '~');

    // 書き出したファイル(どちらの表示でも常に伏せ字。sns-queue.json の path だけは再び開くための本物の値)
    const sns = JSON.parse(fs.readFileSync(snsFile, 'utf8'));
    for (const list of Object.values(sns.projects)) for (const d of list) { const { path: _p, postText: _t, ...rest } = d; rest.postText = d.postText; scan('sns-queue.json', { ...rest, postText: '' }, STANDARD); assert.ok(rest.postText.includes(GIT), '保存の postText は元の URL を残す(仕様)'); scan('sns-queue.json(postText の秘密の値)', rest.postText, POST_SECRETS); }
    scan('estimates.jsonl', fs.readFileSync(estFile, 'utf8'), STANDARD);
    if (fs.existsSync(apLog)) scan('approvals.jsonl', fs.readFileSync(apLog, 'utf8'), ALWAYS);
  } finally { sseStd.close(); sseOwn.close(); await s.close(); }
});

test('出口: 自分用の表示は PC の画面だけ。遠隔・maskNames では標準のまま', async () => {
  const s = await startTestServer({ port: 0, allowedRoot: dir, maskNames: true });
  try {
    const text = (await raw(s.port, '/projects', { headers: OWN })).text;
    assert.ok(JSON.parse(text).every((p) => /^プロジェクト[A-Z]$/.test(p.name)), text);
  } finally { await s.close(); }
});

// 文字数で切った断片・担当の定義ファイル名・ファイル一覧・フォルダ選択も、標準の表示では出さない(検証の指摘の再現)
test('出口の走査(2): 切られたメール・鍵の断片、担当の定義ファイル名、ファイル一覧・フォルダ選択', { timeout: 60_000 }, async () => {
  const root = path.join(dir, 'tree2');
  fs.mkdirSync(path.join(root, 'taro-hanako-TOPSECRET'), { recursive: true });
  fs.writeFileSync(path.join(root, 'taro-hanako-TOPSECRET', 'plan-taro.txt'), 'x');
  fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
  fs.mkdirSync(path.join(root, '成果物'), { recursive: true }); fs.writeFileSync(path.join(root, '成果物', 'ok.txt'), 'x');
  fs.writeFileSync(path.join(root, '.claude', 'agents', 'taro-secret.md'), ['---', 'name: taro-secret', 'description: テスト担当。説明', '---', ''].join('\n'));
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, snsFile: path.join(dir, 'data2', 'sns.json'), estimatesFile: path.join(dir, 'data2', 'e.jsonl') });
  const sse = await openSse(s);
  const seen = [];
  try {
    await sse.snapshot();
    assert.equal((await post(s, '/project-root', { root })).status, 200); // 担当の定義(.claude/agents)を読んだ名簿にする
    const fill = 'あ'.repeat(48);
    assert.equal((await post(s, '/deliverable', { title: `${fill}taro@example.com`, path: path.join(root, '成果物', 'ok.txt') })).status, 201);
    await post(s, '/instruction', { text: `${'あ'.repeat(25)}taro@example.com` });
    await post(s, '/decision', { question: 'q', header: `${'あ'.repeat(30)}taro@example.com`, options: [{ label: `${'あ'.repeat(30)}taro@example.com`, description: 'd' }, { label: 'sk-ant-ap', description: 'd' }] });
    await sleep(500);
    const snap = await (async () => { const x = await openSse(s); try { return await x.snapshot(); } finally { x.close(); } })();
    scan('SSE snapshot(切られた断片)', snap, [/taro/, /example/, /sk-ant-ap/, /TOPSECRET/]);
    for (let i = 0; i < 6; i++) { try { seen.push(await Promise.race([sse.office(() => true), sleep(250).then(() => null)])); } catch { /* 無ければ読み飛ばし */ } }
    scan('SSE 通知(切られた断片)', seen.filter(Boolean), [/taro/, /example/, /sk-ant-ap/]);
    const t = await raw(s.port, '/tree?path=');
    scan('GET /tree(標準)', t.text, [/taro/, /TOPSECRET/, /plan/]);
    const sub = JSON.parse(t.text).entries.find((e) => e.kind === 'dir' && e.ref && e.name !== '参考資料');
    scan('GET /tree?ref(標準)', (await raw(s.port, `/tree?ref=${encodeURIComponent(sub.ref)}`)).text, [/taro/, /TOPSECRET/, /plan/]);
    const b = await raw(s.port, `/browse?path=${encodeURIComponent(path.dirname(root))}`);
    scan('GET /browse(標準)', b.text, [...ALWAYS, /TOPSECRET/, /tree2/, /office-egress/]);
    scan('GET /browse?from=root(標準)', (await raw(s.port, '/browse?path=&from=root')).text, [/taro/, /tree2/, /office-egress/]);
    // 担当の定義ファイル名は、どの出口にも本物では出ない(別名)。自分用の表示でも同じ
    for (const headers of [{}, OWN]) {
      const x = await openSse(s, { headers });
      try { const sn = await x.snapshot(); scan('担当の定義ファイル名', sn, [/taro-secret/]); assert.ok(/"seat":"(?:担当\d+|agent-)/.test(JSON.stringify(sn)), '別名(自分用は担当N、標準は agent-…)の席が載る(走査の対象にある)'); } finally { x.close(); }
    }
  } finally { sse.close(); await s.close(); }
});

// 検証の指摘(3回目): 担当の定義ファイル名が役名・持ち主・集計のキーに、成果物のファイル名が標準の表示にそのまま出ていた
test('出口の走査(3): 担当の定義ファイル名(役名・持ち主・集計キー)・成果物のファイル名・ドライブ一覧・SNS保存', { timeout: 60_000 }, async () => {
  // macOS の一時フォルダ(/var → /private/var)のようにシンボリックリンクの下にあると、/project-root が本物のパスに直して「別のフォルダ」と見なし、名簿を作り直して担当が名簿の名前になる(別名 担当N が出ない)。本物のパスで作り、OS によらず同じ経路を確かめる
  const root0 = path.join(dir, 'tree3');
  fs.mkdirSync(path.join(root0, '.claude', 'agents'), { recursive: true });
  const root = fs.realpathSync(root0);
  fs.mkdirSync(path.join(root, '成果物'), { recursive: true });
  fs.writeFileSync(path.join(root, '成果物', 'hanako-report.md'), 'x');
  fs.writeFileSync(path.join(root, '.claude', 'agents', 'taro-agent.md'), ['---', 'name: taro-agent', 'description: テスト担当。説明', '---', ''].join('\n'));
  const snsFile = path.join(dir, 'data3', 'sns.json');
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, snsFile, estimatesFile: path.join(dir, 'data3', 'e.jsonl') });
  try {
    assert.equal((await post(s, '/project-root', { root })).status, 200);
    await post(s, '/event', ev('delegate', { targetType: 'taro-agent', title: 'taro-agent に依頼', body: 'x' }));
    await post(s, '/event', ev('subagent_start', { agentId: 'a1', agentType: 'taro-agent', text: '作業を始めます' }));
    assert.equal((await post(s, '/deliverable', { title: 'レポート', path: path.join(root, '成果物', 'hanako-report.md'), sns: true })).status, 201);
    await sleep(500);
    const seenNotes = [];
    for (const headers of [{}, OWN]) {
      const x = await openSse(s, { headers });
      try {
        const sn = await x.snapshot();
        const text = JSON.stringify(sn);
        scan('担当の定義ファイル名(役名・持ち主・集計キーを含む)', text, [/taro-agent/]);
        assert.ok(/担当\d+/.test(text), '別名(担当N)が載る(走査の対象にある)');
        for (let i = 0; i < 6; i++) { try { seenNotes.push(await Promise.race([x.office(() => true), sleep(200).then(() => null)])); } catch { /* 無ければ読み飛ばし */ } }
        scan('通知(担当の定義ファイル名)', seenNotes.filter(Boolean), [/taro-agent/]);
        if (headers === OWN) continue;
        scan('成果物のファイル名(標準)', sn.deliverables, [/hanako/, /report\.md/]);
        assert.ok(sn.deliverables.every((d) => /^\(ファイル\)\.md$/.test(d.fileName)));
      } finally { x.close(); }
    }
    // 標準の表示のドライブ一覧は、ドライブ文字を出さない
    const dr = await raw(s.port, '/browse?path=');
    scan('GET /browse(ドライブ一覧・標準)', dr.text, [/"name":"[A-Za-z]:?\?"/, /"name":"[A-Za-z]"/]);
    // SNS の保存ファイルに、実際のファイル名を残さない(path は開くために本物)
    const saved = JSON.parse(fs.readFileSync(snsFile, 'utf8'));
    for (const list of Object.values(saved.projects)) for (const d of list) assert.equal(d.fileName, null);
  } finally { await s.close(); }
});
