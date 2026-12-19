import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 指示の待ち受けが動いている間は、部長は手が空いていても席にいる(オフィスを開いている間はずっといる)
const src = fs.readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');

test('待ち受け中の部長は、待機でも席にいて、名札・吹き出し・待機の並びに出る', () => {
  assert.match(src, /const buchoStandby = \(m, st\) => m\.seat === 'bucho' && st === 'idle' && ibInfo\?\.listening === true;/);
  assert.match(src, /a\.standby = buchoStandby\(m, st\);/);
  assert.match(src, /tg\.toggle\('is-idle', st === 'idle' && !a\.standby\);/);
  assert.match(src, /else if \(a\.standby\) \{ kind = 'quiet'; text = '指示を待っています'; \}/);
  assert.match(src, /const on = \(st !== 'idle' \|\| a\.standby === true\) && st !== 'done'/);
  assert.match(src, /if \(shownStatus\(m\) !== 'idle' \|\| buchoStandby\(m, 'idle'\)\) continue;/);
});
