# Usage window estimates (left panel)

The left panel shows, for both the 5-hour window and the weekly window, a few rough
estimates next to the percentage. All of them are rough guides, not guarantees.
If the percentage or reset time is missing, no estimate is shown ("取得できません"); numbers are never invented.

## Remaining tokens ("残り 約〇〇万トークン(目安)")

Weighted tokens used by this app since the current window was first seen, divided by the
percentage points the window advanced since then, multiplied by the percentage left:

    remaining = weighted_used / (pct_now - pct_at_first_seen) * (100 - pct_now)

Weights (per token): input 1, output 5, cache write 1.25, cache read 0.1.
Basis: plan limits follow the relative price/cost of each token kind, where output costs
about 5x input, cache writes about 1.25x input and cache reads about 0.1x input. Cache reads
are replays of earlier context and barely reduce the window, so they are not added at face value.
These weights are an assumption, not a published formula; the real weights differ by model.

Screen note: "目安です。モデルによって枠の減り方が違うため、ぶれます。複数の階や画面の外の作業は数えないため、少なめに出ます。"

Limits: only tokens this app saw while the page was open are counted (current floor, kept in the
browser's localStorage), and the percentage must have moved by at least 1 point. Until then it shows
"計測中". Several floors, several models or work done outside this app make it drift.

## Will it last until the reset? ("このペースだと〇曜〇時に上限に届く見込み" / "戻る日時まで持ちます")

The reset time is `resetsAt` as reported by Claude Code (never a fixed date). Window start =
`resetsAt` minus the window length (5 hours or 7 days). Linear pace:

    reach_at = start + elapsed / pct * 100

If `reach_at` is before `resetsAt`, the "will reach the limit" text is shown with that day/time;
otherwise "戻る日時まで持ちます". Until 3% of the window has elapsed no pace is shown ("計測中").

## Today's remainder (weekly only, "今日の残り 約〇%分")

Off by default. It is shown only after the "📅 今日の残り" switch in the left panel's settings
("⚙ 通知・読み上げの設定") is turned on; the choice is kept in this browser's localStorage
(`mimamori.showTodayLeft`).
Setting the environment variable `OFFICE_SHOW_TODAY_LEFT` to `1` or `true` at startup turns it on by default;
the in-app switch always takes precedence. Without the variable, the public build starts with it off.
The remaining-token estimate and the "will it last" line are always shown.

Days are counted back from the reset time in 24-hour units. With `daysLeft = ceil(time left / 24h)`
(1 to 7), today is day `7 - daysLeft + 1`, and the target by the end of today is
`100 * (7 - daysLeft + 1) / 7` percent used. Remainder = target - pct_now (never below 0).

## Notice

The first time the estimates appear, a small notice "利用枠の目安を足しました" is shown at the top
of the screen. Closing it stores `mimamori.quotaNoticeSeen` in localStorage, so it is not shown again.
