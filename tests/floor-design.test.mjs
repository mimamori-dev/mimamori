import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectRootOf, createFloorRegistry, clearRootCache } from '../lib/floor-registry.mjs';
import { buildHookEvent, dkOf, sidOf } from '../lib/hook-payload.mjs';
import { applyTheme, THEMES, COMPANY_THEME_IDS } from '../lib/themes.mjs';
import { transcriptInProject, claudeDirName } from '../lib/projects.mjs';

// 階の決まり(docs/floor-design.md)の部品。架空のフォルダ名だけ
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'floor-design-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const home = path.join(tmp, 'home');
const mk = (...p) => { const d = path.join(home, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const git = (d) => { fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const agents = (d) => { fs.mkdirSync(path.join(d, '.claude', 'agents'), { recursive: true }); return d; };

test('根の決まり: ⒜ .claude/agents のあるいちばん外側 > ⒝ .git のあるいちばん内側(ファイルも可) > ⒞ 起動場所そのもの', () => {
  const outer = agents(git(mk('p1')));
  const inner = git(mk('p1', 'ext'));
  assert.equal(projectRootOf(inner, home), outer, '入れ子は外側(⒜)');
  assert.equal(projectRootOf(path.join(inner, 'a', 'b'), home), outer);
  const a = git(mk('p2')); const b = git(mk('p2', 'sub'));
  assert.equal(projectRootOf(path.join(b, 'x'), home), b, '⒜が無ければ内側の .git(⒝)');
  assert.equal(projectRootOf(a, home), a);
  const wt = mk('p3', 'wt'); fs.writeFileSync(path.join(wt, '.git'), 'gitdir: x');
  assert.equal(projectRootOf(wt, home), wt, 'worktree の .git(ファイル)も印');
  const plain = mk('p4', 'plain');
  assert.equal(projectRootOf(plain, home), plain, '印が無ければ起動場所(⒞)');
});

test('境目: ホーム・同期/標準のフォルダは根にならず、その印にも吸われない。上位に .git だけのフォルダにも吸われない', () => {
  agents(git(home)); // ホームの印(全体の担当の置き場)は見ない
  for (const n of ['Desktop', 'OneDrive - 架空', 'Documents']) { git(mk(n)); agents(mk(n)); }
  const p = mk('Desktop', 'proj');
  assert.equal(projectRootOf(p, home), p);
  assert.equal(projectRootOf(mk('OneDrive - 架空', 'Desktop', 'q'), home), path.join(home, 'OneDrive - 架空', 'Desktop', 'q'));
  assert.equal(projectRootOf(mk('Desktop'), home), path.join(home, 'Desktop'), '境目そのものは根にしない(印を見ず起動場所)');
  const ws = git(mk('ws')); const app = git(mk('ws', 'app'));
  assert.equal(projectRootOf(path.join(app, 'src'), home), app, '上位の .git に吸われない');
  void ws;
});

test('hook の送る値: sid・dk は16桁の16進(生の値を送らない)。同じ入力は同じ dk、tool_use_id が違えば別の dk。launchDir は絶対パスだけ', () => {
  const input = { hook_event_name: 'PreToolUse', cwd: path.join(tmp, 'x'), session_id: 'raw-session-id-1', transcript_path: path.join(tmp, 'c', 's.jsonl'), tool_name: 'Read', tool_input: { file_path: 'a.md' }, tool_use_id: 'toolu_1' };
  const raw1 = JSON.stringify(input); const raw2 = JSON.stringify({ ...input, tool_use_id: 'toolu_2' });
  const e1 = buildHookEvent(input, { now: 1, raw: raw1, env: { CLAUDE_PROJECT_DIR: path.join(tmp, 'launch') } });
  const e1b = buildHookEvent(input, { now: 2, raw: raw1, env: {} });
  const e2 = buildHookEvent({ ...input, tool_use_id: 'toolu_2' }, { now: 1, raw: raw2, env: {} });
  assert.match(e1.sid, /^[0-9a-f]{16}$/); assert.match(e1.dk, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(e1).includes('raw-session-id-1'), '生の session_id を送らない');
  assert.equal(e1.dk, e1b.dk); assert.notEqual(e1.dk, e2.dk);
  assert.equal(e1.launchDir, path.join(tmp, 'launch')); assert.equal(e1b.launchDir, undefined);
  assert.equal(buildHookEvent(input, { raw: raw1, env: { CLAUDE_PROJECT_DIR: 'relative/dir' } }).launchDir, undefined, '相対パスは送らない');
  assert.equal(sidOf('raw-session-id-1'), e1.sid); assert.equal(dkOf(raw1), e1.dk);
});

test('愛称: 最初の18人は前の版と同じ。19人目からは数字なし・重ならず、候補が尽きても役割名で重ならない。各テーマの候補は席+休み席以上', () => {
  const roster = { members: [{ type: 'bucho', name: '部長' }, ...Array.from({ length: 60 }, (_, i) => ({ type: `x${i}`, name: `役割${i}ab`, dept: '開発' }))] };
  const nicks = applyTheme(roster, 'it', { seed: '/a/b' }).members.map((m) => m.nickname);
  assert.deepEqual(nicks.slice(0, 18), ['ソウタ部長', 'トウマくん', 'アカリさん', 'ハルトさん', 'ミオさん', 'シンくん', 'ナナくん', 'アオイくん', 'ダイチさん', 'カエデさん', 'サクラさん', 'ユイさん', 'ヒナさん', 'リクくん', 'コウくん', 'ケイくん', 'ユウトくん', 'レンさん']);
  assert.equal(new Set(nicks).size, nicks.length);
  assert.deepEqual(nicks.filter((n) => /\d/.test(n)), []);
  for (const id of COMPANY_THEME_IDS) {
    const all = [...THEMES[id].nicknames, ...THEMES[id].extraNicknames];
    assert.equal(new Set(all).size, all.length, `${id} の候補が重なる`);
    assert.ok(all.length >= 41, `${id} の候補が足りない`);
  }
});

test('transcript の名前は完全一致だけ(前方一致の廃止)', () => {
  const cl = path.join(tmp, 'cl'); const root = path.join(tmp, 'work', 'proj');
  const name = claudeDirName(root);
  assert.equal(transcriptInProject(cl, root, path.join(cl, name, 's.jsonl')), true);
  assert.equal(transcriptInProject(cl, root, path.join(cl, `${name}-ext`, 's.jsonl')), false);
});

test('移行: 入れ子の保存階・floors-config のまとめ元・根の無い保存階は、再起動のあと戻さない。ファイルと名前は消さず、ログは種類ごとに1回', () => {
  const data = path.join(tmp, 'data-mig'); const allowedRoot = path.join(tmp, 'claude');
  const outer = git(mk('mig', 'outer')); const nested = git(mk('mig', 'outer', 'ext')); const merged = git(mk('mig', 'copy')); const keep = git(mk('mig', 'keep'));
  const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
  const make = (log = () => {}) => createFloorRegistry({ registry: new Map(), allowedRoot, dataDir: data, baseRoster: base, strict: true, homeDir: home, makeFloor: (info) => ({ info }), log });
  // 前の版の決まりでできた保存階を再現する: 外側に .claude/agents が無かった頃は、入れ子も別の階として保存された
  const old = make();
  for (const r of [outer, nested, merged, keep]) assert.ok(old.resolveFloor({ cwd: r, launchDir: r }).floor);
  assert.equal(old.floors.size, 4);
  old.setFloorName([...old.floors.keys()][1], '社長の名前');
  fs.writeFileSync(path.join(data, 'floors', 'rootless.json'), JSON.stringify({ no: 5, name: '根なし', color: null }));
  agents(outer); clearRootCache(); // 今の決まりでは、入れ子の根は外側(.claude/agents)になる。再起動を表すので根の記憶も空にする
  fs.writeFileSync(path.join(data, 'floors-config.json'), JSON.stringify({ merge: { [merged]: outer }, hidden: [] }));
  const before = fs.readdirSync(path.join(data, 'floors')).map((n) => [n, fs.readFileSync(path.join(data, 'floors', n), 'utf8')]);
  const logs = []; const reg = make((m) => logs.push(m));
  reg.init({ restore: true });
  assert.deepEqual([...reg.floors.values()].map((f) => f.info.root).sort(), [outer, keep].sort());
  assert.deepEqual(fs.readdirSync(path.join(data, 'floors')).map((n) => [n, fs.readFileSync(path.join(data, 'floors', n), 'utf8')]), before, '保存階のファイルは変わらない・消えない');
  assert.equal(logs.filter((m) => m.includes('階をまとめました')).length, 1);
  assert.ok(logs.some((m) => /第\d開発部 → 第\d開発部/.test(m)));
  assert.ok(logs.some((m) => m.includes('まとめる設定')) && logs.some((m) => m.includes('根の無い')));
  // 出さなかった場所で新しく会話を始めたときだけ、その場所の階として出る(設定の merge は振り分けに使わない)
  const f = reg.resolveFloor({ cwd: merged, launchDir: merged }).floor;
  assert.equal(f.info.root, merged);
  assert.equal(reg.nameOf(f.info.id), '第3開発部', '番号は欠番のまま保たれる');
});

test('CR-7 dropbox-clone・onedrive-tools のような普通のプロジェクト名は境目にせず、.git のあるそのフォルダが根になる。本物の同期フォルダの形は境目のまま', () => {
  for (const name of ['dropbox-clone', 'onedrive-tools', 'icloud-notes']) {
    const p = path.join(tmp, 'cr7', name); fs.mkdirSync(path.join(p, '.git'), { recursive: true }); fs.mkdirSync(path.join(p, 'src', 'deep'), { recursive: true });
    assert.equal(projectRootOf(path.join(p, 'src', 'deep'), path.join(tmp, 'home')), p, name);
  }
  const od = path.join(tmp, 'cr7b', 'OneDrive - 架空会社'); const proj = path.join(od, 'work'); fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  assert.equal(projectRootOf(proj, path.join(tmp, 'home')), proj);
  const nested = path.join(od, 'memo'); fs.mkdirSync(nested, { recursive: true });
  assert.equal(projectRootOf(nested, path.join(tmp, 'home')), nested, '同期フォルダそのものは根にしない(印を見ない)');
});
