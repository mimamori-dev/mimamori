// ブラウザの声の選び方(ブラウザ・node 両用の純粋関数)。
// 読み上げる文を提供元のサーバーへ送らないよう、PC の中の声(localService が true)の日本語だけを使う。
// localService が未定義の環境は、PC の中の声と確かめられないので使わない。インターネットの声は一覧にも出さない。
const isJa = (v) => !!v && typeof v.lang === 'string' && /^ja/i.test(v.lang) && typeof v.name === 'string';
const isLocalJa = (v) => isJa(v) && v.localService === true;
/** インターネットの声(localService が false と分かっているもの。未定義は含めない) */
export const isOnlineJa = (v) => isJa(v) && v.localService === false;

/**
 * インターネットの声を使ってよいか。本人が確認の文に「はい」と答えて保存した(consent)うえで、自分用の表示(own)のときだけ。
 * 撮影モード・スマホ(遠隔)は own が false なので、保存があっても使わない。
 */
export function onlineAllowed({ consent, own }) { return consent === true && own === true; }

/**
 * 自分用の画面か。Cookie だけでは、スマホ(遠隔)・撮影モードでも true になりうるので、サーバーが渡した snapshot も見る。
 * snapshot がまだ無い間は false(安全側)。遠隔(inbox.canSend が false)と、PC 用の本文(talk)を含まない snapshot も false。
 */
export function ownScreen({ cookieOwn, snap }) {
  return cookieOwn === true && !!snap && snap.inbox?.canSend !== false && Array.isArray(snap.talk);
}

/** 設定の一覧に出す声(既定は PC の中の日本語の声だけ。online が true のときだけ、インターネットの日本語の声も。名前順・同じ名前+lang は1つ) */
export function localJaVoices(voices, { online = false } = {}) {
  if (!Array.isArray(voices)) return [];
  const seen = new Set();
  return voices.filter((v) => isLocalJa(v) || (online && isOnlineJa(v))).filter((v) => { const k = voiceKey(v); if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

export function pickLocalJaVoice(voices) {
  return localJaVoices(voices)[0] ?? null;
}

/** 保存する印(名前と lang) */
export function voiceKey(v) { return `${v?.name ?? ''}|${v?.lang ?? ''}`; }
export function parseSaved(raw) {
  try { const o = typeof raw === 'string' ? JSON.parse(raw) : raw; return o && typeof o.name === 'string' && o.name && typeof o.lang === 'string' ? { name: o.name, lang: o.lang } : null; } catch { return null; }
}

export const VOICE_NOTES = {
  loading: '声の一覧を読み込んでいます…',
  none: 'この PC の中の日本語の声が見つかりません。ブラウザの声では読み上げません(文を外へ送らないため)。VOICEVOX を使うと読み上げられます',
  missing: '選んだ声がこのブラウザに無いため、ふだんの声で読み上げています',
  ok: '',
};

/**
 * 使う声を決める。
 * voices: getVoices() の結果。loaded: 一覧の読み込みが終わった(または待ちの上限に来た)か。saved: 保存した { name, lang } か null。
 * status: loading(空で、まだ待てる)/ none(読み込み後も使える声が無い)/ missing(選んだ声が無く、ふだんの声に替えた)/ ok
 */
export function resolveVoice(voices, saved, loaded = true, { online = false } = {}) {
  const list = localJaVoices(voices, { online });
  if (!list.length) return { status: loaded || (Array.isArray(voices) && voices.length) ? 'none' : 'loading', voice: null, list };
  const dflt = list.find((v) => v.localService === true) ?? list[0]; // ふだんの声は PC の中の声を先にする
  const want = parseSaved(saved);
  if (!want) return { status: 'ok', voice: dflt, list };
  const hit = list.find((v) => v.name === want.name && v.lang === want.lang);
  return hit ? { status: 'ok', voice: hit, list } : { status: 'missing', voice: dflt, list };
}

/**
 * 声の一覧が読み込まれるのを待つ(voiceschanged か、上限の時間まで)。getVoices が空なら待つ。
 * ss は speechSynthesis 互換(getVoices・addEventListener・removeEventListener)。timers は { setTimeout, clearTimeout }。
 */
export function waitVoices(ss, { timeoutMs = 3000, timers = { setTimeout, clearTimeout } } = {}) {
  return new Promise((resolve) => {
    const get = () => { try { return Array.from(ss?.getVoices?.() ?? []); } catch { return []; } };
    const first = get();
    if (first.length || !ss?.addEventListener) return resolve({ voices: first, loaded: first.length > 0 });
    let t = null;
    const fin = (loaded) => { try { ss.removeEventListener('voiceschanged', on); } catch { /* 無視 */ } if (t !== null) timers.clearTimeout(t); resolve({ voices: get(), loaded }); };
    const on = () => { if (get().length) fin(true); };
    ss.addEventListener('voiceschanged', on);
    t = timers.setTimeout(() => fin(false), timeoutMs);
  });
}
