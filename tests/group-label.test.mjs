// 同じ担当が同時に何人も動いているとき: 札は1枚に(名前（担当）×N・進み具合はいちばん遅い人)、同じ吹き出しは1枚に(×N)、通知の担当は二重に出ない。
// 画面(office.js)の部品は role-label.js の純粋な関数。状態は本物の state.mjs(架空の名簿・時計)で作る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyEvent, snapshot as snapshotAny } from '../lib/state.mjs';
import { tagHead, withRole, cleanRole, groupWorking, mergeSameBubbles, capByPriority, OVERLAY_MAX } from '../public/role-label.js';
import { installFakeDate } from './fake-clock.mjs';
installFakeDate();
const snapshot = (s, o = {}) => snapshotAny(s, Date.now(), { local: true, ...o });
const roster = JSON.parse(readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
let t = 9000;
const ev = (kind, o = {}) => ({ ts: ++t, kind, agentId: null, agentType: null, text: '', transcriptPath: null, agentTranscriptPath: null, ...o });
const five = () => {
  const s = createState(roster);
  applyEvent(s, ev('prompt', { text: '実装して' }));
  for (let i = 0; i < 5; i++) {
    applyEvent(s, ev('delegate', { text: '実装担当に依頼します', title: '依頼', targetType: 'implementer' }));
    applyEvent(s, ev('subagent_start', { agentId: `a${i}`, agentType: 'implementer', text: '始めます' }));
  }
  return s;
};
const working = (m) => m.status === 'working';

test('実装担当が5人同時: 5席とも同じ名前・同じ担当 → 札は先頭の1枚(5人分)にまとまる', () => {
  const ms = snapshot(five()).members;
  const impl = ms.filter((m) => m.role === '実装担当' && working(m));
  assert.equal(impl.length, 5);
  assert.equal(new Set(impl.map((m) => m.nickname)).size, 1);
  const g = groupWorking(ms, working);
  assert.equal(g.size, 5);
  assert.equal([...g.values()].filter((x) => x.leader).length, 1);
  const lead = impl.find((m) => g.get(m.seat).leader);
  assert.equal(g.get(lead.seat).total, 5);
  const h = tagHead({ ...lead, count: 5 }, lead.nickname);
  assert.equal(h.nameOnly, lead.nickname); // 名前は欠けない
  assert.equal(h.role, '（実装担当）');
  assert.equal(h.times, '×5');
  assert.equal(`${h.nameOnly}${h.role}${h.times}`, `${lead.nickname}（実装担当）×5`);
  assert.equal(groupWorking(ms, working, () => false).size, 0); // 画面に出せない席は数えない
});

test('部長はまとめない。1人だけ・名前か担当が違う人はまとめない。待機の席は数えない', () => {
  const mk = (seat, nickname, role, status, extra = {}) => ({ seat, nickname, role, status, count: 1, ...extra });
  const ms = [mk('bucho', 'ムサシ部長', '部長', 'working'), mk('bucho2', 'ムサシ部長', '部長', 'working'), mk('a', 'ハルトくん', '実装担当', 'working'), mk('b', 'ハルトくん', 'レビュー担当', 'working'), mk('c', 'ソラくん', '実装担当', 'working'), mk('d', 'ハルトくん', '実装担当', 'idle')];
  assert.equal(groupWorking(ms, working).size, 0);
});

test('まとめた札の進み具合は「いちばん遅い人」。%を持つ人がいなければ先頭の人', () => {
  const mk = (seat, pct) => ({ seat, nickname: 'ハルトくん', role: '実装担当', status: 'working', count: 1, ...(pct == null ? {} : { progress: { percent: pct } }) });
  const g = groupWorking([mk('a', 80), mk('b', 20), mk('c', 55), mk('d', null)], working);
  assert.equal(g.get('a').slow.seat, 'b');
  assert.equal(g.get('a').leader, true);
  assert.equal(g.get('b').leader, false);
  const g2 = groupWorking([mk('a', null), mk('b', null)], working);
  assert.equal(g2.get('a').slow.seat, 'a');
  assert.equal(g2.get('a').total, 2);
});

test('同じ席に重ねて座る(count)も人数に数える', () => {
  const ms = [{ seat: 'a', nickname: 'ハルトくん', role: '実装担当', status: 'working', count: 3 }, { seat: 'b', nickname: 'ハルトくん', role: '実装担当', status: 'working', count: 2 }];
  assert.equal(groupWorking(ms, working).get('a').total, 5);
});

test('レビュー中の吹き出し5枚 → 先頭の1枚「…を確認中 ×5」に。部長・種類違い・1枚だけはそのまま', () => {
  const text = '変更を確認中『実装担当の作業』';
  const items = [{ seat: 'bucho', kind: 'review', text }, ...['a', 'b', 'c', 'd', 'e'].map((seat) => ({ seat, kind: 'review', text })), { seat: 'f', kind: 'review', text: '別を確認中' }, { seat: 'g', kind: 'working', text: 'x' }, { seat: 'h', kind: 'working', text: 'x' }];
  mergeSameBubbles(items, ['review', 'waiting']);
  assert.equal(items[0].text, text); // 部長はそのまま
  assert.equal(items[1].text, `${text} ×5`);
  for (const i of items.slice(2, 6)) assert.equal(i.kind, null);
  assert.equal(items[6].kind, 'review'); assert.equal(items[6].text, '別を確認中');
  assert.equal(items.filter((i) => i.kind === 'working').length, 2); // 対象外の種類はそのまま
  assert.equal(items.filter((i) => i.kind === 'review').length, 3); // 部長1・まとめ1・別の文1
  mergeSameBubbles(items, ['review']); // 2回通しても ×5 が増えない
  assert.equal(items[1].text, `${text} ×5`);
});

test('通知の「名前（担当）」: 担当が二重・三重に付かない。何度通しても同じ', () => {
  assert.equal(withRole('ハルトくん', '実装担当'), 'ハルトくん（実装担当）');
  assert.equal(withRole('ハルトくん（実装担当）', '実装担当'), 'ハルトくん（実装担当）');
  assert.equal(withRole('ハルトくん（実装担当）', '担当'), 'ハルトくん（実装担当）');
  assert.equal(withRole('ハルトくん（実装担当）（担当）', '実装担当'), 'ハルトくん（実装担当）');
  assert.equal(withRole('ハルトくん', '実装担当（担当）'), 'ハルトくん（実装担当）');
  assert.equal(withRole('ハルトくん(実装担当)', '実装担当'), 'ハルトくん（実装担当）');
  assert.equal(withRole('ムサシ部長', '部長'), 'ムサシ部長');
  assert.equal(withRole('ハルトくん', ''), 'ハルトくん');
  assert.equal(withRole('担当1', '担当'), '担当1');
  const once = withRole('ハルトくん', '実装担当');
  assert.equal(withRole(once, '実装担当'), once);
  assert.equal(cleanRole('実装担当（担当）（担当）'), '実装担当');
});

test('office.js・exchange.js が上の部品でまとめている(札・進み具合・吹き出し・通知・押したときの一覧)', () => {
  const js = readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  const ex = readFileSync(new URL('../public/exchange.js', import.meta.url), 'utf8');
  assert.ok(js.includes('groupWorking(current.members'));
  assert.ok(js.includes('g?.leader ? g.slow : m')); // 進み具合はいちばん遅い人
  assert.ok(js.includes('mergeSameBubbles('));
  assert.ok(js.includes('withRole(seatNick(m), seatRole(m))'));
  assert.ok(js.includes('a.tagObj.visible = a.onRoster !== false && !a.tagMerged'));
  assert.ok(ex.includes('groupWorking(snap?.members'));
  assert.ok(ex.includes('xp-grp-b'));
});

test('上限: 札・吹き出しは6枚まで。部長は必ず残し、ほかは新しい順。上限以内なら何も隠さない', () => {
  assert.equal(OVERLAY_MAX, 6);
  const mk = (n, f) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, prio: 1, at: i, ...f?.(i) }));
  assert.equal(capByPriority(mk(6), 6).size, 0);
  const h = capByPriority([{ id: 'bucho', prio: 9, at: 0 }, ...mk(8)], 6);
  assert.equal(h.size, 3); // 9枚 → 6枚
  assert.equal(h.has('bucho'), false);
  assert.deepEqual([...h].sort(), ['s0', 's1', 's2']); // 古いほうから隠す(新しい s3〜s7 が残る)
  const w = capByPriority([...mk(8), { id: 'wait', prio: 3, at: -5 }], 6); // 確認待ちは古くても残る
  assert.equal(w.has('wait'), false);
  assert.equal(w.size, 3);
});

test('今の画面と同じ混み方(実装担当6人+同じレビュー5枚+ほかの種類7つ以上): 札は6枚まで・全員が一覧に残る・名前は欠けない', () => {
  const s = createState(roster);
  applyEvent(s, ev('prompt', { text: '実装して' }));
  const types = [...Array(6).fill('implementer'), ...Array(5).fill('qa-tester'), 'report-writer', 'video-producer', 'numbers-checker', 'domain-reviewer', 'cost-auditor', 'privacy-checker', 'access-auditor'];
  types.forEach((type, i) => {
    applyEvent(s, ev('delegate', { text: `${type}に依頼します`, title: `作業${i}`, targetType: type }));
    applyEvent(s, ev('subagent_start', { agentId: `m${i}`, agentType: type, text: '始めます' }));
  });
  const ms = snapshot(s).members;
  const g = groupWorking(ms, working);
  const units = ms.filter((m) => working(m) && g.get(m.seat)?.leader !== false);
  const kinds = new Set(units.map((m) => `${m.nickname}|${m.role}`));
  assert.ok(kinds.size >= 7, `札になる種類が7つ以上(${kinds.size})`);
  const hidden = capByPriority(units.map((m) => ({ id: m.seat, prio: m.seat === 'bucho' ? 9 : 1, at: -(m.workedMin ?? 0) })), OVERLAY_MAX);
  assert.equal(units.length - hidden.size, 6); // 出る札は6枚
  assert.equal(hidden.has('bucho'), false);
  // 出さない札も、まとめ札の人数は欠けない(実装担当は6人)
  const impl = ms.filter((m) => m.role === '実装担当' && working(m));
  assert.equal(impl.length, 6);
  assert.equal(g.get(impl[0].seat).total, 6);
  // 出た札・出さない札の全員が一覧に入る(押すと全員が見られる)
  const listed = units.map((m) => m.seat);
  assert.equal(new Set(listed).size, units.length);
  for (const m of ms.filter(working)) assert.ok(g.has(m.seat) ? g.get(m.seat).members.some((x) => listed.includes(x.seat)) : listed.includes(m.seat), `${m.seat} が一覧にない`);
  // 札の名前は欠けない
  for (const m of units) assert.equal(tagHead(m, m.nickname).nameOnly, m.nickname);
});

test('office.js・exchange.js: 上限・「ほか N 件」・一覧', () => {
  const js = readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  const ex = readFileSync(new URL('../public/exchange.js', import.meta.url), 'utf8');
  assert.ok(js.includes('capByPriority(tagUnits'));
  assert.ok(js.includes('capByPriority(cand'));
  assert.ok(js.includes('!a.tagMerged && !a.tagCapped'));
  assert.ok(js.includes('mimamori:overflow-click'));
  assert.ok(ex.includes('mimamori:overflow-click') && ex.includes('renderListPanel'));
});
