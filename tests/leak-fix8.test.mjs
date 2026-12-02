import test from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactDeep, createRedactor } from '../lib/redact.mjs';

// 検証の指摘(7回目): ユーザー名・秘密の「書き方の違い」による取りこぼし。名前・番号・URL はすべて架空。
const B = '\\';
// [入力, 出てはいけない語]
const CASES = [
  ['C--Users-hanakoyamada-OneDrive-Desktop-work', /hanakoyamada/],
  ['-Users-hanakoyamada-proj', /hanakoyamada/],
  [`C:${B}Users${B}Hanako Yamada${B}notes.txt`, /Hanako|Yamada|notes/],
  ['/Users/Hanako Yamada/notes.txt', /Hanako|Yamada|notes/],
  ['/home/Hanako Yamada/notes.txt', /Hanako|Yamada|notes/],
  ['/mnt/c/Users/Hanako Yamada/notes.txt', /Hanako|Yamada|notes/],
  [`C:${B}Users${B}hanako${B}OneDrive - 株式会社サンプル${B}plan.md`, /hanako|サンプル|plan/],
  [`C:${B}Users${B}hanako${B}My Documents${B}plan.md`, /hanako|Documents|plan/],
  ['C%3A%5CUsers%5Chanako%5Cplan.md', /hanako|plan/],
  ['file:///C%3A/Users/hanako/plan.md', /hanako|plan/],
  ['C:¥Users¥hanako¥plan.md', /hanako|plan/],
  ['C:＼Users＼hanako＼plan.md', /hanako|plan/],
  ['/cygdrive/c/Users/hanako/plan.md', /hanako|plan/],
  ['/c/Users/hanako/plan.md', /hanako|plan/],
  [`C:${B}Documents and Settings${B}hanako${B}plan.md`, /hanako|plan/],
  ['/root/hanako/plan.md', /hanako|plan/, true], // /root はユーザー名ではないので、フォルダ名は標準の表示でだけ伏せる
  ['~hanako/plan.md', /hanako|plan/],
  ['/Volumes/Backup/Users/hanako/plan.md', /hanako|plan/],
  ['口座番号 1234567', /1234567/],
  ['収支 +12万', /12万/],
  ['回収率 120%', /120/],
  ['090-1234-5678', /1234/],
  ['03-1234-5678', /1234/],
  ['+81-90-1234-5678', /1234/],
  ['09012345678', /12345678/],
  ['一百二十万円', /百二十/],
  ['１２０万円', /１２０/],
  ['https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX', /T000|XXXXXXXX/],
  ['https://discord.com/api/webhooks/123/abcDEF', /webhooks\/123/],
  ['postgres://db.internal.example:5432/appdb', /internal|appdb/],
  ['hanako＠example.com', /hanako/],
  ['hanako(at)example.com', /hanako/],
  ['hanako [at] example.com', /hanako/],
  ['&lt;task-notification&gt;LEAKBODY&lt;/task-notification&gt;', /LEAKBODY|task-notification/],
  [`<task-notification\n><task-id>abc123</task-id>`, /task-id|task-notification/],
  ['export AWS_SECRET_ACCESS_KEY=abc', /=abc/],
  ['合言葉abcdef', /abcdef/],
];
const OPTS = [{ collapsePaths: true }, { collapsePaths: false }];
// 標準でない表示(自分用)は ~ の下のファイル名・フォルダ名を残す。ユーザー名・秘密だけを見る
const loose = (re) => new RegExp(re.source.split('|').filter((w) => !/^(notes|plan|Documents|サンプル)$/.test(w)).join('|') || '$^');

test('書き方の違い(全角・空白入り・URLエンコード・ハイフン形など)でも伏せ字になり、2回かけても変わらない', () => {
  for (const o of OPTS) {
    const red = createRedactor(o);
    for (const [input, bad0, collapseOnly] of CASES) {
      if (collapseOnly && !o.collapsePaths) continue;
      const bad = o.collapsePaths ? bad0 : loose(bad0);
      for (const text of [input, `前 ${input} 後`, `『${input}』`]) {
        const a = redactText(text, { bareCommands: true, ...o });
        assert.ok(!bad.test(a), `${JSON.stringify(text)} -> ${JSON.stringify(a)}`);
        assert.ok(!bad.test(red.text(text)), `createRedactor: ${JSON.stringify(text)}`);
        assert.equal(redactText(a, { bareCommands: true, ...o }), a, `冪等 ${JSON.stringify(a)}`);
      }
    }
  }
});

test('出口の深い走査(判断カード・指示一覧の形)でも、同じ取りこぼしが出ない', () => {
  const o = { collapsePaths: true, bareCommands: true };
  const v = { decisions: [{ header: CASES[0][0], question: CASES[2][0], options: CASES.slice(3, 40).map(([t]) => ({ label: t, description: t })) }], instructions: [{ text: CASES[18][0] }] };
  const out = JSON.stringify(redactDeep(v, o));
  for (const [input, bad] of CASES) {
    // 入力そのものが残っていないこと(伏せ字になった結果に、禁止の語が無いこと)
    const a = redactText(input, o);
    assert.ok(!bad.test(a));
  }
  for (const w of ['hanakoyamada', 'Hanako', 'Yamada', '1234567', 'XXXXXXXX', 'LEAKBODY']) assert.ok(!out.includes(w), w);
});

test('誤爆しない: 日付・ふつうの数・名前の入っていない文・ありふれたパスの語は残る', () => {
  const o = { collapsePaths: true, bareCommands: true };
  for (const t of ['2026-12-01 に会議', '01-02-2026 の予定', 'バージョン 1.2.3 を公開', '計画を立てる。合言葉の設定を確認する', 'ファイルは src/lib/a.mjs にある']) {
    assert.equal(redactText(t, o), t, t);
  }
});
