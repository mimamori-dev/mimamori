// 読み上げのオン・オフはビル全体で1つ(ブラウザの localStorage)。ページを開き直した直後は、ブラウザの自動再生の決まりで
// 「画面を1回押す」までは音を出せないことがある。そのときだけ、再開の案内を出す(音を出せるときは何も出さない)。
export const RESUME_NOTICE = '画面のどこかを押すと、読み上げを再開します';
export const KEY_TTS_ON = 'mimamori.tts.on';

// 音を出してよいか。ページ内で1度でも操作があれば出せる。操作が無くても、ブラウザが自動再生を許していれば
// (AudioContext がすぐ running になる)出せる。確かめる手段が無い環境は「出せる」とみなして案内を出さない
export function soundAllowed(win) {
  try {
    const ua = win?.navigator?.userActivation;
    if (!ua || ua.hasBeenActive === true) return true;
    const Ctx = win.AudioContext ?? win.webkitAudioContext;
    if (typeof Ctx !== 'function') return false;
    const ctx = new Ctx();
    const ok = ctx.state === 'running';
    try { void ctx.close?.(); } catch { /* 無視 */ }
    return ok;
  } catch { return true; }
}
