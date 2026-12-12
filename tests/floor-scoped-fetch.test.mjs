import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 0.3.5: フロアの画面から送る操作は、見ているフロアの鍵(?floor=)を付ける。付けないと既定のフロアへ届く
const here = path.dirname(fileURLToPath(import.meta.url));
const pub = (n) => fs.readFileSync(path.join(here, '..', 'public', n), 'utf8');

test('office.js: 指示・判断・回答・コマンド・フォルダ操作は fp() で鍵を付けて送る', () => {
  const s = pub('office.js');
  assert.match(s, /const fp = \(p\) => \(key \? `\$\{p\}\$\{p\.includes\('\?'\) \? '&' : '\?'\}floor=\$\{encodeURIComponent\(key\)\}` : p\)/);
  for (const p of ["'/instruction'", "'/answer'", "'/answer-read'", "'/command'", "'/commands'", "'/project-root'"]) assert.ok(s.includes(`fetch(fp(${p})`), p);
  assert.ok(s.includes('fetch(fp(path), { method'), 'dcPost');
  assert.match(s, /fetch\(fp\(byRef \? `\/tree\?ref=/);
  assert.match(s, /fetch\(fp\(byRef \? `\/browse\?ref=/);
});

test('panels.js: 成果物の操作も、いまのフロアの鍵を付ける', () => {
  assert.match(pub('panels.js'), /floor=\$\{encodeURIComponent\(fk\)\}/);
});
