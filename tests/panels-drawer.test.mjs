import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// SNSの欄が上の帯・赤い確認待ちの帯の裏に入り、見出しと「閉じる」が押せなくなった不具合の再発防止(CSSを静的に見る)
const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'panels.css'), 'utf8');
const rule = (sel) => {
  const line = css.split('\n').find((l) => l.startsWith(`${sel} {`));
  assert.ok(line, `${sel} の規則がある`);
  return line;
};

test('SNSの欄の上端は帯の高さ(--attn-h)の分だけ下げる', () => {
  assert.match(rule('.pn-sns-drawer'), /top:\s*calc\(var\(--gap\)\s*\+\s*var\(--attn-h,\s*0px\)\)/);
});

test('SNSの欄の見出しは縮まず、一覧が欄の中でスクロールする', () => {
  assert.match(rule('.pn-sns-top'), /flex:\s*none/);
  const list = rule('.pn-sns-drawer .pn-sns-list');
  assert.match(list, /min-height:\s*0/);
  assert.match(list, /overflow-y:\s*auto/);
});
