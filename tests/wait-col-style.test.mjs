// 上の欄(待機など)の名前が上下に潰れない(0.3.5)。CSS の規則を読んで、縮め方の規則が無いことを調べる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// 単純な「セレクタ { 宣言 }」だけを拾う(@media の中身も含めて、波括弧1段の規則)
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const decl = (body, prop) => { const m = body.match(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`)); return m ? m[1].trim() : null; };
const forSel = (re) => rules.filter((r) => r.sel.split(',').some((s) => re.test(s.trim())));

test('待機の名前チップ(.chip)は、縮み・高さの固定・小さい文字の規則を持たない', () => {
  for (const r of forSel(/(^|\s)\.chip$/)) {
    const fs = decl(r.body, 'font-size'); if (fs) assert.ok(parseFloat(fs) >= 12, `.chip の font-size ${fs}`);
    const lh = decl(r.body, 'line-height'); if (lh) assert.ok(parseFloat(lh) >= 1.2, `.chip の line-height ${lh}`);
    for (const p of ['height', 'max-height', 'min-height', 'zoom']) assert.equal(decl(r.body, p), null, `.chip に ${p}`);
    assert.ok(!/scale|transform/.test(r.body), '.chip を拡大縮小しない');
  }
});

test('欄の一覧の項目(.col ul > li)は flex: none で、overflow:hidden の名前チップが縮まない', () => {
  const r = forSel(/^\.col ul > li$/);
  assert.ok(r.length >= 1, '.col ul > li の規則がある');
  assert.ok(r.some((x) => /^none$|^0 0 auto$/.test(decl(x.body, 'flex') ?? '')), 'flex: none');
  assert.ok(r.every((x) => !/shrink\s*:\s*[1-9]/.test(x.body)));
});

test('欄の一覧(.col ul)は縮めずスクロールする(overflow-y:auto)', () => {
  const r = forSel(/^\.col ul$/);
  assert.ok(r.some((x) => decl(x.body, 'overflow-y') === 'auto'));
});

test('欄の中の文字は、どの欄も12px以上(待機だけ小さくしない)', () => {
  for (const r of rules.filter((x) => /\.col(\[| |$)/.test(x.sel) && !/\bh2\b/.test(x.sel))) {
    const fs = decl(r.body, 'font-size');
    if (fs && /px$/.test(fs)) assert.ok(parseFloat(fs) >= 12, `${r.sel} font-size ${fs}`);
  }
});
