/* Symbol universe for search. The universe is whatever is actually bundled
 * (data/symbols.json), so every result has real data behind it and nothing is
 * a dead end. Three kinds: index, equity (NSE mainboard), sme (NSE Emerge).
 */
(function (g) {
  "use strict";
  let UNIVERSE = [];

  const WORD = /[a-z0-9&]+/g;
  const toks = s => (s.toLowerCase().match(WORD) || []);
  const norm = s => toks(s).join("");

  // Words that carry no identifying information in an Indian company name, so
  // a query of "limited" should not rank 2,000 companies equally.
  const STOP = new Set(["limited", "ltd", "the", "india", "indian", "company",
    "co", "corporation", "corp", "industries", "industry", "enterprises",
    "and", "of", "pvt", "private", "plc", "group"]);

  function ratio(a, b) {
    /* Similarity in 0..1, as the last-resort typo fallback. Uses the better of
     * a bigram overlap and an edit-distance ratio: bigrams alone are harsh on
     * transpositions ("relaince" vs "reliance" scores only 0.57), which would
     * drop real typos below the match threshold.
     */
    if (!a.length || !b.length) return 0;
    if (a === b) return 1;
    const bg = s => { const m = new Map();
      for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2);
        m.set(k, (m.get(k) || 0) + 1); } return m; };
    const A = bg(a), B = bg(b);
    let hit = 0, tot = 0;
    for (const [k, v] of A) { tot += v; hit += Math.min(v, B.get(k) || 0); }
    for (const v of B.values()) tot += v;
    const dice = tot ? 2 * hit / tot : 0;

    if (a.length > 64 || b.length > 64) return dice;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
                          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    const lev = 1 - prev[b.length] / Math.max(a.length, b.length);
    return Math.max(dice, lev);
  }

  function score(query, symbol, name) {
    const q = query.toLowerCase().trim();
    if (!q) return 0;
    const qn = norm(q), sym = symbol.toLowerCase(), symn = norm(symbol);
    const nm = name.toLowerCase();
    if (q === sym || qn === symn) return 1;
    if (nm === q) return 0.98;
    let best = 0;
    if (qn && symn.startsWith(qn))
      best = Math.max(best, 0.90 - 0.1 * (symn.length - qn.length) / Math.max(symn.length, 1));
    if (nm.startsWith(q)) best = Math.max(best, 0.88);
    if (qn && symn.includes(qn)) best = Math.max(best, 0.72);
    if (nm.includes(q)) best = Math.max(best, 0.70);

    // Word-prefix matching, ignoring filler words, so "tata motors" finds
    // "Tata Motors Passenger Vehicles Limited" and "bajaj fin" finds both
    // Bajaj Finance and Bajaj Finserv.
    const qt = toks(q).filter(t => !STOP.has(t));
    const nt = toks(name).filter(t => !STOP.has(t));
    if (qt.length && nt.length) {
      let hit = 0;
      for (const t of qt) if (nt.some(w => w.startsWith(t))) hit++;
      if (hit) {
        const cover = hit / qt.length;
        // a full cover of every query word is a strong signal; partial is weak
        best = Math.max(best, cover === 1 ? 0.84 : 0.50 + 0.25 * cover);
      }
    }
    best = Math.max(best, 0.62 * ratio(q, nm), 0.60 * ratio(qn, symn));
    return Math.min(best, 0.97);
  }

  // Former names, nicknames and demerger survivors people still search for.
  // NSE tickers change after a rename, demerger or rebrand, but habits do not.
  const ALIASES = {
    "zomato": "ETERNAL", "blinkit": "ETERNAL",
    "l&t": "LT", "larsen": "LT", "larsen and toubro": "LT", "l and t": "LT",
    "m and m": "M&M", "mahindra and mahindra": "M&M", "mahindra": "M&M",
    "hdfc": "HDFCBANK", "sbi": "SBIN", "state bank": "SBIN",
    "state bank of india": "SBIN",
    "infosys technologies": "INFY", "infosys": "INFY",
    "bajaj finserve": "BAJAJFINSV",
    "ril": "RELIANCE", "reliance industries": "RELIANCE",
    "maruti suzuki": "MARUTI", "airtel": "BHARTIARTL", "bharti": "BHARTIARTL",
    "vodafone idea": "IDEA", "vi": "IDEA", "one97": "PAYTM",
    "policy bazaar": "POLICYBZR", "policybazaar": "POLICYBZR",
    "paytm money": "PAYTM",
    // Tata Motors demerged: passenger vehicles kept the consumer-facing name
    "tata motors": "TMPV", "tatamotors": "TMPV", "tata motor": "TMPV",
    "tcs": "TCS", "tata consultancy": "TCS",
    "sensex": "SENSEX", "bse sensex": "SENSEX", "bse": "SENSEX",
    "vix": "INDIAVIX", "india vix": "INDIAVIX",
    "nifty50": "NIFTY", "nifty 50": "NIFTY", "bank nifty": "BANKNIFTY",
    "banknifty": "BANKNIFTY", "fin nifty": "FINNIFTY",
    "hul": "HINDUNILVR", "hindustan unilever": "HINDUNILVR",
    "lic": "LICI", "irctc": "IRCTC", "ongc": "ONGC",
  };

  // Indices first, then stocks, then ETFs, then SME — an SME microcap or a
  // fund tracker is rarely what someone typing three letters is after.
  const KIND_RANK = { index: 0, equity: 1, etf: 2, sme: 3 };

  function search(query, limit = 12, minScore = 0.34) {
    const out = [];
    const qkey = query.toLowerCase().trim();
    const alias = ALIASES[qkey];
    /* Carry the entry's own flags through: `nh` marks a symbol NSE lists
     * but for which no history exists here yet, and the report needs both
     * it and the listing date to explain itself. Rebuilding a partial
     * object here is how those were silently lost before. */
    const emit = (e, s) => out.push({ ...e, symbol: e.key, score: s });
    if (alias) {
      const hit = UNIVERSE.find(e => e.key === alias);
      if (hit) emit(hit, 1);
    }
    for (const e of UNIVERSE) {
      const s = score(query, e.key, e.name);
      if (s >= minScore) emit(e, s);
    }
    out.sort((a, b) => b.score - a.score ||
                       (KIND_RANK[a.kind] | 0) - (KIND_RANK[b.kind] | 0) ||
                       (b.n | 0) - (a.n | 0) ||
                       a.symbol.localeCompare(b.symbol));
    // An alias can also match on its own name, so drop repeats, best score first.
    const seen = new Set(), uniq = [];
    for (const m of out) {
      if (seen.has(m.symbol)) continue;
      seen.add(m.symbol);
      uniq.push(m);
      if (uniq.length >= limit) break;
    }
    return uniq;
  }

  function setUniverse(list) { UNIVERSE = list || []; }
  const all = () => UNIVERSE;

  g.SSSymbols = { search, score, setUniverse, all,
                  get count() { return UNIVERSE.length; } };
})(typeof window !== "undefined" ? window : globalThis);
