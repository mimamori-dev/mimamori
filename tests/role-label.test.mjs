// 札の1行目「名前（担当）」・吹き出し「名前（担当）に依頼」・名簿に無い担当の種類名・上の欄は名前だけ・標準表示(伏せ字)で担当名が出ても問題ないこと。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyEvent, snapshot as snapshotAny } from '../lib/state.mjs';
import { publicSnapshot, createViewPolicy } from '../lib/public-view.mjs';
import { tagHead, shortRole, extTypeOf, whoWithRole, ROLE_SHOW_MAX } from '../public/role-label.js';
import { installFakeDate } from './fake-clock.mjs';
installFakeDate();
const snapshot = (s, o = {}) => snapshotAny(s, Date.now(), { local: true, ...o });
const roster = JSON.parse(readFileSync(new URL('../roster.json', import.meta.url), 'utf8'));
let t = 5000;
const ev = (kind, o = {}) => ({ ts: ++t, kind, agentId: null, agentType: null, text: '', transcriptPath: null, agentTranscriptPath: null, ...o });
const delegate = (type) => ev('delegate', { text: `${type}に依頼します`, title: '依頼', targetType: type });
const seatOf = (s, id) => snapshot(s).members.find((m) => m.seat === id);

test('札の1行目: 名簿に担当がある席は「名前（担当）」(全角の括弧)', () => {
  assert.deepEqual(tagHead({ nickname: 'レン2くん', role: '実装担当' }, 'レン2くん'), { name: 'レン2くん', nameOnly: 'レン2くん', times: '', role: '（実装担当）', title: 'レン2くん（実装担当）' });
  assert.equal(tagHead({ role: '環境影響チェック担当', count: 2 }, 'トウマさん').name, 'トウマさん ×2');
});

test('長い担当名は「…」で切り、名前は切らない。全文は title に残る', () => {
  const long = 'とても長い名前の専門分野レビュー担当';
  const h = tagHead({ role: long.slice(0, 9) + '…', roleFull: long }, 'カエデさん');
  assert.ok([...h.role].length <= ROLE_SHOW_MAX + 2, h.role); // 括弧2つ分
  assert.equal(h.name, 'カエデさん');
  assert.ok(h.title.includes(long));
  const r = shortRole('あ'.repeat(30));
  assert.equal([...r].length, ROLE_SHOW_MAX);
  assert.ok(r.endsWith('…'));
});

test('名簿に担当が無い席: 種類名だけ短く出し、内部の番号(agent-xxxx)は出さない', () => {
  assert.equal(extTypeOf('Explore'), 'Explore');
  assert.equal(extTypeOf('agent-3f9a1c7d2b'), '');
  assert.equal(extTypeOf('3f9a1c7d2b44'), '');
  assert.equal(extTypeOf('パス/../x'), '');
  assert.equal(tagHead({ role: 'agent-3f9a1c7d2b' }, 'ミナトくん').role, '');
  assert.equal(tagHead({ role: '万能担当', extType: 'Explore' }, 'ナナくん').role, '（Explore）');
});

test('担当が名前と同じ・名前の一部(部長)のときは括弧を付けない', () => {
  assert.equal(tagHead({ role: '部長' }, 'ムサシ部長').role, '');
  assert.equal(tagHead({ role: 'ミナトくん' }, 'ミナトくん').role, '');
  assert.equal(tagHead({ role: '' }, 'ミナトくん').role, '');
  assert.equal(tagHead({ role: '担当' }, 'ミナトくん').role, ''); // 標準表示で伏せられた汎用の「担当」は出さない
});

test('吹き出し「名前（担当）に依頼」: 名簿にある担当', () => {
  const s = createState(roster);
  applyEvent(s, delegate('report-writer'));
  assert.equal(seatOf(s, 'bucho').bubble, '「ミナトくん（レポート作成担当）に依頼」');
  assert.equal(whoWithRole('カエデさん', 'レポート作成担当'), 'カエデさん（レポート作成担当）');
});

test('名簿に無い種類は、席に種類名(extType)が付き、終わると消える。吹き出しにも種類名', () => {
  const s = createState(roster);
  applyEvent(s, delegate('Custom-Helper'));
  applyEvent(s, ev('subagent_start', { agentId: 'a1', agentType: 'Custom-Helper', text: '始めます' }));
  const m = snapshot(s).members.find((x) => x.extType === 'Custom-Helper');
  assert.ok(m, '名簿に無い種類の席に extType が付く');
  assert.match(seatOf(s, 'bucho').bubble, /^「.+（Custom-Helper）に依頼」$/);
  applyEvent(s, ev('subagent_done', { agentId: 'a1', agentType: 'Custom-Helper', text: '終わり' }));
  assert.equal(snapshot(s).members.some((x) => x.extType), false);
});

test('名簿に無い種類の名前が内部の番号のときは、種類名を出さない(括弧なし・番号も出ない)', () => {
  const s = createState(roster);
  applyEvent(s, delegate('agent-3f9a1c7d2b'));
  assert.equal(snapshot(s).members.some((x) => x.extType), false);
  assert.doesNotMatch(seatOf(s, 'bucho').bubble, /agent-3f9a/);
});

test('上の欄(案件ボード)は名前だけのまま: board の owner に括弧(担当)は付かない', () => {
  const s = createState(roster);
  applyEvent(s, delegate('report-writer'));
  const owners = snapshot(s).board.map((c) => c.owner);
  assert.ok(owners.length > 0);
  for (const o of owners) assert.doesNotMatch(String(o), /[（(]/);
});

test('標準表示(伏せ字): 名簿の担当名は出る。名簿に無い独自の種類名(extType)は出さない(独自の名前が漏れないように)', () => {
  const policy = createViewPolicy({ rosters: [roster] });
  const s = createState(roster);
  applyEvent(s, delegate('Custom-Helper'));
  applyEvent(s, ev('subagent_start', { agentId: 'a1', agentType: 'Custom-Helper', text: '始めます' }));
  applyEvent(s, delegate('taro-secret-agent'));
  applyEvent(s, ev('subagent_start', { agentId: 'a2', agentType: 'taro-secret-agent', text: '始めます' }));
  const pub = publicSnapshot(snapshot(s, { local: false }), policy);
  const text = JSON.stringify(pub);
  assert.equal(pub.members.some((m) => m.extType), false);
  assert.doesNotMatch(text, /taro-secret/);
  assert.ok(pub.members.some((m) => m.role === 'レポート作成担当'));
});
