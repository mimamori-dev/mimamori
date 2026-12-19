// 名札の重なり・はみ出し(DOM): 撮影モード1600x900。共通部分は helpers/tag-dom-harness.mjs。ポートは既定 4411(TAG_DOM_PORT で変更)。
import { test } from 'node:test';
import { chrome, CASES, runTagDom } from './helpers/tag-dom-harness.mjs';

test('名札の重なり・はみ出し: 作業中の人数 × 撮影モード1600x900(DOM)', { skip: !chrome && 'Chrome が無い' }, async (t) => {
  await runTagDom(t, [CASES.SHOOT1600x900], 4411);
});
