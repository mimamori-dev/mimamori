import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyEvent, snapshot as snapshotAny } from '../lib/state.mjs';
import { toOfficeEvent } from '../lib/describe.mjs';
import { sanitizeEvent } from '../lib/guard.mjs';
import { rotateBoss } from '../lib/boss-rotation.mjs';
import { BUCHO_POOL } from '../lib/roster-from-folder.mjs';

const snap = (s) => snapshotAny(s, Date.now(), { local: true });
const roster = () => JSON.parse(readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
let t = 1000;
// 実際の hook 入力 → 画面のイベントまでを通す(source・session_id の取り込みも一緒に確かめる)
const start = (source, o = {}) => {
  t += 60_000;
  const input = { hook_event_name: 'SessionStart', session_id: o.sid ?? `s${t}`, ...(source === undefined ? {} : { source }) };
  return sanitizeEvent(toOfficeEvent(input, o.ts ?? t));
};
const bossNick = (s) => snap(s).members.find((m) => m.seat === 'bucho').nickname;
const withEnv = (v, fn) => { const old = process.env.OFFICE_BOSS_ROTATE; if (v === undefined) delete process.env.OFFICE_BOSS_ROTATE; else process.env.OFFICE_BOSS_ROTATE = v; try { return fn(); } finally { if (old === undefined) delete process.env.OFFICE_BOSS_ROTATE; else process.env.OFFICE_BOSS_ROTATE = old; } };

test('hook 入力の source / session_id が項目に載る。未知の source は載せない', () => {
  assert.equal(start('startup').startSource, 'startup');
  assert.equal(start('clear').startSource, 'clear');
  assert.equal(start('resume').startSource, 'resume');
  assert.equal(start('compact').startSource, 'compact');
  assert.equal(start().startSource, undefined);
  assert.equal(start('weird').startSource, undefined);
  assert.ok(start('startup').sessionKey);
});

for (const src of ['startup', 'clear']) {
  test(`source=${src} で部長が替わり、名簿・席・ログに出る`, () => {
    const s = createState(roster());
    const before = bossNick(s);
    applyEvent(s, start(src));
    const after = bossNick(s);
    assert.notEqual(after, before);
    assert.match(after, /部長$/);
    const p = snap(s);
    assert.equal(p.members.filter((m) => m.seat === 'bucho').length, 1);
    assert.ok(s.log.some((l) => l.who === '部長' && l.text.includes('部長交代') && l.text.includes(before) && l.text.includes(after)));
    // 引退した前の部長は名簿に残り、席は無い
    assert.equal(p.retiredBosses.length, 1);
    assert.equal(p.retiredBosses[0].nickname, before);
    assert.equal(p.retiredBosses[0].retired, true);
    assert.equal(p.retiredBosses[0].label, '前の部長(引退)');
    assert.ok(!p.members.some((m) => m.nickname === before));
  });
}

test('resume・compact・source なし・未知の source では替えない(--continue は resume)', () => {
  for (const src of ['resume', 'compact', undefined, 'weird']) {
    const s = createState(roster());
    const before = bossNick(s);
    applyEvent(s, start(src));
    assert.equal(bossNick(s), before, `source=${src}`);
    assert.equal(snap(s).retiredBosses.length, 0);
  }
});

test('設定 OFFICE_BOSS_ROTATE=0 なら替えない。既定(未設定)は替える', () => {
  for (const v of ['0', 'off', 'false']) {
    const s = createState(roster());
    const before = bossNick(s);
    withEnv(v, () => applyEvent(s, start('startup')));
    assert.equal(bossNick(s), before, v);
  }
  const s = createState(roster());
  const before = bossNick(s);
  withEnv(undefined, () => applyEvent(s, start('startup')));
  assert.notEqual(bossNick(s), before);
});

test('新しい部長の名前は担当・引退した部長と重ならず、色は前と別。何度替えても保つ', () => {
  const s = createState(roster());
  const colors = [snap(s).members.find((m) => m.seat === 'bucho').color];
  const seen = [];
  for (let i = 0; i < 6; i++) {
    applyEvent(s, start(i % 2 ? 'clear' : 'startup'));
    const p = snap(s);
    const boss = p.members.find((m) => m.seat === 'bucho');
    const staff = p.members.filter((m) => m.seat !== 'bucho').map((m) => m.nickname);
    const name = boss.nickname.replace(/部長$/, '');
    assert.ok(BUCHO_POOL.includes(name), name);
    assert.ok(!staff.some((n) => n.startsWith(name) && /^\d{0,3}(くん|さん)$/.test(n.slice(name.length))), `${name} が担当と重なる`);
    assert.ok(!seen.includes(boss.nickname), '引退した部長の名前を再利用した');
    seen.push(boss.nickname);
    assert.notEqual(boss.color, colors[colors.length - 1]);
    colors.push(boss.color);
  }
  assert.equal(snap(s).retiredBosses.length, 6); // 名簿に残る
});

test('担当と同じ名前の部長にはならない(担当が部長用の名前を使っていても飛ばす)', () => {
  const r = roster();
  const cand = BUCHO_POOL[0];
  r.members = r.members.map((m, i) => (m.type !== 'bucho' && i === 1 ? { ...m, nickname: `${cand}くん` } : m));
  const out = rotateBoss(r);
  assert.notEqual(out.nickname, `${cand}部長`);
  assert.ok(BUCHO_POOL.includes(out.nickname.replace(/部長$/, '')));
});

test('一覧を使い切ったら最初に戻るが、担当と重ならない', () => {
  let r = roster();
  r = { ...r, members: r.members.map((m) => (m.type === 'bucho' ? { ...m, nickname: `${BUCHO_POOL[0]}部長` } : m)) };
  const names = [];
  for (let i = 0; i < BUCHO_POOL.length + 3; i++) { const o = rotateBoss(r); assert.ok(o, `i=${i}`); names.push(o.nickname); r = o.roster; }
  assert.equal(new Set(names.slice(0, BUCHO_POOL.length - 1)).size, BUCHO_POOL.length - 1);
  assert.equal(r.retiredBosses.length, BUCHO_POOL.length + 3);
});

test('二重交代しない: 同じセッションの重複 SessionStart は1回だけ。別のセッションは替わる', () => {
  const s = createState(roster());
  const before = bossNick(s);
  const a = start('startup', { sid: 'same', ts: 5_000_000 });
  applyEvent(s, a);
  const once = bossNick(s);
  applyEvent(s, start('startup', { sid: 'same', ts: 5_000_800 })); // 複数 hook の重複
  applyEvent(s, start('startup', { sid: 'same', ts: 5_001_500 }));
  assert.equal(bossNick(s), once);
  assert.notEqual(once, before);
  assert.equal(snap(s).retiredBosses.length, 1);
  applyEvent(s, start('clear', { sid: 'other', ts: 5_100_000 }));
  assert.notEqual(bossNick(s), once);
  assert.equal(snap(s).retiredBosses.length, 2);
  // セッションの印が無いときは、近い時刻の重複だけ畳む
  const s2 = createState(roster());
  const e1 = { ...start('startup', { ts: 9_000_000 }) }; delete e1.sessionKey;
  const e2 = { ...e1, ts: 9_001_000 };
  applyEvent(s2, e1); const n1 = bossNick(s2); applyEvent(s2, e2);
  assert.equal(bossNick(s2), n1);
});

test('state の全員席リセット(session_start)で交代は消えず、全員の出社の記録だけが戻る。resume のリセットでも保たれる', () => {
  const s = createState(roster());
  applyEvent(s, start('startup'));
  const after = bossNick(s);
  const color = snap(s).members.find((m) => m.seat === 'bucho').color;
  applyEvent(s, start('resume'));
  applyEvent(s, start('compact'));
  assert.equal(bossNick(s), after);
  assert.equal(snap(s).members.find((m) => m.seat === 'bucho').color, color);
  assert.equal(snap(s).retiredBosses.length, 1);
});

test('テーマのあるフロアは、そのテーマの管理職の呼び名で替わる', () => {
  const r = { ...roster(), companyTheme: 'school' };
  const out = rotateBoss(r);
  assert.match(out.nickname, /教頭$/);
});

// ---- フロアごとの上書き(data/bucho-override.json)----
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configureBossOverride, bossEntry, recordRotation, applyBossOverride, floorKeyOf, readOverrideFile } from '../lib/boss-override.mjs';
import { applyTheme } from '../lib/themes.mjs';
import { rosterFromFolder } from '../lib/roster-from-folder.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-boss-'));

test('交代は onBossRotate で保存され、愛称・色・声・口調と引退の一覧が上書きファイルに残る', () => {
  const dir = tmp(); configureBossOverride(dir);
  try {
    const s = createState(roster());
    s.onBossRotate = (rec) => recordRotation(floorKeyOf('C:/架空/フロアA'), rec);
    const before = bossNick(s);
    applyEvent(s, start('startup'));
    const e = bossEntry(floorKeyOf('C:/架空/フロアA'));
    assert.equal(e.current.nickname, bossNick(s));
    assert.match(e.current.color, /^#[0-9a-f]{6}$/i);
    assert.ok(Number.isInteger(e.current.voice) && e.current.voice !== 11);
    assert.ok(e.current.tone);
    assert.equal(e.retired[0].nickname, before);
    assert.ok(e.retired[0].retiredAt > 0);
    const m = snap(s).members.find((x) => x.seat === 'bucho');
    assert.equal(m.voice, e.current.voice);
    assert.equal(m.tone, e.current.tone);
    // 上書きは名簿に当たり直る(再起動後の名簿の計算を想定)。引退は席なしで残る
    const again = applyBossOverride(roster(), bossEntry(floorKeyOf('C:/架空/フロアA')));
    assert.equal(again.members.find((x) => x.type === 'bucho').nickname, e.current.nickname);
    assert.equal(again.retiredBosses[0].label, '前の部長(引退)');
    assert.ok(!again.members.some((x) => x.retired));
    const s2 = createState(again); // 再起動後に同じ部長で始まり、次の交代では引退した名前を使わない
    assert.equal(bossNick(s2), e.current.nickname);
    applyEvent(s2, start('clear'));
    assert.notEqual(bossNick(s2), before);
    assert.equal(snap(s2).retiredBosses.length, 2);
  } finally { configureBossOverride(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('applyTheme と rosterFromFolder が上書きを読み、部長の愛称・色・声を差し替える。ほかのフロアは変わらない', () => {
  const dir = tmp(); configureBossOverride(dir);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-root-'));
  try {
    const entry = { current: { nickname: 'ゲンジ部長', color: '#8fb8e5', voice: 8, tone: '元気な' }, retired: [{ nickname: 'ヤマト部長', retiredAt: 1 }] };
    const th = applyTheme(roster(), 'it', { seed: 'x', bossOverride: entry });
    const b = th.members.find((m) => m.type === 'bucho');
    assert.deepEqual([b.nickname, b.color, b.voice, b.tone], ['ゲンジ部長', '#8fb8e5', 8, '元気な']);
    assert.equal(th.retiredBosses[0].nickname, 'ヤマト部長');
    assert.equal(applyTheme(roster(), 'it', { seed: 'x' }).retiredBosses, undefined);
    fs.writeFileSync(path.join(dir, 'bucho-override.json'), JSON.stringify({ version: 1, floors: { [floorKeyOf(root)]: entry } }));
    const r = rosterFromFolder(root, roster());
    assert.equal(r.members.find((m) => m.type === 'bucho').nickname, 'ゲンジ部長');
    assert.equal(r.retiredBosses.length, 1);
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-root-'));
    assert.notEqual(rosterFromFolder(other, roster()).members.find((m) => m.type === 'bucho').nickname, 'ゲンジ部長');
    fs.rmSync(other, { recursive: true, force: true });
  } finally { configureBossOverride(null); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }); }
});

test('tools/set-bucho.mjs は上書きを書き、2回目は日時つきバックアップを取る。不正な値は書かない', () => {
  const dir = tmp();
  const tool = fileURLToPath(new URL('../tools/set-bucho.mjs', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [tool, '--floor', 'C:/架空/フロアB', '--data-dir', dir, ...a], { encoding: 'utf8' });
  try {
    assert.equal(run('--nickname', 'カズマ部長', '--color', '#e58f8f', '--voice', '3', '--tone', 'やさしい').status, 0);
    const f = path.join(dir, 'bucho-override.json');
    const cur = readOverrideFile(f).floors[floorKeyOf('C:/架空/フロアB')].current;
    assert.deepEqual(cur, { nickname: 'カズマ部長', color: '#e58f8f', voice: 3, tone: 'やさしい' });
    assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.bak-')).length, 0);
    assert.equal(run('--nickname', 'タケシ部長').status, 0);
    assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.bak-')).length, 1);
    assert.notEqual(run('--nickname', 'ヤマト部長', '--color', 'red').status, 0);
    assert.notEqual(run('--nickname', 'a/b').status, 0);
    assert.equal(readOverrideFile(f).floors[floorKeyOf('C:/架空/フロアB')].current.nickname, 'タケシ部長');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// CR2-7: 生の session_id を画面・保存へ送らない(同じ ID なら同じ印になる)
test('sessionKey は session_id そのものでなくハッシュで、同じ ID なら同じ値', () => {
  const raw = 'abcdef12-3456-7890-secret-session-id';
  const a = start('startup', { sid: raw }); const b = start('resume', { sid: raw }); const c = start('startup', { sid: raw + 'x' });
  assert.ok(a.sessionKey && !a.sessionKey.includes('secret') && !a.sessionKey.includes(raw.slice(0, 8)));
  assert.equal(a.sessionKey, b.sessionKey);
  assert.notEqual(a.sessionKey, c.sessionKey);
});
