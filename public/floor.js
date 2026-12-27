// フロアに入ったときだけ 3D と /events?floor=key を作り、出るときに全部捨てる(フロアの画面担当)。
// フロアの DOM(HUD・カンバン・活動ログ・部長の発言・確認カード・指示の入力欄)は、ここで container の中に作る。
// カンバン・ログ・発言は、このフロアの1本のストリーム(office.js が張り、window の mimamori:snapshot で配る)だけで描く。ほかのフロアは混ざらない。
import { createScope } from './floor-scope.js';
import { startOffice } from './office.js';
import { mountPanels } from './panels.js';
import { mountAttention } from './attention.js';
import { mountPcBand } from './pc-band.js';
import { mountApprove } from './approve.js';
import { mountSpeech } from './speech.js';
import { mountMobile } from './mobile.js';
import { mountExchange } from './exchange.js';
import { mountMeeting } from './meeting.js';
import { mountRemote } from './remote-ui.js';

// フロアの画面の骨組み(固定の文字だけ。サーバーの値は入れない)
const FLOOR_HTML = `
<div id="pcband" class="pcband" role="status" aria-live="polite" hidden><div class="pcband-rows"></div><button type="button" class="pcband-more" hidden aria-haspopup="dialog" aria-controls="pcpanel"></button></div>
<div id="pcpanel" class="pcpanel" role="dialog" aria-modal="false" aria-label="PC作業の全部の一覧" hidden><div class="pcpanel-h"><b>PC作業の全部の一覧</b><button type="button" class="pcpanel-x" aria-label="一覧を閉じる">閉じる(Esc)</button></div><div class="pcpanel-rows"></div></div>
<div id="stage"><button id="m-zoom" class="m-zoom" type="button" aria-pressed="false" aria-label="オフィスを拡大して見る">🔍 拡大</button></div>
<section id="m-roster" class="panel" aria-label="担当の状況">
  <p id="m-sum" class="m-sum" role="status">オフィスの状態を受け取っています…</p>
  <ul id="m-list" class="m-list"></ul>
</section>


<div id="leftcol">
<section id="hud" class="panel" aria-label="今回の作業量">
  <div class="hud-head">
    <div class="logo" aria-hidden="true"><span></span><span></span><span></span></div>
    <div>
      <h1 id="company">Mimamori</h1>
      <p class="sub">Claude Codeの作業を見守る(非公式ツール) <span id="conn" class="conn">接続中…</span></p>
    </div>
  </div>
  <dl class="stats">
    <div><dt>ツール実行</dt><dd><b id="st-tools">0</b><small>回</small></dd></div>
    <div><dt>呼んだ担当</dt><dd><b id="st-delegates">0</b><small>人</small></dd></div>
    <div><dt>経過時間</dt><dd><b id="st-elapsed">—</b></dd></div>
    <div><dt>トークン数</dt><dd><b id="st-tokens">—</b></dd></div>
  </dl>
  <div id="quota" class="quota" aria-label="利用枠"></div>
  <details id="settings" class="settings">
    <summary>⚙ 通知・読み上げの設定</summary>
  <div id="attn-ctl" class="attn-ctl">
    <button id="attn-sound" class="tts-sw on" type="button" role="switch" aria-checked="true" title="回答待ちが増えたときに短い音を鳴らします">🔔 通知音 <b>ON</b></button>
    <button id="attn-notify" class="tts-sw" type="button" hidden>🔔 通知を許可</button>
    <button id="view-own" class="tts-sw" type="button" role="switch" aria-checked="false" title="この PC で開くと最初は ON(指示文・ファイル名・コマンドの中身などが出ます)。OFF は撮影モード(撮影・シェアしても安全な、決まった項目だけの表示)で、上の帯の「撮影モード」と同じです。シェア画像・書き出すファイルは、どちらでも決まった項目だけです">👁 自分用の表示 <b>OFF</b></button>
    <button id="today-left-sw" class="tts-sw" type="button" role="switch" aria-checked="false" title="週間枠に「今日の残り 約〇%分」を出します(既定はOFF。このブラウザだけに保存)">📅 今日の残り <b>OFF</b></button>
    <p id="attn-hint" class="note" hidden>ブラウザの制限で、最初に画面をクリックしたあとから鳴ります</p>
  </div>
  <div id="tts" class="tts">
    <div class="tts-row">
      <button id="tts-sw" class="tts-sw" type="button" role="switch" aria-checked="false" title="部長の発言を声で読み上げます(既定はOFF)">🔊 読み上げ <b id="tts-state">OFF</b></button>
      <button id="tts-gear" class="tts-gear" type="button" aria-expanded="false" aria-controls="tts-cfg" aria-label="読み上げの設定" title="読み上げの設定">⚙</button>
      <button id="tts-vv-sw" class="tts-sw tts-vvsw" type="button" role="switch" aria-checked="false" title="VOICEVOX エンジンを起動・停止します" hidden>🎙 VOICEVOX <b id="tts-vv-sw-state">…</b></button>
      <span id="tts-credit" class="tts-credit" hidden></span>
    </div>
    <p id="tts-hint" class="tts-hint" hidden>画面のどこかを押すと、読み上げを再開します</p>
    <p id="tts-fallback" class="tts-hint" role="status" hidden>VOICEVOXに繋がらないため標準の声で読みます</p>
    <div id="tts-cfg" class="tts-cfg" hidden>
      <label for="tts-voice">声(VOICEVOX・名前で選べます)</label>
      <div class="tts-voice-row">
        <select id="tts-voice" disabled><option value="">VOICEVOX を起動すると選べます</option></select>
        <button id="tts-try" class="tts-vvbtn" type="button" disabled>試し聞き</button>
      </div>
      <p id="tts-voice-now" class="note tts-now" role="status"></p>
      <p id="tts-try-note" class="note" role="status"></p>
      <label for="tts-bvoice">ブラウザの声(ふだんは PC の中の日本語の声だけ。VOICEVOX が使えないときに読み上げます)</label>
      <select id="tts-bvoice" disabled><option value="">声の一覧を読み込んでいます…</option></select>
      <p id="tts-bvoice-note" class="note" role="status"></p>
      <div id="tts-online-row" class="tts-online" hidden>
        <label class="tts-online-l"><input id="tts-online" type="checkbox"> インターネットの声を使う(読み上げる文が外のサーバーに送られます)</label>
        <div id="tts-online-confirm" class="tts-online-confirm" role="alertdialog" aria-label="インターネットの声の確認" hidden>
          <p>読み上げる文が Google や Microsoft など外のサーバーに送られます。内容に注意してください。それでもオンにしますか</p>
          <button id="tts-online-yes" class="tts-vvbtn" type="button">はい</button>
          <button id="tts-online-no" class="tts-vvbtn" type="button">やめる</button>
        </div>
      </div>
      <p class="note">選んだ声は、このブラウザだけに保存されます(別のブラウザでは選び直しが必要です)</p>
      <label for="tts-speaker">話者ID(上の選択と連動。番号で指定したいとき)</label>
      <input id="tts-speaker" type="number" min="0" max="9999" step="1" value="11" inputmode="numeric">
      <p class="note">VOICEVOX が起動していれば使い、無ければブラウザの音声で読みます</p>
      <div id="tts-vv" class="tts-vv" hidden>
        <span>VOICEVOX エンジン:</span> <b id="tts-vv-state">確認中…</b>
        <button id="tts-vv-on" class="tts-vvbtn" type="button">起動</button>
        <button id="tts-vv-off" class="tts-vvbtn" type="button">停止</button>
      </div>
      <p id="tts-vv-note" class="note" role="status"></p>
    </div>
  </div>
  </details>

  <div class="cost">
    <div class="cost-row"><span class="cost-label">このフロアの金額の目安</span><b id="st-cost">—</b></div>
    <p id="st-rate" class="rate">為替は仮のレート</p>
    <p class="note">API料金に直した目安。定額プランの実際の請求額ではありません</p>
    <p id="st-unpriced" class="warn" hidden>一部単価未登録</p>
  </div>
  <div id="phone" class="phone" hidden></div>
</section>

<section id="instr" class="panel" aria-label="社長の指示">
  <div class="in-head"><h2>社長の指示</h2><span id="in-wait" class="in-wait" hidden></span></div>
  <ul id="in-list" class="in-list"><li class="in-empty">まだ指示はありません。ターミナルで部長に指示すると、ここに出ます</li></ul>
</section>

<section id="explorer" class="panel" aria-label="フォルダ構成" hidden>
  <button id="ex-toggle" class="ex-toggle" type="button" aria-expanded="false"><span class="ex-caret" aria-hidden="true"></span>フォルダ構成<small>名前だけ・中身は見せません</small></button>
  <div id="ex-body" class="ex-body" hidden>
    <div class="ex-root"><span id="ex-root-name" class="ex-root-name"></span><button id="ex-pick" class="ex-pick" type="button">フォルダを選ぶ</button></div>
    <div id="ex-picker" class="ex-picker" hidden>
      <div class="ex-pk-nav"><button id="ex-pk-up" class="ex-pick" type="button" title="1つ上のフォルダへ">↑ 1つ上へ</button><span id="ex-pk-places" class="ex-pk-places"></span></div>
      <p id="ex-pk-path" class="ex-path"></p>
      <ul id="ex-pk-list" class="ex-list"></ul>
      <p id="ex-pk-note" class="ex-msg" role="status"></p>
      <div class="ex-pk-act"><button id="ex-pk-ok" class="ex-pick" type="button">このフォルダにする</button><button id="ex-pk-cancel" class="ex-pick ex-pick-sub" type="button">やめる</button></div>
    </div>
    <p id="ex-path" class="ex-path"></p>
    <ul id="ex-list" class="ex-list"></ul>
  </div>
</section>
</div>

<section id="decision" class="panel" aria-label="社長のご判断" hidden>
  <div class="dc-head"><b class="dc-title">社長、これをご判断ください</b><span id="dc-more" class="dc-more" hidden></span></div>
  <p id="dc-header" class="dc-header"></p>
  <p id="dc-question" class="dc-question"></p>
  <ul id="dc-options" class="dc-options"></ul>
  <div id="dc-other" class="dc-other" hidden>
    <label for="dc-other-text" class="dc-other-l">その他(自由に入力)</label>
    <textarea id="dc-other-text" class="dc-other-text" rows="2" placeholder="選択肢にない答えや補足を書いてください" autocomplete="off"></textarea>
    <div class="dc-other-row"><span id="dc-other-count" class="dc-other-count">0/500</span><button id="dc-other-send" type="button" class="dc-other-send" disabled>この内容で答える</button></div>
  </div>
  <div id="dc-confirm" class="dc-confirm" role="status" hidden><span id="dc-chosen" class="dc-chosen"></span><button id="dc-cancel" type="button" class="dc-cancel"></button></div>
  <p id="dc-note" class="dc-note"></p>
  <p id="dc-others" class="dc-others" hidden></p>
</section>

<section id="waitbar" class="panel" aria-label="確認待ちの内容" hidden>
  <div class="wb-row"><b id="wb-kind" class="wb-kind"></b><span id="wb-text" class="wb-text"></span><small id="wb-since" class="wb-since"></small></div>
  <p id="wb-detail" class="wb-detail" hidden></p>
</section>

<section id="board" class="panel" aria-label="案件ボード">
  <div class="col" data-col="queue"><h2><i class="c-queue"></i>タスク振り待ち<span class="count">0</span></h2><ul></ul></div>
  <div class="col" data-col="idle"><h2><i class="c-idle"></i>待機<small>手の空いている担当</small><span class="count">0</span></h2><ul></ul></div>
  <div class="col" data-col="working"><h2><i class="c-working"></i>作業中<span class="count">0</span></h2><ul></ul></div>
  <div class="col" data-col="reviewing"><h2><i class="c-reviewing"></i>レビュー中<span class="count">0</span></h2><ul></ul></div>
  <div class="col" data-col="waiting"><h2><i class="c-waiting"></i>確認待ち<span class="count">0</span></h2><ul></ul></div>
  <div class="col" data-col="done"><h2><i class="c-done"></i>完了<span class="count">0</span></h2><ul></ul></div>
</section>

<aside id="feed" class="panel" aria-label="通知">
  <section id="answers" class="answers" aria-label="社長のご相談への回答" hidden>
    <h2>社長のご相談への回答 <small>新しい順</small></h2>
    <ul id="an-list"></ul>
  </section>
  <details id="activity" class="activity" hidden>
    <summary><span>活動ログ</span><small id="ac-count"></small></summary>
    <ul id="ac-list" class="ac-list"></ul>
  </details>
  <h2>通知 <small>新しい順</small></h2>
  <ol id="feed-list"></ol>
</aside>

<form id="inbox" aria-label="部長への指示" hidden>
  <section id="cmd" class="cmd panel" aria-label="コマンド" hidden>
    <div class="cmd-head"><b>コマンド</b><small>決まった確認だけ実行できます</small><button id="cmd-close" type="button" class="cmd-x" aria-label="閉じる">閉じる</button></div>
    <ul id="cmd-list" class="cmd-list"></ul>
    <div id="cmd-result" class="cmd-result" hidden>
      <p id="cmd-title" class="cmd-title"></p>
      <pre id="cmd-out" class="cmd-out" tabindex="0"></pre>
    </div>
  </section>
  <p id="ib-status" class="ib-status"><i></i><span></span></p>
  <p id="ib-mnote" class="ib-mnote" hidden>スマホの音声は未対応(キーボードのマイクを使ってください)</p>
  <p id="ib-error" class="ib-error" role="alert" hidden></p>
  <div id="ib-voice" class="ib-voice" hidden>
    <span id="ib-vnote" class="ib-vnote" aria-live="polite"></span>
  </div>
  <div id="ib-consent" class="ib-consent" role="alertdialog" aria-label="ブラウザ認識の確認" hidden>
    <p>音声がブラウザの提供元のサーバーに送られます。話す内容にご注意ください。使いますか</p>
    <div><button id="ib-consent-yes" type="button">使う</button><button id="ib-consent-no" type="button">使わない</button></div>
  </div>
  <div id="ib-slash" class="ib-slash" role="group" aria-label="よく使うコマンドを入力欄に入れる">
    <small>入力欄へ入れる</small>
    <button type="button" data-cmd="/compact" title="会話を圧縮します">/compact</button>
    <button type="button" data-cmd="/clear" title="会話をリセットします">/clear</button>
    <button type="button" data-cmd="/usage" title="使用量を表示します">/usage</button>
    <button type="button" data-cmd="/resume" title="前の会話を再開します">/resume</button>
    <button type="button" data-cmd="/context" title="コンテキストの使用状況を表示します">/context</button>
  </div>
  <div class="ib-bar panel">
    <textarea id="ib-text" rows="1" maxlength="4000" placeholder="部長への指示を入力(Enterで送信・Shift+Enterで改行)" aria-label="部長への指示"></textarea>
    <button id="ib-mic" type="button" hidden aria-pressed="false" aria-label="音声で入力(押して話す、もう一度押して停止)" title="押して話す、もう一度押して停止"><i class="mic-dot" aria-hidden="true"></i><span class="mic-label">🎤 音声</span></button>
    <button id="ib-cmd" type="button" hidden aria-expanded="false" aria-controls="cmd">コマンド</button>
    <button id="ib-send" type="submit">送る</button>
  </div>
</form>
`;

const STYLES = ['/static/style.css', '/static/panels.css', '/static/approve.css'];
const MOBILE_MQ = '(max-width: 760px)';
let cur = null;

function ensureStyles() {
  for (const href of STYLES) {
    if (![...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.getAttribute('href') === href)) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = href;
      document.head.append(l);
    }
  }
}

// Esc で戻る。入力中・ほかの窓(コマンド・SNS 用の引き出し・フォルダ選び)が開いているときは、そちらを閉じる操作に任せる
const typing = (t) => t instanceof Element && (t.closest('input, textarea, select, [contenteditable="true"]') != null);
function escBack(e, onBack) {
  if (e.key !== 'Escape' || e.defaultPrevented || typing(e.target)) return;
  if (document.querySelector('#cmd:not([hidden]), #sns-drawer:not([hidden]), #ex-picker:not([hidden]), #xp:not([hidden])')) return;
  onBack();
}

/** @param {HTMLElement} container @param {string} key FloorTile.key @param {{onBack?:()=>void, name?:string}} [opts] */
export function mountFloor(container, key, { onBack = () => {}, name = '' } = {}) {
  unmountFloor();
  ensureStyles();
  const scope = createScope();
  const remote = !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  const lite = window.matchMedia(MOBILE_MQ).matches || remote; // スマホ・遠隔は3Dを作らない(担当リストだけ)
  container.classList.add('floor-root');
  container.classList.toggle('floor-lite', lite);
  container.dataset.floor = key;
  container.innerHTML = FLOOR_HTML; // 固定の骨組み(上の FLOOR_HTML)だけ。サーバーの値は textContent で入れる
  // ビルの上の帯に戻るボタン(#back-building)があるときはそれを使う(同じ id を2つ作らない)。帯の無い単独表示だけ自前で作る
  if (!document.getElementById('back-building')) {
    const back = document.createElement('button');
    back.id = 'back-building'; back.type = 'button'; back.textContent = '← ビルに戻る';
    back.setAttribute('aria-label', 'ビルに戻る(Esc)');
    back.addEventListener('click', () => onBack());
    container.prepend(back);
  }
  document.documentElement.classList.add('in-floor');
  scope.on(document, 'keydown', (e) => escBack(e, onBack));
  let disposeOffice = () => {};
  cur = { container, scope, dispose: () => disposeOffice() };
  try {
    // ストリームを張る前に、受け取る側を先に付ける(最初の snapshot を取りこぼさない)
    mountAttention(scope);
    mountPcBand(scope);
    mountPanels(scope);
    mountApprove(scope, { key });
    mountSpeech(scope);
    mountMobile(scope, { lite });
    mountExchange(scope);
    mountMeeting(scope);
    mountRemote(scope);
    disposeOffice = startOffice(container, { key, name, lite });
  } catch (err) {
    unmountFloor();
    throw err;
  }
}

/** EventSource.close・renderer.dispose・forceContextLoss・タイマー・会議・歩行・吹き出しを全部捨てる */
export function unmountFloor() {
  const c = cur;
  if (!c) return;
  cur = null;
  try { c.dispose(); } catch { /* 無視 */ }
  c.scope.dispose();
  c.container.replaceChildren();
  c.container.classList.remove('floor-root', 'floor-lite', 'paused');
  delete c.container.dataset.floor;
  document.documentElement.classList.remove('in-floor', 'has-attn');
  document.documentElement.style.removeProperty('--kb');
  delete document.body.dataset.title;
  document.body.classList.remove('view-own', 'stage-zoom', 'stage-only');
}
