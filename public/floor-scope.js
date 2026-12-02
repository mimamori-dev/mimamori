// フロアの画面の「後片付け」の入れ物。フロアを出るとき、タイマー・rAF・window/document のイベント・EventSource を漏れなく捨てるために、
// 画面のモジュールが使う setInterval / setTimeout / requestAnimationFrame / window / document をこの入れ物経由に差し替える。
// 要素に付けたイベントは、フロアの DOM ごと捨てるので追跡しない(window・document・MediaQueryList・visualViewport だけ追跡する)。

export function createScope() {
  const timers = new Set();
  const intervals = new Set();
  const rafs = new Set();
  const listeners = []; // [target, type, fn, opts]
  const closers = new Set(); // dispose 時に呼ぶ関数
  let disposed = false;

  const on = (target, type, fn, opts) => {
    if (disposed || !target) return;
    target.addEventListener(type, fn, opts);
    listeners.push([target, type, fn, opts]);
  };

  // 追跡する EventTarget(window・document・MediaQueryList など)の代理。関数は元の対象に束縛して返す
  const wrap = (target) => {
    if (!target) return target;
    return new Proxy(target, {
      get(t, p) {
        if (p === 'addEventListener') return (type, fn, opts) => on(t, type, fn, opts);
        if (p === 'matchMedia') return (q) => wrap(t.matchMedia(q));
        const v = Reflect.get(t, p, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
      set(t, p, v) { t[p] = v; return true; },
    });
  };

  const scope = {
    on,
    wrap,
    get disposed() { return disposed; },
    setTimeout(fn, ms, ...a) {
      if (disposed) return 0;
      const id = globalThis.setTimeout(() => { timers.delete(id); fn(...a); }, ms);
      timers.add(id);
      return id;
    },
    setInterval(fn, ms, ...a) {
      if (disposed) return 0;
      const id = globalThis.setInterval(fn, ms, ...a);
      intervals.add(id);
      return id;
    },
    requestAnimationFrame(fn) {
      if (disposed) return 0;
      const id = globalThis.requestAnimationFrame((t) => { rafs.delete(id); fn(t); });
      rafs.add(id);
      return id;
    },
    /** dispose 時に呼ぶ後片付け(EventSource.close など)を登録する。戻り値はそのまま返す */
    onDispose(fn) { closers.add(fn); return fn; },
    /** EventSource を作り、dispose 時に close する */
    eventSource(url) {
      const es = new EventSource(url);
      closers.add(() => es.close());
      return es;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of timers) globalThis.clearTimeout(id);
      for (const id of intervals) globalThis.clearInterval(id);
      for (const id of rafs) globalThis.cancelAnimationFrame(id);
      timers.clear(); intervals.clear(); rafs.clear();
      for (const [t, type, fn, opts] of listeners.splice(0)) { try { t.removeEventListener(type, fn, opts); } catch { /* 無視 */ } }
      for (const f of closers) { try { f(); } catch { /* 無視 */ } }
      closers.clear();
    },
  };
  // 画面のモジュールの先頭で `const { window, document, setInterval, setTimeout, requestAnimationFrame } = scope.globals;` として使う
  scope.globals = {
    window: wrap(globalThis.window),
    document: wrap(globalThis.document),
    setInterval: scope.setInterval,
    setTimeout: scope.setTimeout,
    requestAnimationFrame: scope.requestAnimationFrame,
  };
  return scope;
}
