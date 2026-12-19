import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFloorRegistry, STOW_RESET_FILE } from '../lib/floor-registry.mjs';
import { claudeDirName } from '../lib/projects.mjs';

// 登録済みのプロジェクトの中の入れ子フォルダ(自前の .git あり)で始まった会話を、新しい階にしない。架空のフォルダ名だけ
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'floor-anc-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
const allowedRoot = path.join(tmp, 'claude-projects');
const dir = (...p) => { const d = path.join(tmp, 'w', ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const git = (d) => { fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const tp = (root) => path.join(allowedRoot, claudeDirName(root), 's.jsonl');
const mk = (opts = {}) => createFloorRegistry({ registry: new Map(), allowedRoot, baseRoster: base, strict: true, makeFloor: (info) => ({ info }), ...opts });

const alpha = dir('alpha'); fs.mkdirSync(path.join(alpha, '.claude', 'agents'), { recursive: true });
const nested = git(dir('alpha', 'local-ext'));          // 入れ子(自前の .git)
const nestedDeep = dir('alpha', 'local-ext', 'sub');
const pub = git(dir('alpha', 'public', 'app'));         // 公開用フォルダに相当(自前の .git)
const wt = dir('alpha', 'public', 'app', '.claude', 'worktrees', 't1'); fs.writeFileSync(path.join(wt, '.git'), 'gitdir: x');
const lone = git(dir('lone'));

test('入れ子フォルダ(自前の .git)の cwd は、登録済みの階に入り、新しい階を作らない', () => {
  const reg = mk();
  const a = reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  assert.equal(reg.floors.size, 1);
  for (const cwd of [nested, nestedDeep]) {
    const r = reg.resolveFloor({ cwd, transcriptPath: tp(cwd) });
    assert.equal(r.floor?.info.id, a.info.id, path.relative(tmp, cwd));
  }
  assert.equal(reg.floors.size, 1);
});

test('保存だけ済んだ(まだ階として戻っていない)登録済みの根の中でも、新しい階を作らない', () => {
  const dataDir = dir('data1');
  const r1 = mk({ dataDir });
  const a = r1.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  const r2 = mk({ dataDir }); // init していない=階はまだ無いが、保存した根はある
  const r = r2.resolveFloor({ cwd: nested, transcriptPath: tp(nested) });
  assert.equal(r.floor.info.id, a.info.id);
  assert.equal(r2.floors.size, 1);
});

test('登録済みの祖先が無いフォルダは、今までどおり自分の根で新しい階になる(後退なし)', () => {
  const reg = mk();
  reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) });
  const r = reg.resolveFloor({ cwd: lone, transcriptPath: tp(lone) });
  assert.equal(r.floor.info.root, lone);
  assert.equal(reg.floors.size, 2);
});

test('入れ子の登録は順番に依らない: 内側が先でも後でも、.claude/agents のあるいちばん外側の階1つに入る(設計書 floor-design.md 1章)', () => {
  const reg = mk();
  const outer = reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  assert.equal(reg.resolveFloor({ cwd: nested, transcriptPath: tp(nested) }).floor.info.id, outer.info.id);
  const reg2 = mk();
  const first = reg2.resolveFloor({ cwd: nested, transcriptPath: tp(nested) }).floor; // 内側が先
  assert.equal(first.info.root, alpha, '内側が先でも根は外側');
  const o2 = reg2.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  assert.equal(reg2.floors.size, 1);
  assert.equal(reg2.resolveFloor({ cwd: nestedDeep, transcriptPath: tp(nestedDeep) }).floor.info.id, o2.info.id);
});

test('公開用フォルダ・worktree の cwd は、登録済みの外側の階に入り、内側が登録済みならその内側に入る', () => {
  const reg = mk();
  const a = reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  assert.equal(reg.resolveFloor({ cwd: pub, transcriptPath: tp(pub) }).floor.info.id, a.info.id);
  assert.equal(reg.resolveFloor({ cwd: wt, transcriptPath: tp(wt) }).floor.info.id, a.info.id);
  const reg2 = mk();
  reg2.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) });
  const p = reg2.resolveFloor({ cwd: pub, transcriptPath: tp(pub) }); // 外側に入る
  assert.equal(reg2.floors.size, 1);
  assert.ok(p.floor);
});

test('宣言(project)があるときは宣言を優先し、cwd を動かさない', () => {
  const reg = mk();
  const a = reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  const r = reg.resolveFloor({ project: a.info.id, cwd: nested, transcriptPath: tp(alpha) });
  assert.equal(r.floor?.info.id, a.info.id);
});

// 収納
const DAY = 86_400_000;
const stowSetup = ({ days }) => {
  let t = 1_000_000_000_000;
  const dataDir = dir(`data-${Math.random().toString(36).slice(2)}`);
  const logs = [];
  const keep = [];
  const reg = mk({ dataDir, now: () => t, stowDays: () => days, keepVisible: () => keep, log: (m) => logs.push(m) });
  return { reg, dataDir, logs, keep, adv: (d) => { t += d * DAY; }, t: () => t };
};
const beta = git(dir('beta'));

test('収納: 既定(無効)では、どれだけ経っても何も隠さない', () => {
  const s = stowSetup({ days: 0 });
  s.reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) });
  s.reg.resolveFloor({ cwd: beta, transcriptPath: tp(beta) });
  s.adv(100);
  assert.equal(s.reg.visible().length, 2);
  assert.equal(s.logs.length, 0);
});

test('収納: 7日を超えた階だけ隠し、ログは1回。動いた階・見ている階は隠さない。階のデータは残る', () => {
  const s = stowSetup({ days: 7 });
  const a = s.reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  const b = s.reg.resolveFloor({ cwd: beta, transcriptPath: tp(beta) }).floor;
  assert.equal(s.reg.visible().length, 2);
  s.adv(6); assert.equal(s.reg.visible().length, 2, '6日では隠さない');
  s.adv(2); // 8日
  s.reg.resolveFloor({ cwd: beta, transcriptPath: tp(beta) }); // beta はいま動いた
  const v = s.reg.visible().map((f) => f.info.id);
  assert.deepEqual(v, [b.info.id], 'alpha だけ収納');
  s.reg.visible();
  assert.equal(s.logs.filter((m) => m.includes('収納しました')).length, 1, 'ログは1回');
  assert.ok(s.logs[0].includes('7日動きなし'));
  assert.ok(s.reg.floors.has(a.info.id), 'データ(階)は残る');
  s.keep.push(a.info.id); // 見ている階は隠さない
  assert.equal(s.reg.visible().length, 2);
});

test('収納: 解除(floor-unstow の印)で戻り、動けば自然に戻る', () => {
  const s = stowSetup({ days: 7 });
  const a = s.reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) }).floor;
  s.adv(8);
  assert.equal(s.reg.visible().length, 0);
  fs.writeFileSync(path.join(s.dataDir, STOW_RESET_FILE), JSON.stringify({ at: s.t() }));
  assert.equal(s.reg.visible().length, 1);
  s.adv(8); assert.equal(s.reg.visible().length, 0, '解除から7日たてばまた収納');
  s.reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) });
  assert.deepEqual(s.reg.visible().map((f) => f.info.id), [a.info.id], '動けば戻る');
});

test('収納: 最後の動きが残っていない階は、見た時刻から数える(再起動で一斉に隠さない)', () => {
  const s = stowSetup({ days: 7 });
  s.reg.resolveFloor({ cwd: alpha, transcriptPath: tp(alpha) });
  const files = fs.readdirSync(path.join(s.dataDir, 'floors'));
  for (const f of files) { const p = path.join(s.dataDir, 'floors', f); const j = JSON.parse(fs.readFileSync(p, 'utf8')); delete j.lastActive; fs.writeFileSync(p, JSON.stringify(j)); }
  let t = s.t() + 30 * DAY;
  const reg = mk({ dataDir: s.dataDir, now: () => t, stowDays: () => 7 });
  reg.init({ restore: true });
  assert.equal(reg.visible().length, 1, '初めて見た時点では隠さない');
  t += 8 * DAY;
  assert.equal(reg.visible().length, 0);
});
