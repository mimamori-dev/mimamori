// 名札の重なり・はみ出し(DOM): PC1920。共通部分は helpers/tag-dom-harness.mjs。ポートは既定 4405(TAG_DOM_PORT で変更)。
import { test } from 'node:test';
import { chrome, CASES, runTagDom } from './helpers/tag-dom-harness.mjs';

test('名札の重なり・はみ出し: 作業中の人数 × PC1920(DOM)', { skip: !chrome && 'Chrome が無い' }, async (t) => {
  await runTagDom(t, [CASES.PC1920], 4405);
});
