import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withRole } from '../public/role-label.js';

// office.js はブラウザ用で import できないので、labelOf 周りの関数だけ取り出して、DOM なしで確かめる
const js = readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const cut = (from, to) => { const a = js.indexOf(from); const b = js.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return js.slice(a, b); };
const make = (members, nicknames = {}) => {
  const src = [
    cut('const nickOf =', '// who は'),
    cut('const labelOf', '// 席の ID'),
    cut('function seatNick', 'const STATUS_WORD'),
  ].join('\n');
  return new Function('current', 'withRole', `${src}; return { labelOf, nickForRole };`)({ members, nicknames }, withRole);
};

test('labelOf: 愛称(役職名)で出す。愛称に役職名を含む・愛称なし・愛称=役職名は重ねない', () => {
  const { labelOf } = make([
    { seat: 'a', role: '実装担当', name: '実装担当', nickname: 'ノリさん', status: 'idle' },
    { seat: 'b', role: '部長', name: '部長', nickname: '部長ミナト', status: 'idle' },
    { seat: 'c', role: '検査担当', name: '検査担当', nickname: '検査担当', status: 'idle' },
  ]);
  assert.equal(labelOf('実装担当'), 'ノリさん（実装担当）');
  assert.equal(labelOf('部長'), '部長ミナト');
  assert.equal(labelOf('検査担当'), '検査担当');
  assert.equal(labelOf('名簿に無い担当'), '名簿に無い担当'); // 愛称が無い
  // 撮影モード相当: who が最初から愛称。名簿から役職を引く。重ねない場合は変わらない
  assert.equal(labelOf('ノリさん'), 'ノリさん（実装担当）');
  assert.equal(labelOf('部長ミナト'), '部長ミナト');
  assert.equal(labelOf('検査担当'), '検査担当');
});

test('通知欄・承認欄は labelOf を通し(名前+役職)、上の欄(案件ボード)は名前だけで title に全文を持つ', () => {
  assert.ok(js.includes('labelOf(r.who)'));
  assert.ok(!js.includes('labelOf(c.owner)')); // 上の欄は役職名を付けない(boardNameText)
  assert.ok(js.includes('boardNameText(nickForRole(c.owner)'));
  assert.ok(js.includes("labelOf(String(r.who ?? ''))"));
  assert.ok(!/el\('span', '(who|ac-who)', nickForRole/.test(js));
  assert.equal((js.match(/\.title = lb;/g) ?? []).length, 2);
  assert.ok(js.includes('li.title = roleTitleOf(c.owner, cl)')); // 上の欄の名前に乗せると役職名(ふだんは名前だけ)
});

test('長い名前は1行で省略する(名前の部分だけ。スマホ幅で上限)', () => {
  const rule = (sel) => { const m = css.match(new RegExp(`^${sel.replace(/[.#]/g, '\\$&')} \\{[^}]*\\}`, "m")); assert.ok(m, sel); return m[0]; };
  for (const sel of ['#feed-list .who .nm', '.ac-who']) {
    const r = rule(sel);
    assert.ok(/overflow: hidden/.test(r) && /text-overflow: ellipsis/.test(r) && /white-space: nowrap/.test(r), sel);
  }
  assert.ok(/^\.card\.nm \.t \{[^}]*text-overflow: ellipsis[^}]*white-space: nowrap/m.test(css));
  assert.ok(/@media \(max-width: 760px\) \{ #feed-list \.who \{ max-width/.test(css));
});

test('活動ログ(.ac-who)も labelOf を通し、愛称(撮影モード相当)でも役職を引く。実在名は増やさない', () => {
  assert.ok(js.includes("el('span', 'ac-who', lb)"));
  const { labelOf } = make([{ seat: 'a', role: '実装担当', name: '実装担当', nickname: 'ミユさん', status: 'idle' }]);
  assert.equal(labelOf('ミユさん'), 'ミユさん（実装担当）');
  assert.equal(labelOf('C:/Users/x/work'), 'C:/Users/x/work'); // 名簿に無い値は足しも変換もしない
});

test('labelOf: 役職の末尾の「(担当)」は重ねない', () => {
  const { labelOf } = make([{ seat: 'a', role: '動作確認班(担当)', name: '動作確認班(担当)', nickname: 'ミオ', status: 'idle' }]);
  assert.equal(labelOf('ミオ'), 'ミオ（動作確認班）');
});
