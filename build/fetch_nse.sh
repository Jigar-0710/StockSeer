#!/usr/bin/env bash
# Pull recent sessions straight from NSE into the mirror's data directory.
#
# The GitHub mirror re-hosts NSE's daily bhavcopy but lags the close by about
# ten hours, so a session that ends at 15:30 IST only reaches it after
# midnight. NSE itself publishes within a couple of hours. This fetches those
# files directly and drops them in beside the mirror's, so the rebuild simply
# sees a newer session available.
#
# NSE discourages automated downloads and will sometimes refuse. That is not a
# failure worth stopping the build for: anything not fetched here is still
# picked up from the mirror on a later run. Every file is validated before it
# is allowed to land, so a refusal page can never be mistaken for prices.
set -uo pipefail
DEST="${1:?usage: fetch_nse.sh <mirror data dir>}"
DAYS="${2:-7}"
UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
JAR="$(mktemp)"; TMP="$(mktemp -d)"
trap 'rm -rf "$JAR" "$TMP"' EXIT

# NSE hands out a session cookie on the homepage and rejects archive requests without one
curl -sS --max-time 45 -A "$UA" -c "$JAR" \
     -H 'Accept: text/html,application/xhtml+xml' \
     https://www.nseindia.com/ -o /dev/null || echo "note: could not open NSE homepage for a cookie"

got=0
for i in $(seq 0 $((DAYS - 1))); do
  d=$(date -u -d "today - $i day" +%d%m%Y)
  iso=$(date -u -d "today - $i day" +%Y-%m-%d)
  out="$DEST/sec_bhavdata_full_${d}.csv"
  [ -s "$out" ] && continue                      # the mirror already has it
  tmp="$TMP/${d}.csv"
  code=$(curl -sS --max-time 90 -w '%{http_code}' -A "$UA" -b "$JAR" \
         -H 'Accept: */*' -H 'Referer: https://www.nseindia.com/all-reports' \
         "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${d}.csv" \
         -o "$tmp" 2>/dev/null) || code=000

  if [ "$code" != "200" ]; then
    echo "  $iso  not available from NSE (HTTP $code)"
    continue
  fi
  # A refusal page is small and is not a bhavcopy. Require the real header and
  # a plausible number of rows before this is allowed anywhere near the build.
  rows=$(wc -l < "$tmp")
  if ! head -1 "$tmp" | grep -q 'SYMBOL' || ! head -1 "$tmp" | grep -q 'CLOSE_PRICE' || [ "$rows" -lt 1000 ]; then
    echo "  $iso  rejected: not a bhavcopy (${rows} lines)"
    continue
  fi
  mv "$tmp" "$out"
  echo "  $iso  fetched from NSE (${rows} lines)"
  got=$((got + 1))
done
echo "fetched $got session(s) directly from NSE"

# NSE's list of every listed security, used to surface companies that listed
# too recently to have any history. Same cookie, same validation rule: a
# refusal page must never be mistaken for a securities list.
EQ_OUT="${3:-}"
if [ -n "$EQ_OUT" ]; then
  tmp="$TMP/EQUITY_L.csv"
  # NSE rate-limits, and two builds close together will see a 403. Retry a few
  # times before giving up, because the cost of giving up is a feature quietly
  # disappearing rather than an error anybody notices.
  got_eq=no
  for attempt in 1 2 3; do
    code=$(curl -sS --max-time 90 -w '%{http_code}' -A "$UA" -b "$JAR" \
           -H 'Accept: */*' -H 'Referer: https://www.nseindia.com/market-data/securities-available-for-trading' \
           "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv" \
           -o "$tmp" 2>/dev/null) || code=000
    rows=$(wc -l < "$tmp" 2>/dev/null || echo 0)
    if [ "$code" = "200" ] && head -1 "$tmp" | grep -q 'SYMBOL' \
       && head -1 "$tmp" | grep -qi 'DATE OF LISTING' && [ "$rows" -gt 1000 ]; then
      mv "$tmp" "$EQ_OUT"
      echo "equity list fetched (${rows} lines) on attempt $attempt"
      got_eq=yes
      break
    fi
    echo "equity list attempt $attempt: HTTP $code, ${rows} lines"
    sleep $((attempt * 20))
  done
  if [ "$got_eq" = "no" ]; then
    if [ -s "$EQ_OUT" ]; then
      echo "equity list unavailable; keeping the committed copy ($(wc -l < "$EQ_OUT") lines)"
    else
      echo "equity list unavailable and no committed copy - new listings will be skipped"
    fi
  fi
fi
