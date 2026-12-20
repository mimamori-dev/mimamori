// run-all の実行順の決め方。重い群(実ブラウザを開く試験)は同時に heavyLimit 個まで、他は concurrency 個まで。
// 2コアの CI では Chrome が2つ動くとサーバーが飢えて時間切れになったため、重い群だけ直列にする(同時数の調整だけで、件数・制限時間・流し直しは変えない)。
// このフォルダ(tests/helpers)は試験として拾われない。
export const HEAVY_RE = /^tag-overlap-dom.*\.test\.mjs$/;
export const isHeavyFile = (file) => HEAVY_RE.test(String(file).split(/[\\/]/).pop());

// files を順に取り出して run(file) を流す。重い群が詰まっているときは、後ろの軽い試験を先に流して枠を遊ばせない。
export async function runScheduled(files, run, { concurrency = 2, heavyLimit = 1, isHeavy = isHeavyFile, stop = () => false } = {}) {
  const pending = [...files];
  let heavyRunning = 0;
  let wake = [];
  const acquire = async () => {
    for (;;) {
      if (!pending.length || stop()) return null;
      const i = pending.findIndex((f) => !isHeavy(f) || heavyRunning < heavyLimit);
      if (i >= 0) { const [f] = pending.splice(i, 1); if (isHeavy(f)) heavyRunning++; return f; }
      await new Promise((r) => wake.push(r));
    }
  };
  const release = (f) => { if (isHeavy(f)) heavyRunning--; const w = wake; wake = []; w.forEach((r) => r()); };
  const lane = async () => { for (let f; (f = await acquire()) !== null;) { try { await run(f); } finally { release(f); } } };
  await Promise.all(Array.from({ length: concurrency }, lane));
}
