import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactText, redactDeep, targetLabel, safeKinds } from '../lib/redact.mjs';
import { createFloorRegistry } from '../lib/floor-registry.mjs';
import { startTestServer, raw, openSse } from './helpers.mjs';

// 検証の指摘(5回目): 承認カードの対象・URL・「◯◯を読んでいます」・コマンド種別・名簿の名前・プロジェクトID・成果物題の断片。
// 標準の表示(collapsePaths)で1件でも出たら不合格。名前はすべて架空。
const B = String.fromCharCode(92);
const STD = { collapsePaths: true, maskAmounts: true, bareCommands: true, projects: [['taro-secret-proj', 'taro-secret-proj'], ['hanako-proj']], userNames: [] };
const idem = (s, o = STD) => { const a = redactText(s, o); assert.equal(redactText(a, o), a, `冪等でない: ${a}`); return a; };
const FORBID = [/taro/i, /hanako/i, /secret/i, /TOPSECRET/, /proj\b/i, /main\.py/, /example\.com/, /github\.com/, /\/pay/, /return /, /def /, /Users/];
const scan = (label, v) => {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  const hits = FORBID.filter((re) => re.test(text)).map(String);
  assert.deepEqual(hits, [], `${label}: 伏せ忘れ ${hits.join(' ')} -> ${text.slice(0, 300)}`);
};

test('承認カードの対象は、標準の表示では種類だけ(コマンドから拾った語・URL・ファイルの中身を出さない)', () => {
  const cmd = `def secret(): / return "TOPSECRET" / git push https://u:p@github.com/taro/x main / curl https://taro.example.com/pay?amount=5 / ${B}Users${B}taro${B}secret-proj / main.py`;
  const card = { id: 'a1', commandText: cmd, target: cmd.split(' ').join('\n') };
  const out = redactDeep(card, STD);
  scan('target', out);
  assert.ok(out.target.split('\n').every((l) => /^(?:\(URL\)|git push: \(対象\)|\(対象\)|\(ファイル\)(?:\.\w+)?)$/.test(l)), out.target);
  assert.equal(redactDeep(out, STD).target, out.target); // 冪等
  // 伏せ字が途中に入った URL の形でも、ホスト・パスが残らない
  const t = redactDeep({ commandText: 'x', target: 'https://(伏せ字)@github.com/(伏せ字)\nhttps://taro.example.com/pay?amount=(伏せ字)' }, STD).target;
  assert.equal(t, '(URL)');
  assert.equal(targetLabel('git push: def'), 'git push: (対象)');
  // 担当名など、承認カード以外の target は従来どおり
  assert.equal(redactDeep({ target: '担当A' }, STD).target, '担当A');
  // 自分用の表示は、対象をそのまま(別の規則で伏せるだけ)
  assert.match(redactDeep({ commandText: 'x', target: 'https://example.org/x' }, { bareCommands: true }).target, /example.org/);
});

test('「◯◯を読んでいます」の◯◯・コマンド種別のフォルダ名は、標準の表示では出ない', () => {
  assert.equal(idem('main.pyを読んでいます'), '(ファイル).pyを読んでいます');
  assert.equal(idem('secret-proj.gitを書いています'), '(ファイル).gitを書いています');
  assert.ok(!/secret/.test(idem('my secret fileを読んでいます')));
  assert.ok(!/task-notification/.test(idem('<task-notification>を読んでいます')));
  for (const s of ['コマンド実行(secret-proj)', 'Bash(secret)', 'コマンド(secret)', 'コマンド実行: ~/secret']) assert.ok(!/secret/.test(idem(s)), s);
  assert.equal(safeKinds('コマンド(git)'), 'コマンド(git)'); // よく知る実行ファイル名は残す
  assert.equal(idem('コマンド実行(git)'), 'コマンド実行(git)');
  const out = redactDeep({ toolName: 'Bash', toolArg: 'コマンド(secret)', text: 'コマンド実行(secret-proj)' }, STD);
  scan('kind', out);
  // 自分用の表示は種別をそのまま
  assert.equal(redactText('コマンド実行(secret)', { bareCommands: true }), 'コマンド実行(secret)');
});

test('名簿の呼び名・役名・席の名前に入ったプロジェクト名の一部も伏せる', () => {
  const o = STD;
  for (const s of ['株式会社taro secret-proj', 'taroの部長', 'hanakoくん', 'タロウ secret-proj', 'taro担当', 'secret-proj係', 'taro-dev', 'secret-proj-ops']) assert.ok(!/taro|hanako|secret|proj/i.test(idem(s, o)), s);
  const out = redactDeep({ company: '株式会社taro secret-proj', nicknames: { 'taro-dev': 'hanakoくん' }, members: [{ seat: 'secret-proj-ops', role: 'taro担当' }] }, o);
  scan('roster', out);
  // ありふれた語・単語の途中は伏せない
  assert.equal(idem('server app test', { ...o, projects: [['my-server-app']] }), 'server app test');
});

test('プロジェクトIDは、標準の表示の別名(project-…)になる。別名は同じ入力で同じ', () => {
  const { aliasOf } = createFloorRegistry({ registry: new Map(), allowedRoot: os.tmpdir(), baseRoster: { members: [] }, makeFloor: (info) => ({ info }) });
  assert.match(aliasOf('hanako-proj'), /^project-[0-9a-f]{10}$/);
  assert.equal(aliasOf('hanako-proj'), aliasOf('hanako-proj'));
  assert.ok(!/hanako/.test(aliasOf('hanako-proj')));
});

test('切られた末尾の「\\Users」だけのパスの断片も出ない', () => {
  assert.ok(!/Users/.test(idem(`題 / C:${B}Users`)));
  assert.ok(!/Users/.test(idem(`題 / ${B}Users`)));
  assert.ok(!/Users/.test(idem(`題 / ${B}Users${B}`)));
  assert.equal(idem('Users の話'), 'Users の話'); // 語としての Users は残す
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-leak6-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const post = (s, p, body) => raw(s.port, p, { method: 'POST', headers: J, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('出口の走査(5): 承認カード・吹き出し・種別・プロジェクトID・成果物題に取りこぼしが出ない', { timeout: 60_000 }, async () => {
  const root = path.join(dir, 'taro-secret-proj');
  fs.mkdirSync(root, { recursive: true });
  const cfg = path.join(dir, 'approval.json');
  fs.writeFileSync(cfg, JSON.stringify({ enabled: true }));
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, snsFile: path.join(dir, 'd', 's.json'), estimatesFile: path.join(dir, 'd', 'e.jsonl'), approvalConfigFile: cfg, approvalLogFile: path.join(dir, 'd', 'a.jsonl'), approvalGraceMs: 60 });
  const sse = await openSse(s);
  try {
    await sse.snapshot();
    assert.equal((await post(s, '/project-root', { root })).status, 200);
    const ev = (kind, o = {}) => ({ ts: Date.now(), kind, agentId: null, agentType: null, text: '', ...o });
    await post(s, '/event', ev('tool', { text: 'main.pyを読んでいます', toolName: 'Read', toolArg: 'main.py' }));
    await post(s, '/event', ev('tool', { text: 'コマンド実行(taro-secret-proj)', toolName: 'Bash', toolArg: 'コマンド(taro-secret-proj)' }));
    const cmd = `def secret(): / return "TOPSECRET" / git push https://u:p@github.com/taro/x main / curl https://taro.example.com/pay?amount=5 / ${B}Users${B}taro${B}secret-proj`;
    await post(s, '/approval', { command: cmd });
    await sleep(700);
    const projects = JSON.parse((await raw(s.port, '/projects')).text);
    for (const p of projects) assert.ok(p.id === 'demo' || /^project-/.test(p.id), `プロジェクトIDが素のまま: ${p.id}`);
    scan('GET /projects(標準)', projects);
    const x = await openSse(s);
    try {
      const snap = await x.snapshot();
      for (const [k, v] of Object.entries(snap)) scan('SSE snapshot(標準).' + k, v);
      assert.ok(snap.approvals?.length >= 1, '承認カードが載る');
    } finally { x.close(); }
  } finally { sse.close(); await s.close(); }
});
