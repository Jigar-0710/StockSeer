# StockSeer

Next-session outlook for NSE stocks, SME listings, ETFs and indices — ten years
of real daily price history, technical analysis, historical chart analogs, and
an honest read on whether the signal has ever actually worked.

**Live site:** https://jigar-0710.github.io/StockSeer/

Not investment advice. An educational tool.

## How it stays current

A hosted page cannot fetch prices by itself, so the data is baked in at build
time. [`.github/workflows/refresh.yml`](.github/workflows/refresh.yml) rebuilds
it on GitHub's machines and redeploys the site, so the page tracks the last
completed session without anyone doing anything. It runs twice each weekday:

| When | Purpose |
| --- | --- |
| 19:20 IST (13:50 UTC), Mon–Fri | catches the session that closed at 15:30, from NSE's own publication |
| 07:33 IST (02:03 UTC), Tue–Sat | safety net for days NSE refused an automated download, by which time the mirror has re-hosted it |

You can also run it by hand from the **Actions** tab.

`build/fetch_nse.sh` tries NSE directly first, because the mirror lags the
close by about ten hours. NSE discourages automated downloads and sometimes
refuses; when it does, the build simply uses the mirror on the next run, so a
refusal costs freshness, never correctness. Every downloaded file must carry a
real bhavcopy header and a plausible row count before it is allowed into the
build, so a refusal page can never be mistaken for prices.

A run that finds nothing newer than what is already deployed stops before
rebuilding, so the scheduled runs are cheap on the days nothing has changed.

Nothing in the bundled *history* is ever intraday: no source publishes a
session's closes until that session has finished.

**Symbols with no history yet.** A company that lists this week has no completed
sessions, so it cannot be forecast — about 40 are needed before an indicator
means anything and roughly 290 before the walk-forward test can say whether a
signal beats chance. Returning nothing for it is still the wrong answer, so
NSE's own `EQUITY_L.csv` is read at build time and anything on it without a
usable series is carried in the index as a searchable entry that shows a live
price and says plainly that there is no history to forecast from. These entries
hold no series and no shard, and are excluded from every count and every
statistic that describes the history.

Each symbol's report can additionally show a **live price**, fetched by your own
browser when the report opens. This needs one piece of setup, for a reason worth
stating plainly: Yahoo publishes live NSE prices for free and without an API key,
but sends no CORS header, so a browser on another site is not permitted to read
the response. Paid providers that do send the header put Indian exchanges behind
a subscription — Twelve Data, for instance, serves NSE only from its $79/month
Grow plan upward; its free tier covers US equities, forex and crypto only.

The way around that is a relay: a few lines of code on Cloudflare's free plan
that fetch the quote server-side, where the same-origin rule does not apply, and
return it with the missing header. `relay/worker.js` is that code. It holds no
secret, stores nothing, accepts only ticker-shaped input, and answers only this
site's origin. Deploy it, put its address in `js/config.js` as `quoteRelay`, and
the price appears; leave that blank and nothing is fetched at all.

Measured against Yahoo's own timestamp, the quote ran eight seconds behind real
time, and its previous close agreed exactly with the close stored here.

By default the live bar is **spliced onto the end of the series** before the
analysis runs, so the forecast is for the session *after* today rather than for
today, which has already started. A toggle on each report switches back to
completed closes only.

Two honest costs come with that, both stated on the page itself. Today's bar is
provisional — its close moves until 15:30 IST, so the probability drifts during
the session. And the walk-forward validation underneath still measures
completed sessions, which is the regime the model was fitted and tested in;
including an unfinished bar is an extrapolation beyond it. Where a symbol's
stored history ends before today, the page also says which sessions are missing
from the series the indicators were computed over, rather than letting a spliced
bar make a stale symbol look current.

**The hurdle beside the edge.** Each report shows the expected move next to what a
round trip actually costs — about 0.22% for equity delivery once STT, stamp duty,
exchange and SEBI charges and GST are counted, before DP charges and before
slippage. On most symbols the expected move is a small fraction of that, so the
report says plainly that acting on it loses money on average. This is usually the
decisive fact, and the page used to omit it entirely: it reported an edge without
reporting the bar that edge has to clear.

**Volatility leads.** The cards now open with how much the symbol actually moves,
because that is the part of the output with real predictive content — volatility
clusters, direction at daily frequency mostly does not. Direction and probability
are still there, one card along.

**Saying it in words.** Each report opens with a plain-English line: what it
concluded, for which dated session, and — when the headline and the track
record disagree — that they disagree. The jargon stays underneath for anyone
who wants it, but nobody should have to know what a Brier score is to learn
that a forecast is a coin flip.

**Naming the session.** "Next session" reads as "tomorrow", which on the
evening of 24 December 2026 was Christmas, with the next session three days
later. `build/nse_holidays.txt` carries the exchange's own circulars; the page
names the date when that list can vouch for it and stays vague when it cannot,
because a confidently wrong date is worse than a vague true one. The build
warns when the list is nearly exhausted.

**Conviction is measured from the base rate, not from 50%.** For a stock that
rises on 45.7% of days, 50% is not neutral — 45.7% is. A forecast of 44.1%
scored a 5.9-point edge against 50% and was labelled "moderate"; against the
base rate it is 1.6 points, which is "very low", and that is what it is worth.
The old measure flattered every symbol whose base rate sat far from even.

Historically the live price was for context only. It is deliberately kept out of the
forecast: the engine is fitted and validated on completed daily closes, and
feeding it a half-finished session would make the number move about during the
day while meaning less, and would invalidate the out-of-sample test the page
reports.

## Where the prices come from

| Source | Used for |
| --- | --- |
| [tilak999/NSE-Data-bank](https://github.com/tilak999/NSE-Data-bank) | NSE's own daily full bhavcopy — the most recent sessions, and NSE's official `CLOSE_PRICE` rather than the last traded price |
| [aswinv90/indian-historical-stock-price](https://github.com/aswinv90/indian-historical-stock-price) | ten-year history, adjusted for splits and bonuses |
| [BennyThadikaran/eod2_data](https://github.com/BennyThadikaran/eod2_data) | SME listings, ETFs and indices |

The bhavcopy is authoritative but **not** split-adjusted, so a recent bar is
accepted only when its `PREV_CLOSE` matches the close already held for the
session before it. That chain check doubles as a split detector: on the day a
split takes effect the chain breaks, the bar is refused, and the symbol keeps
its old last bar rather than silently acquiring a cliff in its chart.

`build/verify.py` runs before every deploy and fails the build rather than
publishing a bundle whose shards, symbol index and statistics disagree.

## Layout

```
index.html          the page
js/engine.js        indicators, walk-forward validation, analogs, calibration
js/app.js           UI, search wiring, the packed-series decoder
js/symbols.js       symbol search and former-name aliases
build/refresh.py    rebuilds data/ from the three mirrors
build/stats.js      reruns the engine over every symbol for the footer's figures
build/fetch_nse.sh  pulls recent sessions straight from NSE, ahead of the mirror
build/verify.py     pre-deploy consistency check
data/BUILD.json     build receipt: newest session, symbol counts, statistics
```

`data/` is generated at build time and deployed straight to Pages rather than
committed, so the repository does not grow by ~68 MB a day. Only the small
`data/BUILD.json` receipt is committed.
