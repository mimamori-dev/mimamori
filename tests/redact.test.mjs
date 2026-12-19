import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactDeep, createRedactor, commandKind, commandLabel, redactPaths, MASK, redactOutput } from '../lib/redact.mjs';

// ダミー値だけを使う(実在のユーザー名・トークンは入れない)
const idem = (s, opts) => {
  const once = redactText(s, opts);
  assert.equal(redactText(once, opts), once, `冪等でない: ${once}`);
  return once;
};

test('パス: Windows のユーザー名入りは ~/ にする', () => {
  assert.equal(idem('C:\\Users\\example\\work\\a.txt を読む'), '~/work/a.txt を読む');
  assert.equal(idem('c:/Users/example/work/a.txt'), '~/work/a.txt');
  assert.equal(idem('C:\\Users\\example'), '~');
  assert.equal(idem('D:\\Users\\example\\x'), '~/x');
});

test('パス: JSON でエスケープされた二重バックスラッシュも伏せる', () => {
  assert.equal(idem('{"p":"C:\\\\Users\\\\example\\\\work\\\\a.txt"}'), '{"p":"~/work/a.txt"}');
});

test('パス: Mac・Linux', () => {
  assert.equal(idem('/Users/example/Documents/x.md'), '~/Documents/x.md');
  assert.equal(idem('見て /home/example/proj/a.js だ'), '見て ~/proj/a.js だ');
  assert.equal(idem('/home/example'), '~');
});

test('パス: file:// URL', () => {
  assert.equal(idem('file:///C:/Users/example/work/a.html'), '~/work/a.html');
  assert.equal(idem('file:///Users/example/a.html'), '~/a.html');
  assert.equal(idem('file:///home/example/a.html'), '~/a.html');
  assert.equal(idem('file://localhost/Users/example/a.html'), '~/a.html');
});

test('パス: 末尾の句読点は残し、ユーザー名と無関係なパスは触らない', () => {
  assert.equal(idem('「C:\\Users\\example\\a.txt」を開いた。'), '「~/a.txt」を開いた。');
  assert.equal(idem('C:\\Users\\example\\a.txt。'), '~/a.txt。');
  assert.equal(idem('/usr/local/bin/node と C:\\Program Files\\x'), '/usr/local/bin/node と C:\\Program Files\\x');
  assert.equal(idem('相対 src/Users/a.js'), '相対 src/Users/a.js');
});

test('パス: 日本語のフォルダを含んでも ~ 以降は残る', () => {
  assert.equal(idem('C:\\Users\\example\\OneDrive\\Desktop\\資料\\a.txt'), '~/OneDrive/Desktop/資料/a.txt');
});

test('コマンド: 全文は種別だけにする', () => {
  assert.equal(commandKind('git commit -m "x"'), 'git');
  assert.equal(commandKind('C:\\tools\\Node.exe script.js'), 'node');
  assert.equal(commandKind('FOO=1 npm test'), 'npm');
  assert.equal(commandKind('sudo apt install x'), 'apt');
  assert.equal(commandKind(''), 'その他');
  assert.equal(commandKind('日本語コマンド'), 'その他');
  assert.equal(commandLabel('git status'), 'コマンド(git)');
  assert.equal(idem('コマンド実行: git push origin main --force'), 'コマンド実行(git)');
  assert.equal(idem('「コマンド実行: curl https://example.com/x」をしています'), '「コマンド実行(curl)」をしています');
});

test('コマンド: Bash/PowerShell の toolArg は種別だけ(冪等)', () => {
  const ev = { kind: 'tool', toolName: 'Bash', toolArg: 'rm -rf /tmp/x', text: 'コマンド実行: rm -rf /tmp/x' };
  const a = redactDeep(ev);
  assert.equal(a.toolArg, 'コマンド(rm)');
  assert.equal(a.text, 'コマンド実行(rm)');
  assert.deepEqual(redactDeep(a), a);
  assert.equal(redactDeep({ toolName: 'Read', toolArg: 'a.txt' }).toolArg, 'a.txt');
  assert.equal(redactDeep({ toolName: 'PowerShell', toolArg: 'Get-ChildItem C:\\x' }).toolArg, 'コマンド(get-childitem)');
});

test('タグ: task-notification などは中身ごと要約にする', () => {
  assert.equal(idem('<task-notification><task-id>abc</task-id><status>completed</status><summary>秘密の中身</summary></task-notification>'), '(タスク通知: completed)');
  assert.equal(idem('前<task-notification>x</task-notification>後'), '前(タスク通知)後');
  assert.equal(idem('<system-reminder>\n長い内部文\n</system-reminder>本文'), '(システム通知)本文');
  assert.equal(idem('<command-name>/foo</command-name><command-args>a b</command-args>'), '(内部タグ)(内部タグ)');
  assert.equal(idem('<local-command-stdout>出力</local-command-stdout>'), '(内部タグ)');
});

test('タグ: 途中で切れたものも、閉じ括弧までを要約にする', () => {
  assert.equal(idem('社長から『<task-notification><task-id>ab』の指示を受けました'), '社長から『(タスク通知)』の指示を受けました');
  assert.equal(idem('<system-reminder>切れた'), '(システム通知)');
  assert.equal(idem('余分な </system-reminder> が残った'), '余分な  が残った');
});

test('タグ: 対になった未知の内部タグも伏せ、ふつうの HTML 風の文字は触らない', () => {
  assert.equal(idem('<my-internal_tag>x</my-internal_tag>'), '(内部タグ)');
  assert.equal(idem('a < b と <b>太字</b> と Array<string>'), 'a < b と <b>太字</b> と Array<string>');
});

test('認証情報: KEY=値・Bearer・接頭辞つきトークン・秘密鍵', () => {
  assert.equal(idem('API_KEY=abcdef123456 を設定'), `API_KEY=${MASK} を設定`);
  assert.equal(idem('export GITHUB_TOKEN="dummy_value_here"'), `export GITHUB_TOKEN=${MASK}`);
  assert.equal(idem('{"api_key": "dummyvalue123"}'), `{"api_key": "${MASK}"}`);
  assert.equal(idem('Authorization: Bearer abcdefgh12345678'), `Authorization: Bearer ${MASK}`);
  assert.equal(idem('token ghp_abcdefghijklmnopqrstuvwxyz0123'), `token ${MASK}`);
  assert.equal(idem('sk-ant-abcdefghijklmnop1234'), MASK);
  assert.equal(idem('AKIAABCDEFGHIJKLMNOP'), MASK);
  assert.equal(idem('eyJhbGciOiJI.eyJzdWIiOiIx.abcDEF123456'), MASK);
  assert.equal(idem('-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'), MASK);
  assert.equal(idem('cat .env.local'), 'cat (伏せ字ファイル)');
});

test('認証情報: 合言葉と URL の ?k=', () => {
  assert.equal(idem('http://127.0.0.1:4317/?k=AbCdEf123456'), `http://127.0.0.1:4317/?k=${MASK}`);
  assert.equal(idem('合言葉は dummyword123 です'), `合言葉は ${MASK} です`);
  assert.equal(idem('合言葉: dummyword123'), `合言葉: ${MASK}`);
});

test('認証情報: 短い値や数字だけの説明文は誤って伏せない', () => {
  assert.equal(idem('tokens: 12'), 'tokens: 12');
  assert.equal(idem('keyboard: ok'), 'keyboard: ok');
  assert.equal(idem('普通の文章です。'), '普通の文章です。');
});

test('メール', () => {
  assert.equal(idem('連絡は user.name+tag@example.co.jp まで'), '連絡は (メール) まで');
  assert.equal(idem('npm i @types/node'), 'npm i @types/node');
});

test('Tailscale: 100.64.0.0/10 と *.ts.net', () => {
  assert.equal(idem('http://100.101.102.103:4317/'), 'http://(Tailscaleアドレス):4317/');
  assert.equal(idem('100.64.0.1 と 100.127.255.254'), '(Tailscaleアドレス) と (Tailscaleアドレス)');
  assert.equal(idem('pc-name.tail1234.ts.net'), '(Tailscaleアドレス)');
  assert.equal(idem('100.63.0.1 と 100.128.0.1 と 1100.64.0.1'), '100.63.0.1 と 100.128.0.1 と 1100.64.0.1');
  assert.equal(idem('127.0.0.1 と 192.168.0.5'), '127.0.0.1 と (社内アドレス)');
});

test('名前: プロジェクト名・フォルダ名は プロジェクトA,B に、同じ並びなら同じ名前', () => {
  const opts = { projects: [{ values: ['Alpha Corp', 'alpha-dir'] }, ['betaサービス', 'beta-dir']] };
  assert.equal(idem('Alpha Corp の alpha-dir と betaサービス', opts), 'プロジェクトA の プロジェクトA と プロジェクトB');
  assert.equal(idem('ALPHA-DIR', opts), 'プロジェクトA');
  assert.equal(idem('beta-dir/src', opts), 'プロジェクトB/src');
  assert.equal(redactText('Alpha Corp', opts), redactText('Alpha Corp', opts));
});

test('名前: 英数字の名前は単語の途中を伏せない・長い名前を先に置換する', () => {
  const opts = { projects: ['app', 'app-server'] };
  assert.equal(idem('apple と app と app-server', opts), 'apple と プロジェクトA と プロジェクトB');
});

test('名前: パスの中のユーザー名は ~ になり、(ユーザー) は単独の名前に使う。短い名前は対象外', () => {
  const opts = { userNames: ['exampleuser', 'ab'] };
  assert.equal(idem('C:\\Users\\exampleuser\\a.txt と exampleuser と ab', opts), '~/a.txt と (ユーザー) と ab');
});

test('名前: 名前が空・1文字・正規表現の記号でも壊れない', () => {
  const opts = { projects: ['', 'x', 'a.b(c)', null, 5] };
  assert.equal(idem('a.b(c) と axb(c)', opts), 'プロジェクトC と axb(c)');
});

test('redactDeep: 入れ子・配列を伏せ、識別子・種類の項目は変えず、元を変えない', () => {
  const src = {
    id: 'C:\\Users\\example\\id',
    kind: 'tool',
    project: 'demo',
    log: [{ text: 'C:\\Users\\example\\a.txt' }, { text: 'x@example.com' }],
    n: 3,
    flag: true,
    nothing: null,
    nest: { deeper: { text: '100.64.1.2' } },
  };
  const copy = JSON.parse(JSON.stringify(src));
  const out = redactDeep(src);
  assert.deepEqual(src, copy);
  assert.equal(out.id, src.id);
  assert.equal(out.kind, 'tool');
  assert.equal(out.log[0].text, '~/a.txt');
  assert.equal(out.log[1].text, '(メール)');
  assert.equal(out.nest.deeper.text, '(Tailscaleアドレス)');
  assert.equal(out.n, 3);
  assert.equal(out.nothing, null);
  assert.deepEqual(redactDeep(out), out);
});

test('redactDeep: 深すぎる入れ子・非オブジェクトでも落ちない', () => {
  let deep = { text: 'a@example.com' };
  for (let i = 0; i < 20; i++) deep = { x: deep };
  assert.doesNotThrow(() => redactDeep(deep));
  assert.equal(redactDeep(5), 5);
  assert.equal(redactDeep(undefined), undefined);
  assert.equal(redactText(undefined), undefined);
  assert.equal(redactText(''), '');
  assert.equal(redactText(42), 42);
});

test('createRedactor: 一度作った規則を使い回しても結果は同じ', () => {
  const r = createRedactor({ projects: [['Alpha Corp']], userNames: ['exampleuser'] });
  assert.equal(r.text('Alpha Corp / exampleuser'), 'プロジェクトA / (ユーザー)');
  assert.equal(r.text('Alpha Corp / exampleuser'), 'プロジェクトA / (ユーザー)');
  assert.deepEqual(r.deep({ a: ['Alpha Corp'] }), { a: ['プロジェクトA'] });
});

test('組み合わせ: 1つの文に混ざっていても全部伏せ、冪等', () => {
  const s = 'C:\\Users\\example\\p\\a.txt を読み、API_KEY=abcdef123456 を x@example.com と 100.100.1.1 に。<task-notification>中身</task-notification> コマンド実行: git push';
  const out = idem(s);
  assert.equal(out, `~/p/a.txt を読み、API_KEY=${MASK} を (メール) と (Tailscaleアドレス) に。(タスク通知) コマンド実行(git)`);
  assert.ok(!/example|abcdef|100\.100|中身/.test(out.replace('(メール)', '')));
});

test('redactPaths 単体: パスだけを触る', () => {
  assert.equal(redactPaths('x@example.com C:\\Users\\example\\a'), 'x@example.com ~/a');
});

test('活動ログの「Bash: 全文」「PowerShell: 全文」も種別だけにする(冪等)', () => {
  assert.equal(idem('Bash: git push origin main'), 'Bash(git)');
  assert.equal(idem('PowerShell: Get-Content C:\Users\example\a.txt'), 'PowerShell(get-content)');
});

test('文字数で切られた断片: メール(taro@example / taro@e…)と sk-ant- の短い断片も伏せ、2回かけても変わらない', () => {
  for (const t of ['あ'.repeat(10) + 'taro@example', 'x taro@e…', '指示: taro@ex: その他', '選択: sk-ant-ap…']) {
    const r = redactOutput(t);
    assert.ok(!/taro|sk-ant-ap/.test(r), r);
    assert.equal(redactOutput(r), r);
  }
  assert.equal(redactOutput('@types/node と 3 @ 4'), '@types/node と 3 @ 4'); // @ の前に文字が無いものは触らない
});

test('担当の定義ファイル名は aliasIds のものだけ別名(agent-…)にし、同じ名前は同じ別名。席の照合に使う値は他は変えない', () => {
  const o = { aliasIds: new Set(['taro-secret']) };
  const a = redactOutput({ seat: 'taro-secret', type: 'taro-secret', delegation: { type: 'taro-secret', seat: 'taro-secret' }, members: [{ seat: 'implementer' }] }, o);
  assert.match(a.seat, /^agent-[0-9a-z]{6}$/);
  assert.equal(a.type, a.seat);
  assert.equal(a.delegation.seat, a.seat);
  assert.equal(a.members[0].seat, 'implementer');
  assert.deepEqual(redactOutput(a, o), a);
});

test('金額の置き換えで名前の途中が崩れない: プロジェクト名の一部が残らない', async () => {
  const { redactText } = await import('../lib/redact.mjs');
  const out = redactText('作業: 月次 1,234 hanako の件', { projects: [['月次 1,234 hanako']] });
  assert.ok(!/hanako/.test(out) && /プロジェクトA/.test(out), out);
});

test('担当の定義ファイル名は、文中・キーでも同じ別名になる', async () => {
  const { redactDeep } = await import('../lib/redact.mjs');
  const out = redactDeep({ role: 'taro-agent', 'taro-agent': 1, owner: 'taro-agent' }, { aliasIds: new Set(['taro-agent']) });
  assert.ok(!/taro-agent/.test(JSON.stringify(out)), JSON.stringify(out));
  assert.equal(out.role, out.owner);
});

test('名前が鍵の頭の文字(sk-・sk-ant-・ant・api03・ghp_・github_pat_)でも、本文中の鍵は崩れず全部伏せる', () => {
  const keys = ['sk-ant-api03-FAKE0123456789abcdefXYZ', 'ghp_FAKE0123456789abcdefghijkl', 'github_pat_FAKE0123456789abcdefGHIJ'];
  const heads = ['sk-', 'sk-ant-', 'sk-ant', 'ant', 'api03', 'ant-api03', 'ghp_', 'ghp', 'github_pat_', 'github_pat'];
  for (const head of heads) {
    for (const opts of [{ projects: [head] }, { projects: [[head, 'dir']], collapsePaths: true }, { userNames: [head + 'xx'] }]) {
      for (const k of keys) {
        const out = idem(`${head} の鍵 ${k} と ${head}`, opts);
        assert.ok(!/FAKE|0123456789|XYZ|GHIJ/.test(out), `${head}: ${out}`);
      }
    }
  }
});

test('コードの形: 関数名・変数名の頭がプロジェクト名・フォルダ名の語でも、識別子や def・() が残らない(出口)', () => {
  const out = [];
  for (const name of ['secret', 'proj', 'pay']) {
    const opts = { bareCommands: true, projects: [[name, 'dir']], collapsePaths: true };
    for (const t of [`ファイルの中身 def ${name}_key_loader(): return "x"`, `def ${name}_key_loader(): return 1`, `const ${name}Token = load()`, `class ${name}_Holder:`, `見ました: def ${name}_a(self): pass`]) {
      const r = idem(t, opts);
      out.push(r);
      assert.ok(!new RegExp(`${name}_|${name}Token|key_loader|_Holder|\bdef\b|\bclass\b|\bconst\b`).test(r), r);
    }
  }
  assert.ok(out.every((r) => r.includes('(コード)')), out.join('\n'));
});

test('PR-01: 定義名 auditor の別名置換は完全一致だけ。access-auditor・cost-auditor の席 id は壊れない', () => {
  const o = { aliasIds: new Map([['auditor', '担当1']]) };
  const a = redactDeep({ seat: 'access-auditor', type: 'cost-auditor', text: 'access-auditor と auditor の確認', members: [{ seat: 'auditor' }] }, o);
  assert.equal(a.seat, 'access-auditor');
  assert.equal(a.type, 'cost-auditor');
  assert.equal(a.members[0].seat, '担当1');
  assert.equal(a.text, 'access-auditor と 担当1 の確認');
  const r = createRedactor({ aliasIds: new Map([['auditor', '担当1']]) });
  assert.equal(r.deep({ seat: 'access-auditor' }).seat, 'access-auditor');
});

test('NT-17: 生の agent-message タグ(担当ID入り)は閉じタグ・中身ごと固定文にする', () => {
  const t = redactText('<agent-message from="implementer-x">秘密の中身 /tmp/x</agent-message>と <agent-message from="a">途中');
  assert.ok(!/agent-message|implementer-x|秘密の中身/.test(t), t);
  assert.ok(t.includes('担当からの報告'), t);
  assert.ok(!/<\/?[a-z]/.test(redactText('<foo-bar x="1">中身</foo-bar>')));
  assert.equal(redactText(t), t);
});

test('NT-17: 画面側の clipRedacted・redactDeep の出口でも agent-message は固定文(担当IDを出さない)', async () => {
  const { clipRedacted } = await import('../lib/redact.mjs');
  const raw = '<agent-message from="qa-tester-9">確認結果です</agent-message>';
  assert.ok(!/qa-tester-9|agent-message/.test(clipRedacted(raw, 100)));
  const o = redactDeep({ text: raw, list: [raw] });
  assert.ok(!/qa-tester-9|agent-message/.test(JSON.stringify(o)));
  assert.ok(/担当からの報告/.test(o.text));
});

test('NT-17: 指示の受け口(validText)も agent-message の生タグを固定文にする(中身・担当IDは残さない)', async () => {
  const { validText } = await import('../lib/inbox.mjs');
  const t = validText('続けて <agent-message from="impl-3">内部の報告</agent-message> お願いします');
  assert.equal(t, '続けて (担当からの報告) お願いします');
  assert.equal(validText('普通の指示'), '普通の指示');
});
