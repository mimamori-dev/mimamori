// 部長の発言の読み上げ(任意機能・既定OFF)。
// ONにしたあとに画面へ新しく出た発言だけを、順番待ち(最大3件)で読む。声は VOICEVOX(あれば)→ブラウザの PC の中の日本語の声→無音の順。
// すべての失敗は握りつぶし、画面は壊さない。スマホ(遠隔)は VOICEVOX の中継を使わず、ブラウザの音声合成だけ。
import { speechText } from './speech-text.js';
import { resolveVoice, waitVoices, voiceKey, parseSaved, VOICE_NOTES, onlineAllowed, isOnlineJa, ownScreen } from './speech-voice.js';
import { isOwnView } from './exchange-view.js';
import { soundAllowed, RESUME_NOTICE } from './speech-resume.js';
import { FALLBACK_NOTICE, fallbackVisible, cleanSeat, voicePool, speakerForSeat } from './speech-seat.js';
// 読み上げの直前にも伏せ字をかける(サーバーの出口で伏せ済みだが、読み上げは声に出るので二重に守る)。サーバーと同じ実装を配信している
import { redactText, clipRedacted } from '/shared/redact.mjs';

// フロアに入るたびに呼ぶ。接続は floor.js が張るフロアのストリーム(mimamori:snapshot)を使い、dispose で読み上げも止める
export function mountSpeech(scope) {
const { window, document, setInterval, setTimeout, requestAnimationFrame } = scope.globals;
const sw = document.getElementById('tts-sw');
if (sw) {
  const state = document.getElementById('tts-state');
  const credit = document.getElementById('tts-credit');
  const gear = document.getElementById('tts-gear');
  const cfg = document.getElementById('tts-cfg');
  const spk = document.getElementById('tts-speaker');
  const hint = document.getElementById('tts-hint');
  const fallbackNote = document.getElementById('tts-fallback');
  const voiceSel = document.getElementById('tts-voice');
  const tryBtn = document.getElementById('tts-try');
  const tryNote = document.getElementById('tts-try-note');

  const KEY_ON = 'mimamori.tts.on';
  const KEY_SPK = 'mimamori.tts.speaker';
  const KEY_ONLINE = 'mimamori.tts.online'; // インターネットの声に同意した印(このブラウザだけ。既定は無し=オフ)
  const KEY_BV = 'mimamori.tts.bvoice'; // ブラウザの声(名前と lang)。保存先はこのブラウザだけ
  const DEFAULT_SPEAKER = 11; // 玄野武宏
  const NAMES = { 11: '玄野武宏' };
  const QUEUE_MAX = 3;
  const TTS_WAIT_MS = 30_000; // VOICEVOX は1文9〜11秒かかることがある。サーバー側の待ち(30秒)に合わせる

  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 無視 */ } };

  const validId = (v) => { if (v === null || v === undefined) return null; const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 9999 && String(v).trim() !== '' ? n : null; };
  let speaker = validId(new URLSearchParams(location.search).get('tts_speaker')) ?? validId(lsGet(KEY_SPK)) ?? DEFAULT_SPEAKER;
  // 利用者が画面・URLで声を選んだか。選んでいれば、その声が最優先。選んでいなければ、部長の声はサーバーの部長の voice(自動交代で変わる)に従う
  let speakerChosen = validId(new URLSearchParams(location.search).get('tts_speaker')) !== null || validId(lsGet(KEY_SPK)) !== null;

  // オン・オフはビル全体で1つ(このブラウザの保存)。フロアを変えて作り直しても、開き直しても残す。
  // 入った時点までの発言は読まず(primed が立つまで見たことにする)、あとから増えた発言だけ読む
  let on = lsGet(KEY_ON) === '1';
  let primed = !on;
  // 開き直した直後でブラウザの自動再生の決まりで音を出せないときだけ、画面を1回押すまで待つ
  let awaitGesture = on && !soundAllowed(window);
  let isRemote = false;
  let snap = null;
  let seen = new Set();
  const queue = [];
  let playing = false;
  let epoch = 0; // OFF にしたら進める。古い再生の続きを捨てる
  let audio = null;
  let usedVv = false;
  let vvRunning = null; // VOICEVOX が動いているか(null: まだ見ていない)
  const usedSpeakers = new Set(); // 読み上げに使った話者ID(クレジット表示用。声ごとに VOICEVOX の表記が要る)
  let pool = []; // 席ごとの声の候補(エンジンの話者一覧から。取れなければ空=選んだ声1つ)
  let poolAt = 0;
  const speakerNames = {}; // 話者ID -> キャラクター名(エンジンから取った一覧)。クレジット表示に使う
  const speakerLabels = {}; // 話者ID -> キャラクター名(スタイル)。「いまの声」の表示に使う

  const keyOf = (t) => `${t.ts}|${t.who}|${t.text}`;
  // 回答掲示板の回答(ご相談への回答)も読む。サーバーを再起動すると id が戻るので、時刻も合わせて見分ける
  const ansKeyOf = (a) => `ans|${a.id}|${a.askedAt}`;
  const answersOf = (x) => (Array.isArray(x?.answers) ? x.answers : []);
  const markSeen = () => { seen = new Set([...(Array.isArray(snap?.talk) ? snap.talk : []).map(keyOf), ...answersOf(snap).map(ansKeyOf)]); };

  function refreshUi() {
    sw.setAttribute('aria-checked', String(on));
    state.textContent = on ? 'ON' : 'OFF';
    sw.classList.toggle('on', on);
    credit.hidden = !(on && usedVv && !isRemote);
    const shown = usedSpeakers.size ? [...usedSpeakers] : [speaker];
    credit.textContent = `VOICEVOX:${[...new Set(shown.map((id) => speakerNames[id] ?? NAMES[id] ?? `話者ID ${id}`))].join('、')}`;
    const nowEl = document.getElementById('tts-voice-now');
    if (nowEl) nowEl.textContent = `いまの声: ${speakerLabels[speaker] ?? speakerNames[speaker] ?? NAMES[speaker] ?? `話者ID ${speaker}`}`;
    if (voiceSel && !voiceSel.disabled && voiceSel.querySelector(`option[value="${speaker}"]`)) voiceSel.value = String(speaker);
    spk.value = String(speaker);
    syncFallback();
  }
  // 読み上げONでVOICEVOXが動いていないときは、発言を待たずに「標準の声で読みます」を出す(動いていれば消す)
  function syncFallback() {
    if (!fallbackNote) return;
    if (fallbackVisible({ on, isRemote, vvRunning })) fallbackNote.hidden = false;
    else if (!on || vvRunning === true) fallbackNote.hidden = true;
  }

  function stopAll() {
    epoch++;
    queue.length = 0;
    pre = null;
    playing = false;
    try { if (audio) { audio.pause(); audio.removeAttribute('src'); audio = null; } } catch { /* 無視 */ }
    try { window.speechSynthesis?.cancel(); } catch { /* 無視 */ }
  }

  // 合成だけ(再生はしない)。失敗は null。待つ上限に来たら、応答が遅れて届いても使わない(切り替えたあとに声が重ならないよう、ここで確実に打ち切る)
  async function fetchVv(text, spk = speaker) {
    const ac = new AbortController();
    let giveUp = () => {};
    const timedOut = new Promise((res) => { giveUp = () => res(null); });
    const timer = setTimeout(() => { try { ac.abort(); } catch { /* 無視 */ } giveUp(); }, TTS_WAIT_MS);
    try {
      return await Promise.race([
        (async () => {
          const r = await fetch('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, speaker: spk }), signal: ac.signal });
          return r.ok ? await r.blob() : null;
        })(),
        timedOut,
      ]);
    } catch { return null; } finally { clearTimeout(timer); }
  }
  // ページを開いた最初の1回は VOICEVOX の声づくりが遅いので、短い文を1回だけ先に作っておく(鳴らさない・捨てる)。ONのときだけ
  let warmed = false;
  function warmUp() {
    if (warmed || !on || isRemote) return;
    warmed = true;
    void fetchVv('あ', speaker);
  }

  // 再生中に次の1文を先に合成しておく(1文9〜11秒かかるので、文の間の間延びを減らす)
  let pre = null; // { text, speaker, p }
  // 席の名前から話者を決める。候補は初めて必要になったときにエンジンから取る(取れなければ選んだ声1つ。失敗は60秒あけて再試行)
  async function ensurePool() {
    if (pool.length || Date.now() - poolAt < 60_000) return;
    poolAt = Date.now();
    try {
      const r = await fetch('/voicevox/speakers', { cache: 'no-store' });
      if (r.ok) pool = voicePool((await r.json()).speakers);
    } catch { /* 選んだ声1つで読む */ }
  }
  const bossVoice = () => { const v = (snap?.members ?? []).find((m) => m?.seat === 'bucho')?.voice; return validId(v); };
  const speakerOf = (it) => {
    const bossBase = !speakerChosen && (!it.seat || it.seat === 'bucho') ? bossVoice() : null;
    return bossBase ?? speakerForSeat(it.seat, pool, speaker);
  };
  function prefetchNext() {
    if (isRemote || !queue.length) return;
    const spk = speakerOf(queue[0]);
    if (pre && pre.text === queue[0].text && pre.speaker === spk) return;
    pre = { text: queue[0].text, speaker: spk, p: fetchVv(queue[0].text, spk) };
  }
  function takeVv(it) {
    const spk = speakerOf(it);
    const hit = pre && pre.text === it.text && pre.speaker === spk ? pre.p : null;
    pre = null;
    return hit ?? fetchVv(it.text, spk);
  }

  const stopAudio = () => { try { if (audio) { audio.pause(); audio.removeAttribute('src'); } } catch { /* 無視 */ } };

  // 1つの発言は1つの声だけ。it.fellBack = ブラウザの声に切り替えた発言(遅れて届いた VOICEVOX の声は捨てる)
  async function viaVoicevox(it, my) {
    if (it.seat) await ensurePool();
    const spk = speakerOf(it);
    const blob = await takeVv(it);
    if (!blob) return false;
    if (my !== epoch || it.fellBack) return true;
    prefetchNext();
    const url = URL.createObjectURL(blob);
    try {
      try { window.speechSynthesis?.cancel(); } catch { /* 無視 */ } // VOICEVOX が出始めるので、ブラウザの声は止める
      await new Promise((resolve, reject) => {
        const a = new Audio(url);
        audio = a;
        a.onended = resolve;
        a.onerror = () => reject(new Error('audio'));
        a.play().catch(reject);
      });
      usedVv = true;
      usedSpeakers.add(spk);
      if (fallbackNote) fallbackNote.hidden = true;
      refreshUi();
      return true;
    } catch { stopAudio(); return false; } finally { URL.revokeObjectURL(url); } // 途中で壊れたら先に止めてから、ブラウザの声で読み直す
  }

  // ---- ブラウザの声(PC の中の日本語の声だけ。選んだ声が無ければ黙って替えず、設定の欄に出す) ----
  const bvSel = document.getElementById('tts-bvoice');
  const bvNote = document.getElementById('tts-bvoice-note');
  let bvLoaded = false; // 一覧の読み込みが終わった(または待ちの上限に来た)
  const savedVoice = () => parseSaved(lsGet(KEY_BV));
  // 同意が保存されていても、撮影モード・スマホ(自分用の表示でない)では使わない
  const ownNow = () => ownScreen({ cookieOwn: isOwnView(document.cookie), snap });
  const onlineOn = () => onlineAllowed({ consent: lsGet(KEY_ONLINE) === '1', own: ownNow() });
  const olRow = document.getElementById('tts-online-row');
  const olBox = document.getElementById('tts-online');
  const olConfirm = document.getElementById('tts-online-confirm');
  const speechSS = () => { try { return window.speechSynthesis ?? null; } catch { return null; } };
  function paintBrowserVoices() {
    const ss = speechSS();
    const r = resolveVoice(ss ? Array.from(ss.getVoices?.() ?? []) : [], savedVoice(), bvLoaded, { online: onlineOn() });
    if (bvSel) {
      const want = savedVoice();
      const opts = [new Option('ふだんの声(自動)', '')];
      for (const v of r.list) opts.push(new Option(`${v.name}(${v.lang}${isOnlineJa(v) ? '・オンライン' : ''})`, voiceKey(v)));
      bvSel.replaceChildren(...opts);
      bvSel.disabled = !r.list.length;
      bvSel.value = want && r.status === 'ok' ? voiceKey(want) : '';
    }
    if (bvNote) bvNote.textContent = VOICE_NOTES[r.status] ?? '';
    if (r.status === 'none' || r.status === 'missing') { sw.title = VOICE_NOTES[r.status]; }
    return r;
  }
  async function loadBrowserVoices() {
    const ss = speechSS();
    if (!ss) { bvLoaded = true; paintBrowserVoices(); return; }
    paintBrowserVoices();
    await waitVoices(ss, { timeoutMs: 3000, timers: { setTimeout, clearTimeout: (id) => clearTimeout(id) } });
    bvLoaded = true; // 待ちの上限に来ても、この先は「無い」と扱う
    paintBrowserVoices();
  }
  // インターネットの声: 既定オフ。オンにするときは確認の文を出し、「はい」のときだけ有効にする。自分用の表示のときだけ欄を出す
  if (olRow) {
    olRow.hidden = !ownNow();
    olBox.checked = onlineOn();
    olBox.addEventListener('click', (e) => {
      if (olBox.checked) { e.preventDefault(); olConfirm.hidden = false; olConfirm.querySelector('button')?.focus({ preventScroll: true }); } // まだ有効にしない
      else { try { localStorage.removeItem(KEY_ONLINE); } catch { /* 無視 */ } olConfirm.hidden = true; paintBrowserVoices(); }
    });
    document.getElementById('tts-online-yes')?.addEventListener('click', () => { lsSet(KEY_ONLINE, '1'); olBox.checked = onlineOn(); olConfirm.hidden = true; paintBrowserVoices(); });
    document.getElementById('tts-online-no')?.addEventListener('click', () => { olConfirm.hidden = true; olBox.checked = onlineOn(); });
  }
  if (bvSel) bvSel.addEventListener('change', () => {
    if (bvSel.value) { const [name, lang] = bvSel.value.split('|'); lsSet(KEY_BV, JSON.stringify({ name, lang })); } else { try { localStorage.removeItem(KEY_BV); } catch { /* 無視 */ } }
    paintBrowserVoices();
  });
  // 声の一覧は読み込みが遅れることがある(最初の getVoices が空)。届いたら一覧を作り直す
  { const ss = speechSS(); if (ss?.addEventListener) { const f = () => paintBrowserVoices(); ss.addEventListener('voiceschanged', f); scope.onDispose(() => { try { ss.removeEventListener('voiceschanged', f); } catch { /* 無視 */ } }); } }
  loadBrowserVoices();

  async function viaBrowser(text, my) {
    try {
      const ss = speechSS();
      if (!ss || typeof SpeechSynthesisUtterance === 'undefined') return false;
      // 一覧の読み込み前に読み上げない(最初の getVoices は空のことがある)。待つのは上限つき
      if (!bvLoaded) await waitVoices(ss, { timeoutMs: 3000, timers: { setTimeout, clearTimeout: (id) => clearTimeout(id) } });
      bvLoaded = true;
      const r = paintBrowserVoices();
      if (!r.voice) return false; // PC の中の日本語の声が無いときは読まない(ネットワーク型の声は文が外へ送られうる)
      if (my !== epoch) return true;
      stopAudio(); // ブラウザの声が鳴るときは VOICEVOX の再生を残さない
      return await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = r.voice.lang || 'ja-JP';
        u.voice = r.voice;
        let done = false;
        const fin = (ok) => { if (!done) { done = true; resolve(ok); } };
        u.onstart = () => { try { window.__mimamoriLastUtterance = { voice: u.voice?.name ?? null, lang: u.lang, started: true }; } catch { /* 無視 */ } };
        u.onend = () => fin(true);
        u.onerror = (e) => { try { window.__mimamoriLastUtterance = { voice: u.voice?.name ?? null, lang: u.lang, started: false, error: e?.error ?? 'error' }; } catch { /* 無視 */ } fin(false); };
        try { window.__mimamoriLastUtterance = { voice: u.voice?.name ?? null, lang: u.lang, started: false, queued: true }; } catch { /* 無視 */ }
        ss.speak(u);
        setTimeout(() => fin(true), 60_000); // 終わりの通知が来ない環境でも詰まらせない
      });
    } catch { return false; }
  }

  async function pump() {
    if (playing) return;
    playing = true;
    const my = epoch;
    try {
      while (queue.length && my === epoch) {
        const it = queue.shift();
        let ok = false;
        if (!isRemote) ok = await viaVoicevox(it, my);
        if (!ok && my === epoch) {
          usedVv = false;
          if (fallbackNote && !isRemote) fallbackNote.hidden = false; // 黙って声が変わらないよう、標準の声に落ちたことを出す
          refreshUi();
          it.fellBack = true;
          await viaBrowser(it.text, my);
        }
      }
    } catch { /* 無視 */ }
    if (my === epoch) playing = false;
  }

  function enqueue(text, seat = null) {
    queue.push({ text, seat: cleanSeat(seat) });
    while (queue.length > QUEUE_MAX) queue.shift(); // 古いものは捨てる
    if (playing) prefetchNext();
    pump();
  }

  function onSnapshot(s) {
    const wasOwn = olRow ? ownNow() : false;
    snap = s;
    isRemote = s?.inbox?.canSend === false;
    warmUp();
    if (olRow && wasOwn !== ownNow()) { olRow.hidden = !ownNow(); olBox.checked = onlineOn(); paintBrowserVoices(); } // 表示の種類が変わったら欄と声の一覧を直す
    if (!isRemote && vvSw && vvSw.hidden) { vvSw.hidden = false; vvRefresh(); } // PC の画面だけ。最初の1回、いまの状態を見る
    const list = Array.isArray(s?.talk) ? s.talk : [];
    if (!on || awaitGesture || !primed) { markSeen(); if (on && !awaitGesture) primed = true; return; }
    for (const t of list) {
      const k = keyOf(t);
      if (seen.has(k)) continue;
      seen.add(k);
      const text = clipRedacted(speechText(redactText(t?.text)), Infinity);
      if (text) enqueue(text, t?.seat);
    }
    for (const a of answersOf(s).slice().reverse()) { // 古い順に読む(回答は新しい順で入っている)
      const k = ansKeyOf(a);
      if (seen.has(k)) continue;
      seen.add(k);
      const text = clipRedacted(speechText(redactText(a?.answer)), Infinity);
      if (text) enqueue(`ご相談への回答です。${text}`, a?.seat);
    }
    if (seen.size > 400) markSeen();
  }

  sw.addEventListener('click', () => {
    on = !on;
    primed = true;
    awaitGesture = false;
    hint.hidden = true;
    lsSet(KEY_ON, on ? '1' : '0');
    if (on) { markSeen(); hint.hidden = true; try { window.speechSynthesis?.getVoices(); } catch { /* 無視 */ } if (!isRemote) void vvRefresh(); } else { stopAll(); }
    refreshUi();
  });
  gear.addEventListener('click', () => {
    cfg.hidden = !cfg.hidden;
    gear.setAttribute('aria-expanded', String(!cfg.hidden));
    if (!cfg.hidden && vv && !isRemote) { vv.hidden = false; vvRefresh(); loadVoices(); } // 開いたときに、いまの状態を見る(スマホ・遠隔では出さない)
  });
  spk.addEventListener('change', () => {
    const n = validId(spk.value);
    if (n !== null) { speaker = n; speakerChosen = true; lsSet(KEY_SPK, String(n)); usedVv = false; usedSpeakers.clear(); }
    refreshUi();
    if (voiceSel && !voiceSel.disabled && voiceSel.querySelector(`option[value="${speaker}"]`)) voiceSel.value = String(speaker);
  });

  // ---- VOICEVOX エンジンの起動・停止(PC の画面だけ。このツールが起動したものだけ止められる)----
  const vv = document.getElementById('tts-vv');
  const vvState = document.getElementById('tts-vv-state');
  const vvOn = document.getElementById('tts-vv-on');
  const vvOff = document.getElementById('tts-vv-off');
  const vvNote = document.getElementById('tts-vv-note');
  let vvTimer = null;
  const vvSw = document.getElementById('tts-vv-sw'); // 「読み上げ」の隣に常に出す、起動・停止のスイッチ
  const vvSwState = document.getElementById('tts-vv-sw-state');
  let vvManaged = false;
  function vvRender(st) {
    if (!vv || !st) return;
    const running = st.running === true;
    vvRunning = running;
    syncFallback();
    const starting = st.starting === true && !running;
    vvManaged = st.managed === true;
    if (running && !voicesLoaded) loadVoices();
    if (!running && voicesLoaded) { voicesLoaded = false; loadVoices(); } // 止まったら選択欄を無効に戻す
    if (vvSw) {
      const unavailable = st.available === false && !running;
      vvSwState.textContent = running ? 'ON' : starting ? '起動中…' : unavailable ? '未検出' : 'OFF';
      vvSw.setAttribute('aria-checked', String(running));
      vvSw.classList.toggle('on', running);
      vvSw.disabled = starting || unavailable || (running && !vvManaged);
      vvSw.title = unavailable ? 'VOICEVOX エンジンが見つかりません(⚙ の設定を見てください)' : running && !vvManaged ? 'ほかの方法で起動されたため、ここからは止められません' : running ? 'VOICEVOX エンジンを止めます' : 'VOICEVOX エンジンを起動します';
    }
    vvState.textContent = running ? '動いています' : starting ? '起動しています…' : st.available === false ? '見つかりません' : '止まっています';
    vvOn.disabled = running || starting || st.available === false;
    vvOff.disabled = !(st.managed === true);
    vvNote.textContent = st.available === false && !running ? 'VOICEVOX エンジンの場所が見つかりません。インストール済みなら、環境変数 OFFICE_VOICEVOX_EXE に run.exe のパスを指定して、サーバーを再起動してください' : running && !st.managed ? 'ほかの方法で起動されたため、ここからは止められません' : '';
    clearTimeout(vvTimer);
    if (starting) vvTimer = setTimeout(vvRefresh, 1500); // 起動が終わるまで見守る
  }
  async function vvCall(path, method) {
    try {
      const r = await fetch(path, { method, cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      vvRender(j.status ?? j);
      return j;
    } catch { vvRunning = false; syncFallback(); vvState.textContent = '確認できません'; vvOn.disabled = true; vvOff.disabled = true; return null; }
  }
  const vvRefresh = () => vvCall('/voicevox', 'GET');
  if (vvSw) vvSw.addEventListener('click', () => { if (vvSw.disabled) return; vvSw.disabled = true; vvCall(vvSw.getAttribute('aria-checked') === 'true' ? '/voicevox/stop' : '/voicevox/start', 'POST'); });
  if (vv) {
    vvOn.addEventListener('click', async () => { vvOn.disabled = true; vvNote.textContent = ''; const j = await vvCall('/voicevox/start', 'POST'); if (j && j.ok === false && j.state === 'not-found') vvRefresh(); });
    vvOff.addEventListener('click', async () => { vvOff.disabled = true; await vvCall('/voicevox/stop', 'POST'); });
  }

  // ---- 声を名前で選ぶ(エンジンの話者一覧)と、試し聞き ----
  let voicesLoaded = false;
  async function loadVoices() {
    if (!voiceSel || isRemote) return;
    try {
      const r = await fetch('/voicevox/speakers', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const list = (await r.json()).speakers;
      if (!Array.isArray(list) || !list.length) throw new Error('empty');
      const frag = document.createDocumentFragment();
      for (const sp of list) {
        const g = document.createElement('optgroup');
        g.label = sp.name;
        for (const st of sp.styles) {
          const o = document.createElement('option');
          o.value = String(st.id);
          o.textContent = `${sp.name}(${st.name})`;
          g.append(o);
          speakerNames[st.id] = sp.name;
          speakerLabels[st.id] = `${sp.name}(${st.name})`;
        }
        frag.append(g);
      }
      voiceSel.replaceChildren(frag);
      voiceSel.disabled = false;
      tryBtn.disabled = false;
      voicesLoaded = true;
      if (!voiceSel.querySelector(`option[value="${speaker}"]`)) { const o = document.createElement('option'); o.value = String(speaker); o.textContent = `話者ID ${speaker}(一覧にありません)`; voiceSel.prepend(o); }
      voiceSel.value = String(speaker);
      refreshUi();
    } catch {
      voicesLoaded = false;
      if (voiceSel) { voiceSel.disabled = true; voiceSel.replaceChildren(new Option('VOICEVOX を起動すると選べます', '')); }
      if (tryBtn) tryBtn.disabled = true;
    }
  }
  if (voiceSel) voiceSel.addEventListener('change', () => {
    const n = validId(voiceSel.value);
    if (n !== null) { speaker = n; speakerChosen = true; lsSet(KEY_SPK, String(n)); usedVv = false; usedSpeakers.clear(); refreshUi(); playSample(); } // 選んだ瞬間に表示を変え、その声で試し聞きを鳴らす
  });
  let tryAudio = null;
  async function playSample() {
    if (!tryBtn || tryBtn.disabled) return;
    tryBtn.disabled = true;
    tryNote.textContent = '声を作っています…';
    try { tryAudio?.pause(); } catch { /* 無視 */ }
    try {
      const r = await fetch('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'こんにちは。部長です。今日もよろしくお願いします。', speaker }) });
      if (!r.ok) throw new Error(String(r.status));
      const url = URL.createObjectURL(await r.blob());
      tryAudio = new Audio(url);
      tryAudio.onended = () => URL.revokeObjectURL(url);
      await tryAudio.play();
      tryNote.textContent = '';
    } catch { tryNote.textContent = '声を作れませんでした(VOICEVOX が動いていますか)'; }
    tryBtn.disabled = !voicesLoaded;
  }
  if (tryBtn) tryBtn.addEventListener('click', playSample);

  hint.textContent = RESUME_NOTICE;
  hint.hidden = !awaitGesture;
  if (awaitGesture) {
    // 画面のどこかを1回押したら、元の設定(ON)のまま再開する。押す前の発言は読まない
    const resume = () => { if (!awaitGesture) return; awaitGesture = false; hint.hidden = true; markSeen(); primed = true; };
    for (const t of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(t, resume, true);
  }
  refreshUi();

  window.addEventListener('mimamori:snapshot', (e) => { try { if (e.detail) onSnapshot(e.detail); } catch { /* 無視 */ } });
  scope.onDispose(() => { stopAll(); try { tryAudio?.pause(); } catch { /* 無視 */ } });
}
}
