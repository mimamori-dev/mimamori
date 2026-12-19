// 名札の重なり・はみ出し(DOM): 撮影モード1280。共通部分は helpers/tag-dom-harness.mjs。ポートは既定 4407(TAG_DOM_PORT で変更)。
import { test } from 'node:test';
import { chrome, CASES, runTagDom } from './helpers/tag-dom-harness.mjs';

test('名札の重なり・はみ出し: 作業中の人数 × 撮影モード1280(DOM)', { skip: !chrome && 'Chrome が無い' }, async (t) => {
  await runTagDom(t, [CASES.SHOOT1280], 4407);
});
