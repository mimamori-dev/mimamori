import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fmtK } from '../public/fmt-tokens.js';
test('トークン数: 1000k 以上は M(小数1桁)。それ未満は今までどおり', () => {
  assert.equal(fmtK(223291000), '223.3M');
  assert.equal(fmtK(1000000), '1.0M');
  assert.equal(fmtK(999999), '1.0M');
  assert.equal(fmtK(223291), '223k');
  assert.equal(fmtK(12345), '12.3k');
  assert.ok(fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8').includes("from './fmt-tokens.js'"));
});
