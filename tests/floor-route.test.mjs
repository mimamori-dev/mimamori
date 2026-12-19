import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFloorRegistry, UNKNOWN_ID, UNKNOWN_NAME } from '../lib/floor-registry.mjs';
import { loadProjects, claudeDirName } from '../lib/projects.mjs';

// 階の振り分け: 4つの架空プロジェクト(日本語・OneDrive 風の深いパス。名前は実在の事業を連想させない一般的な語)が、どんな cwd の書き方でも別々の階になる。名前はすべて架空
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-route-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
const allowedRoot = path.join(tmp, 'claude-projects');
const deep = path.join(tmp, 'OneDrive', 'Desktop', 'AI');
const mkProj = (name, git = true) => { const d = path.join(deep, name); fs.mkdirSync(git ? path.join(d, '.git') : d, { recursive: true }); return d; };
const tpath = (root) => path.join(allowedRoot, claudeDirName(root), 's.jsonl');
const names = ['サンプルA事業', 'サンプルB事業', 'ガイドC事業', 'サンプルD事業'];
const roots = names.map((n) => mkProj(n));

const mk = ({ demoRoot = null, treeRoot, dataDir } = {}) => {
  const projectsDir = path.join(tmp, `pd-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(path.join(projectsDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'demo', 'project.json'), JSON.stringify({ id: 'demo', name: '架空の既定', color: '', root: demoRoot }));
  fs.writeFileSync(path.join(projectsDir, 'demo', 'roster.json'), JSON.stringify(base));
  const registry = loadProjects({ projectsDir, legacyRosterPath: path.join(projectsDir, 'demo', 'roster.json'), defaultRoot: treeRoot, keepOwnRoot: true, warn: () => {} });
  const reg = createFloorRegistry({ registry, allowedRoot, baseRoster: base, makeFloor: (info) => ({ info }), strict: true, dataDir, isSafeFolderLabel: () => true });
  reg.init();
  return { registry, reg };
};
const idOf = (reg, cwd, extra = {}) => { const r = reg.resolveFloor({ cwd, ...extra }); assert.ok(r.floor, `階が決まらない: ${r.status}`); return r.floor.info.id; };

test('treeRoot が1つのプロジェクトの根でも、別プロジェクトの cwd は demo に合流せず4つ別々の階になる', () => {
  const { registry, reg } = mk({ treeRoot: roots[0] });
  assert.equal(registry.get('demo').root, null, 'strict では treeRoot で demo の根を差し替えない');
  const ids = roots.map((r) => idOf(reg, r, { transcriptPath: tpath(r) }));
  assert.equal(new Set(ids).size, 4);
  assert.ok(!ids.includes('demo'));
});

test('demo に project.json の根があれば、そのプロジェクトは demo の階。treeRoot が別でも変わらない', () => {
  const { registry, reg } = mk({ demoRoot: roots[1], treeRoot: roots[0] });
  assert.equal(registry.get('demo').root, roots[1]);
  assert.equal(idOf(reg, roots[1]), 'demo');
  assert.notEqual(idOf(reg, roots[0]), 'demo');
});

test('VS Code 経由(cwd がサブフォルダ・別名の worktree)でも、同じプロジェクトは同じ階、別プロジェクトは別の階', () => {
  const { reg } = mk();
  const a = idOf(reg, roots[0]);
  const sub = path.join(roots[0], 'src', 'deep'); fs.mkdirSync(sub, { recursive: true });
  assert.equal(idOf(reg, sub), a);
  assert.equal(idOf(reg, sub, { transcriptPath: tpath(roots[0]) }), a);
  // 起動フォルダの中にあるリポジトリ(worktree 風。自分の .git を持つ)の cwd でも、起動フォルダの階
  const wt = path.join(roots[0], '.worktrees', 'w1'); fs.mkdirSync(path.join(wt, '.git'), { recursive: true });
  assert.equal(idOf(reg, wt, { launchDir: roots[0], transcriptPath: tpath(roots[0]) }), a); // 起動場所(hook の CLAUDE_PROJECT_DIR)がプロジェクトの根
  assert.notEqual(idOf(reg, roots[1]), a);
});

test('区切り文字・大文字小文字・末尾の区切り・NFC/NFD の差があっても同じ階', () => {
  const { reg } = mk();
  const a = idOf(reg, roots[2]);
  const variants = [roots[2] + path.sep, roots[2].toUpperCase(), roots[2].toLowerCase()];
  if (process.platform === 'win32') variants.push(roots[2].replaceAll('\\', '/'));
  for (const v of variants) {
    if (process.platform !== 'win32' && process.platform !== 'darwin' && (v === roots[2].toUpperCase() || v === roots[2].toLowerCase())) continue; // 大文字小文字を区別する環境
    assert.equal(idOf(reg, v), a, v);
  }
  const nfd = roots[2].normalize('NFD');
  assert.notEqual(nfd, roots[2], '濁点つきの名前でテストしている');
  assert.equal(idOf(reg, nfd), a, 'NFD の cwd');
});

test('相対パスの cwd のイベントは、実在の階の名前を借りず「フロア不明」に出る(自分用だけ末尾の名前を添える)', () => {
  const { reg } = mk({ treeRoot: roots[0] });
  assert.equal(reg.resolveFloor({}).status, 400, '手がかりが何も無い(利用枠だけの送信など)は捨てる');
  assert.equal(reg.visible().length, 0);
  const r1 = reg.resolveFloor({ cwd: 'rel' });
  assert.equal(r1.floor.info.id, UNKNOWN_ID);
  assert.equal(r1.unknown, true);
  for (const f of [reg.nameOf, reg.phoneNameOf, reg.fictionalNameOf]) assert.equal(f(UNKNOWN_ID), UNKNOWN_NAME);
  const r2 = reg.resolveFloor({ cwd: 'rel\\ative/架空の場所' });
  assert.equal(r2.floor.info.id, UNKNOWN_ID);
  assert.equal(reg.ownNameOf(UNKNOWN_ID), `${UNKNOWN_NAME}(架空の場所)`);
  assert.equal(reg.nameOf(UNKNOWN_ID), UNKNOWN_NAME, '標準・撮影・スマホは届いた値を出さない');
  assert.equal(reg.phoneNameOf(UNKNOWN_ID), UNKNOWN_NAME);
  assert.equal(reg.setFloorName(UNKNOWN_ID, '別名'), null, '名前は変えられない');
  assert.equal(reg.visible().filter((f) => f.info.id === UNKNOWN_ID).length, 1);
});

test('フロア不明の階は保存されず、実在の階とも合流しない', () => {
  const dataDir = path.join(tmp, 'data-unk');
  const { reg } = mk({ dataDir });
  reg.resolveFloor({ cwd: 'rel/x' });
  idOf(reg, roots[3]);
  const dir = path.join(dataDir, 'floors');
  const recs = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.equal(recs.length, 1, '保存されるのは実在の階だけ');
  assert.ok(recs[0].root);
});
