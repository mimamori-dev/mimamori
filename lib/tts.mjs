// 読み上げ用の中継。VOICEVOX エンジン(任意)に、同一PC内(127.0.0.1)の HTTP で文を渡して wav を受け取る。
export const TTS_TEXT_MAX = 400;
export const TTS_BODY_MAX = 4 * 1024;
export const WAV_MAX = 20 * 1024 * 1024;

// 応答本文を上限つきで読む(超えたら中止して throw)
async function readLimited(res, max) {
  if (Number(res.headers.get('content-length')) > max) throw new Error('too large');
  const chunks = [];
  let n = 0;
  for await (const c of res.body) { n += c.length; if (n > max) throw new Error('too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
const DEFAULT_URL = 'http://127.0.0.1:50021';

const VOLUME_SCALE = 0.8;

export function createTts({ baseUrl = DEFAULT_URL, timeoutMs = 30_000, maxInflight = 2 } = {}) {
  const u = new URL(baseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error('VOICEVOX の宛先は同じPC(127.0.0.1)だけです');
  const base = u.origin;
  let inflight = 0;
  const SPEAKERS_MAX_BYTES = 1024 * 1024;
  return {
    // 話者の一覧(名前で選ぶ用)。{ name, styles:[{ name, id }] } の配列だけを返す(長さ・個数・id の範囲を絞る)。失敗は throw
    async speakers() {
      const res = await fetch(`${base}/speakers`, { signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)), redirect: 'error' });
      if (!res.ok) throw new Error(`speakers ${res.status}`);
      const raw = JSON.parse((await readLimited(res, SPEAKERS_MAX_BYTES)).toString('utf8'));
      if (!Array.isArray(raw)) throw new Error('speakers shape');
      const out = [];
      for (const sp of raw.slice(0, 200)) {
        const name = typeof sp?.name === 'string' ? sp.name.slice(0, 40) : '';
        const styles = (Array.isArray(sp?.styles) ? sp.styles : []).slice(0, 20)
          .filter((st) => typeof st?.name === 'string' && Number.isInteger(st?.id) && st.id >= 0 && st.id <= 9999)
          .map((st) => ({ name: st.name.slice(0, 40), id: st.id }));
        if (name && styles.length) out.push({ name, styles });
      }
      return out;
    },
    // 失敗(エンジン無し・応答なし・時間切れ)は throw。呼び出し側が 503 にする
    async synthesize(text, speaker) {
      if (inflight >= maxInflight) { const e = new Error('busy'); e.busy = true; throw e; }
      inflight++;
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const q = await fetch(`${base}/audio_query?speaker=${speaker}&text=${encodeURIComponent(text)}`, { method: 'POST', signal, redirect: 'error' });
        if (!q.ok) throw new Error(`audio_query ${q.status}`);
        let query = await q.text();
        // 音割れ対策: 声の大きさを少し下げて合成する(元が 1 でも 0.8 に。ほかの値は変えない。読めなければそのまま)
        try { const o = JSON.parse(query); if (o && typeof o === 'object') { o.volumeScale = Math.min(Number(o.volumeScale) || 1, VOLUME_SCALE); query = JSON.stringify(o); } } catch { /* そのまま */ }
        const w = await fetch(`${base}/synthesis?speaker=${speaker}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: query, signal, redirect: 'error' });
        if (!w.ok) throw new Error(`synthesis ${w.status}`);
        return await readLimited(w, WAV_MAX);
      } finally { inflight--; }
    },
  };
}
