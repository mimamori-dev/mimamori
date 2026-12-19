# 評価ファイル(evaluations.jsonl)

- 置き場: 各プロジェクトのルートの `.mimamori/evaluations.jsonl`。git に入れない(`.gitignore` 側で除外する)。
- 1行1件の JSON:
  `{"time":"ISO時刻","kind":"staff|boss","target":"担当名(部長は boss)","scores":{"項目":点},"total":平均点,"good":"良かった点","improve":"直す点","by":"評価した担当名","task":"作業の短い名前"}`
- 点は 0〜10 の数。部長(boss)の項目は「目的への貢献・判断の質・報告の正確さ・利用枠の使い方」。6点未満は `low`。
- 加点・減点(任意): `"bonus":[{"pts":1,"why":"理由"}]`・`"penalty":[{"pts":-2,"why":"理由"}]`(staff / boss)。pts は + でも - でも書けて、加点は足し、減点は引く。総合点 `total` が無いときだけ「基準点7 + 加点の合計 − 減点の合計」を 0〜10 に収めた値を使う(`total` があればそれを優先)。加点のない既存の行もそのまま読める。株価の入力(評価の平均)・給与は、この総合点から計算する。自分用の表示は理由(why)を伏せ字を通して出し、撮影・スマホ・標準は件数と点の合計の数字と固定ラベル「加点」「減点」だけ(理由は出さない)
- 読む部品: `lib/evaluations.mjs`(読むだけ)。ファイルが無ければ空。壊れた行(JSONでない・必須項目なし・点が数でない・範囲外)は飛ばす。上限は 1MB・最新 2000 行。
- 公開用(撮影モード・スマホ): `toPublicView` は点数・差・low・時刻・index だけ。good/improve/task/by/target は出さない。名前は `labelOf(target, index)` のフックで伏せ字を通して `ref` に入れる。

## 動画などの採点(kind: "review")
- 1行1件: `{"time":"ISO時刻","kind":"review","target":"成果物の名前(例: YouTube動画)","scores":{"項目":点}(省略可),"total":10点満点の総合点,"good":"良かった点","improve":"直す点","reason":"理由1〜2文","by":"採点した担当(video-scriptwriter / video-youtuber / video-viewer-a / -b / -c)","round":周の番号(整数),"task":"台本/動画の別など"}`
- 書く道具: 採点記録を追記する自作のスクリプト(形を検証して追記する想定。実名・パスが入っていれば拒否)。
- 読む部品: `reviewSummary(entries, target)` → `{ target, latestRound, byReviewer:[{by,total,diff,round,time,scores,good,improve,reason,task}], average, averageDiff, rounds:[{round, average, byReviewer:[{by,total}]}] }`。byReviewer は採点者ごとの最新(diff は同じ人の1つ前との差)、average はその平均。rounds は周の昇順(同じ周に同じ人が複数回あれば最後の1件)。`reviewTargets` は対象名の一覧、`matchDeliverable(deliverables, target)` は成果物の id(ファイル名か note が一致、なければ部分一致、最新)。
- snapshot: `evaluations.reviews`(最大10件)。サーバーが成果物と結んだ `deliverableId`(無ければ null)を足す。
- 公開用(標準・撮影・スマホ): 点数・周・時刻・役職名の固定ラベル(`role`)だけ。target・good・improve・reason・task・by は出さない。
