# 重い承認カード: サーバーと画面の接点仕様

スイッチは `data/approval-config.json` の `{"enabled": true}`(既定 off)。off のとき snapshot の `approvalOn` は false、下記POSTは 409 `{error:"disabled"}`。画面は `approvalOn` が false ならカードを出さない。

## SSE / snapshot(PCの画面だけ。遠隔には載らない)
`snapshot.approvals`: 配列(`kind:'approve'`)と `snapshot.approvalOn`。更新は既存の `office` イベント(kind:'decision')の snapshot に載る。

項目: `id`, `kind:'approve'`, `tier:'heavy'|'critical'`, `commandText`(実コマンド全文), `target`(宛先・パス。改行区切り。無ければ空), `amount`(あるときだけ。数字文字列), `reversible`(bool), `checks:[{name, ok}]`(name は access-auditor / pc-impact-checker / privacy-checker。ok は true=合格 / false=不合格 / null=未実施・対象外。部長の申告), `note`(部長の補足。別枠で表示), `confirmWord`(critical のみ), `expiresAt`(ms), `step`, `graceUntil`(ms。grace のとき以外は null)。

`step`: `card`(最初のカード)/ `confirm`(確認画面)/ `grace`(許可後5秒の取り消し猶予)/ `approved`(許可済み・hook待ち。有効10分)/ `rejected`・`expired`(30秒だけ残る)/ `mismatch`(承認と違うコマンドが実行されかけた。card・confirm のカードに付く。もう一度 /approve-step で進める)。使用済みは一覧から消える。

## 画面からのPOST(JSON。PCの画面だけ)
- `/approve-step {id}` card→confirm。204。
- `/approve-confirm {id, word?}` confirm→grace(5秒後に approved)。critical は `word` が `confirmWord` と一致しないと 400 `{error:"word"}`。事前審査に不合格(ok:false)があると 422。204。
- `/approve-cancel {id}` grace・card・confirm・approved のどれでも取り消し・拒否(→rejected)。204。
- 共通: 404 該当なし / 409 その段階では不可。
- 403 になる条件(承認として数えない): 遠隔(スマホ)、Origin が自分のオリジンでない、`Sec-Fetch-Site: same-origin` が無い、Cookie `office_local` が無い(GET / で自動で渡る。fetch は同一オリジンなら自動で付く)。Cookie は補助の確認で、守りの中心は Host と Origin の検査と、承認の口が PC 側(127.0.0.1)にしか無いことです。
