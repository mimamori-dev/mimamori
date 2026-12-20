// 名札の DOM 試験用の描画間引き(rafThrottleScript)の単体試験。ブラウザは使わない。
// 試験ページでだけ requestAnimationFrame を間引き、混雑した環境(CI の2コア)でソフトウェア3D描画が CPU を食い切らないようにする仕組みが効いていることを確かめる。
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { rafThrottleScript, TAG_DOM_RAF_FPS } from './helpers/tag-dom-harness.mjs';

// 60fps 相当(16ms ごと)で rAF を呼ぶ偽の window の上で、注入スクリプトを動かして1秒間の呼び出し回数を数える
function countFrames(script, ms) {
  return new Promise((resolve) => {
    const win = {
      requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 16),
      cancelAnimationFrame: (id) => clearTimeout(id),
    };
    const ctx = vm.createContext({ window: win, setTimeout, clearTimeout, performance });
    if (script) vm.runInContext(script, ctx);
    let n = 0, stop = false; // 終わったら再呼び出しをやめる(止めないとプロセスが終わらない)
    const loop = () => { if (stop) return; n++; win.requestAnimationFrame(loop); };
    win.requestAnimationFrame(loop);
    setTimeout(() => { stop = true; resolve({ n, win }); }, ms);
  });
}

test('描画の間引き: 注入しなければ約60fps、注入すると上限(TAG_DOM_RAF_FPS)以下に減る', async () => {
  assert.ok(Number.isFinite(TAG_DOM_RAF_FPS) && TAG_DOM_RAF_FPS >= 5 && TAG_DOM_RAF_FPS <= 20, '間引き後でも名札の安定判定(1.5秒)が働く程度の頻度');
  const base = await countFrames('', 1000);
  const thr = await countFrames(rafThrottleScript(TAG_DOM_RAF_FPS), 1000);
  assert.ok(base.n > 30, `間引き前は多く呼ばれる(${base.n})`);
  assert.ok(thr.n <= TAG_DOM_RAF_FPS + 2, `間引き後は ${TAG_DOM_RAF_FPS}fps 以下(${thr.n})`);
  assert.ok(thr.n >= 3, `止まってはいない(${thr.n})`);
  assert.equal(thr.win.__rafThrottled, TAG_DOM_RAF_FPS, '間引き済みの目印が付く(本物のブラウザ側の確認に使う)');
});
