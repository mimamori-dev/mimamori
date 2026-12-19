import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFloorRegistry } from '../lib/floor-registry.mjs';
import { claudeDirName } from '../lib/projects.mjs';

// 起動したフォルダの中の作業用フォルダ(別リポジトリの worktree など)からの合図を、起動したフォルダのフロアに入れる判定
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'floor-inside-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
const allowedRoot = path.join(tmp, 'claude-projects');
const mk = () => createFloorRegistry({ registry: new Map(), allowedRoot, baseRoster: base, strict: true, makeFloor: (info) => ({ info }) });
const mkdir = (...p) => { const d = path.join(tmp, 'work', ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const tpath = (root) => path.join(allowedRoot, claudeDirName(root), 's.jsonl');

// 起動したフォルダ(.claude があるプロジェクト)と、その中の別リポジトリの worktree
const proj = mkdir('proj');
fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
const inner = mkdir('proj', 'repo-a');
fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
const wt = mkdir('proj', 'repo-a', '.claude', 'worktrees', 'task1');
fs.writeFileSync(path.join(wt, '.git'), 'gitdir: x');
const plain = mkdir('proj', 'docs', 'deep');
const proj2 = mkdir('proj2');
fs.mkdirSync(path.join(proj2, '.git'), { recursive: true });
const outside = mkdir('outside-target');
fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
const sibling = mkdir('proj-sibling');
fs.mkdirSync(path.join(sibling, '.git'), { recursive: true });

// 起動場所(hook の CLAUDE_PROJECT_DIR = launchDir)が最優先(設計書 floor-design.md 1・2章)。起動場所の無い古い hook の社員の合図は、cwd の祖先で transcript の置き場の名前と完全一致するフォルダを起動場所とみなす

test('フロアが1つも無い状態から、中(別リポジトリの worktree を含む)からの合図は起動場所のフロアに入る', () => {
  const ref = mk().resolveFloor({ cwd: proj, transcriptPath: tpath(proj) }).floor;
  for (const cwd of [inner, wt, plain]) {
    for (const how of [{ launchDir: proj }, { agentId: 'ag-1' }]) { // 新しい hook(起動場所つき)/ 起動場所の無い古い hook の社員の合図
      const reg = mk();
      const r = reg.resolveFloor({ cwd, transcriptPath: tpath(proj), ...how });
      assert.ok(r.floor, `${path.relative(tmp, cwd)} は受け付ける`);
      assert.equal(r.floor.info.root, proj);
      assert.equal(r.floor.info.id, ref.info.id);
      assert.equal(reg.floors.size, 1);
    }
  }
});

test('中のリポジトリのフロアが登録済みでも、起動場所のフロアに入る。登録の順番で結果は変わらない', () => {
  const reg = mk();
  // 1. 中のリポジトリで直接起動したセッションは、中のフロア
  const innerFloor = reg.resolveFloor({ cwd: inner, launchDir: inner, transcriptPath: tpath(inner) }).floor;
  assert.equal(innerFloor.info.root, inner);
  // 2. 起動したフォルダ側の起動場所で、中の worktree から合図 → 起動したフォルダのフロア(中のフロアではない)
  const r2 = reg.resolveFloor({ cwd: wt, launchDir: proj, transcriptPath: tpath(proj) });
  assert.ok(r2.floor);
  assert.notEqual(r2.floor, innerFloor);
  assert.equal(r2.floor.info.root, proj);
  // 3. 起動したフォルダのフロアができたあとも同じ
  assert.equal(reg.resolveFloor({ cwd: wt, launchDir: proj, transcriptPath: tpath(proj) }).floor, r2.floor);
  // 中で直接起動したセッションは今までどおり中のフロア
  assert.equal(reg.resolveFloor({ cwd: wt, launchDir: inner, transcriptPath: tpath(inner) }).floor, innerFloor);
  assert.equal(reg.resolveFloor({ cwd: inner, launchDir: inner, transcriptPath: tpath(inner) }).floor, innerFloor);
  assert.equal(reg.floors.size, 2);
});

test('起動したフォルダを先に見ていなくても、中からの合図で起動場所のフロアができる', () => {
  const reg = mk();
  const r = reg.resolveFloor({ cwd: wt, launchDir: proj, transcriptPath: tpath(proj) });
  assert.ok(r.floor);
  assert.equal(r.floor.info.root, proj);
  assert.equal(reg.resolveFloor({ cwd: proj }).floor, r.floor);
});

test('起動場所があれば、cwd が隣・兄弟・別のプロジェクトでも起動場所の階(409 で捨てない)。起動場所の無い古い hook の社員の合図は、決められなければ捨てる(階を作らない)', () => {
  const reg = mk();
  for (const cwd of [proj2, sibling, inner]) assert.equal(reg.resolveFloor({ cwd, launchDir: proj, transcriptPath: tpath(proj) }).floor?.info.root, proj, path.relative(tmp, cwd));
  assert.equal(reg.floors.size, 1);
  const reg2 = mk();
  assert.equal(reg2.resolveFloor({ cwd: proj2, agentId: 'ag-1', transcriptPath: tpath(proj) }).status, 400, '隣(proj2)');
  assert.equal(reg2.resolveFloor({ cwd: sibling, agentId: 'ag-1', transcriptPath: tpath(proj) }).status, 400, '兄弟');
  assert.equal(reg2.floors.size, 0);
});

test('存在しないパス・リンク経由で外を指すパスは、古い hook の社員の合図では起動場所とみなさず捨てる(階を作らない)', (t) => {
  const reg = mk();
  assert.equal(reg.resolveFloor({ cwd: path.join(inner, 'no-such', 'dir'), agentId: 'ag-1', transcriptPath: tpath(proj) }).status, 400);
  const link = path.join(inner, 'escape-link');
  try { fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) {
    t.diagnostic(`リンクを作れない環境のため、リンク経由の確認は行っていない(${e.code ?? e.message})`);
    assert.equal(reg.floors.size, 0);
    return;
  }
  assert.equal(reg.resolveFloor({ cwd: link, agentId: 'ag-1', transcriptPath: tpath(proj) }).status, 400);
  assert.equal(reg.resolveFloor({ cwd: path.join(link, 'sub'), agentId: 'ag-1', transcriptPath: tpath(proj) }).status, 400);
  assert.equal(reg.floors.size, 0);
});

test('リンクを通っても実体が起動したフォルダの中なら受け付ける', (t) => {
  const reg = mk();
  const link = path.join(inner, 'inner-link');
  try { fs.symlinkSync(plain, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) {
    t.diagnostic(`リンクを作れない環境のため、リンク経由の確認は行っていない(${e.code ?? e.message})`);
    return;
  }
  assert.ok(reg.resolveFloor({ cwd: link, agentId: 'ag-1', transcriptPath: tpath(proj) }).floor);
});

test('大文字小文字・区切り文字の違いは実体で比べる(Windows と macOS)', (t) => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') { t.diagnostic('大文字小文字を区別する OS のため、この確認は行っていない'); return; }
  const reg = mk();
  const swapped = wt.replace(/[a-z]/g, (c) => c.toUpperCase());
  assert.ok(reg.resolveFloor({ cwd: swapped, agentId: 'ag-1', transcriptPath: tpath(proj) }).floor);
  if (process.platform === 'win32') assert.ok(reg.resolveFloor({ cwd: wt.replace(/\\/g, '/'), agentId: 'ag-1', transcriptPath: tpath(proj) }).floor);
});

test('hook の --project の宣言と食い違えば、中からの合図でも 409(起動場所が指す階と比べる)', () => {
  const reg = mk();
  const other = reg.resolveFloor({ cwd: inner, launchDir: inner, transcriptPath: tpath(inner) }).floor; // 中のリポジトリのフロアが先に登録済み
  const f = reg.resolveFloor({ cwd: proj, launchDir: proj, transcriptPath: tpath(proj) }).floor;
  assert.notEqual(f, other);
  assert.equal(reg.resolveFloor({ project: other.info.id, cwd: wt, launchDir: proj, transcriptPath: tpath(proj) }).status, 409);
  assert.equal(reg.resolveFloor({ project: f.info.id, cwd: wt, launchDir: proj, transcriptPath: tpath(proj) }).floor, f);
  assert.equal(reg.resolveFloor({ project: other.info.id, cwd: wt, launchDir: inner, transcriptPath: tpath(inner) }).floor, other, '中で直接起動したセッションは中のフロア');
});
