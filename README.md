# StockSeer

Next-session outlook for NSE stocks, SME listings, ETFs and indices — ten years
of real daily price history, technical analysis, historical chart analogs, and
an honest read on whether the signal has ever actually worked.

**Live site:** https://jigar-0710.github.io/StockSeer/

Not investment advice. An educational tool.

## How it stays current

A hosted page cannot fetch prices by itself, so the data is baked in at build
time. [`.github/workflows/refresh.yml`](.github/workflows/refresh.yml) rebuilds
it on GitHub's machines each weekday morning (02:03 UTC / 07:33 IST, Tue–Sat)
and redeploys the site, so the page tracks the last completed session without
anyone doing anything. You can also run it by hand from the **Actions** tab.

Nothing here is ever intraday: no source publishes a session's closes until
that session has finished.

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
build/verify.py     pre-deploy consistency check
data/BUILD.json     build receipt: newest session, symbol counts, statistics
```

`data/` is generated at build time and deployed straight to Pages rather than
committed, so the repository does not grow by ~68 MB a day. Only the small
`data/BUILD.json` receipt is committed.
