/* StockSeer — UI. Engine in engine.js, symbol universe in symbols.js. */
(function () {
  "use strict";
  // Bumped on every rebuild and appended to every data request, so a browser
  // that cached the previous bundle cannot keep serving its older prices.
  const BUILD = "202612230538";
  const E = window.SSEngine, S = window.SSSymbols, CH = window.SSChart;
  const $ = s => document.querySelector(s);
  const isF = Number.isFinite;
  const esc = s => String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (v, d = 1) => (v * 100).toFixed(d) + "%";
  const sgn = (v, d = 2) => (v >= 0 ? "+" : "") + (v * 100).toFixed(d) + "%";
  const num = v => Math.abs(v) >= 1000
    ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : v.toFixed(2);

  const state = { data: null, label: "", kind: "", analysis: null,
                 loaded: {}, shards: {}, newest: null, symbol: null, symKind: null };

  /* ------------------------------------------------------------ search */
  const input = $("#q"), resBox = $("#results");
  let cursor = -1, current = [];

  function renderResults(list) {
    current = list; cursor = -1;
    if (!list.length) { resBox.classList.add("hide"); return; }
    resBox.innerHTML = list.map((m, i) =>
      `<button data-i="${i}" role="option">
         <span class="sym">${esc(m.symbol)}</span>
         <span class="nm">${esc(m.name)}</span>
         <span class="kd">${esc(m.kind)}</span>
       </button>`).join("");
    resBox.classList.remove("hide");
    resBox.querySelectorAll("button").forEach(b =>
      b.addEventListener("click", () => choose(current[+b.dataset.i])));
  }
  input.addEventListener("input", () => {
    const q = input.value.trim();
    renderResults(q.length < 1 ? [] : S.search(q, 10));
  });
  input.addEventListener("keydown", e => {
    if (resBox.classList.contains("hide")) return;
    const btns = [...resBox.querySelectorAll("button")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      cursor = Math.max(0, Math.min(btns.length - 1, cursor + (e.key === "ArrowDown" ? 1 : -1)));
      btns.forEach((b, i) => b.classList.toggle("sel", i === cursor));
      btns[cursor].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(current[cursor >= 0 ? cursor : 0]);
    } else if (e.key === "Escape") resBox.classList.add("hide");
  });
  document.addEventListener("click", e => {
    if (!e.target.closest(".searchbar")) resBox.classList.add("hide");
  });

  // Series are stored as base64 zigzag varints: closes as integer-paise deltas,
  // open/high/low as paise offsets from the same bar's close, volume in lots of
  // 100, dates as day-offset deltas. Ten years of bars this way is about a
  // third the size of the plain delta-packed JSON it replaced, which is what
  // makes a 2,900-symbol bundle at 2,500 bars each practical.
  function bytes(b64) {
    const bin = atob(b64), n = bin.length, out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function varints(b64, n) {
    const b = bytes(b64), out = new Float64Array(n);
    let p = 0;
    for (let i = 0; i < n; i++) {
      let z = 0, shift = 1, byte;
      do { byte = b[p++]; z += (byte & 0x7f) * shift; shift *= 128; } while (byte & 0x80);
      // zigzag: even encodes +z/2, odd encodes -(z+1)/2
      out[i] = (z % 2) ? -((z + 1) / 2) : z / 2;
    }
    return out;
  }
  function unpack(j) {
    const n = j.n;
    const dt = varints(j.t, n), dC = varints(j.C, n), dV = varints(j.V, n);
    const oO = varints(j.O, n), oH = varints(j.H, n), oL = varints(j.L, n);
    const base = Date.parse(j.d0 + "T00:00:00Z");
    const date = new Array(n), open = new Array(n), high = new Array(n),
          low = new Array(n), close = new Array(n), volume = new Array(n);
    let c = 0, v = 0, off = 0;
    for (let i = 0; i < n; i++) {
      off += dt[i]; c += dC[i]; v += dV[i];
      date[i] = new Date(base + off * 86400000).toISOString().slice(0, 10);
      close[i] = c / 100;
      open[i] = (c + oO[i]) / 100;
      high[i] = (c + oH[i]) / 100;
      low[i] = (c + oL[i]) / 100;
      volume[i] = v * 100;
    }
    return { date, open, high, low, close, volume };
  }

  async function choose(m) {
    if (!m) return;
    input.value = m.symbol;
    resBox.classList.add("hide");
    state.symbol = m.symbol; state.symKind = m.kind;
    if (state.loaded[m.symbol]) {
      runAnalysis(state.loaded[m.symbol], `${m.symbol} — ${m.name}`, "real");
      return;
    }
    busy(`Loading ${m.symbol} — ${m.n.toLocaleString()} sessions of daily history…`);
    try {
      // Series are grouped into shards: an artifact may hold at most 512 files,
      // so one file per symbol would cap coverage at ~500. Each shard is about
      // 140 KB and is cached, so neighbouring symbols load instantly after.
      const id = "s" + String(m.s).padStart(3, "0");
      if (!state.shards[id]) {
        state.shards[id] = await (await fetch(`data/${id}.json?v=${BUILD}`)).json();
      }
      const packed = state.shards[id][m.symbol];
      if (!packed) throw new Error("series missing from its shard");
      const d = unpack(packed);
      state.loaded[m.symbol] = d;
      runAnalysis(d, `${m.symbol} — ${m.name}`, "real");
    } catch (err) {
      $("#report").innerHTML = `<div class="warn"><b>Could not load ${esc(m.symbol)}.</b><br>
        ${esc(err.message)}</div>`;
    }
  }

  /* --------------------------------------------------------------- CSV */
  function splitCSVLine(line) {
    // Proper quoted-field splitting: NSE's export wraps numbers that contain
    // thousands separators in quotes ("2,345.00"), so a plain split(",") tears
    // every row apart.
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
        } else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(s => s.trim());
  }

  const toNum = s => {
    if (s === undefined || s === null) return NaN;
    const t = String(s).replace(/[,\s\u00a0]/g, "").replace(/[₹$]/g, "");
    return t === "" || t === "-" ? NaN : parseFloat(t);
  };

  function parseCSV(text, name) {
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 3) throw new Error("file has too few rows");
    const head = splitCSVLine(lines[0]).map(h => h.toLowerCase().trim());
    const find = names => head.findIndex(h => names.includes(h));
    const iD = find(["date", "timestamp", "time", "datetime"]);
    const iO = find(["open", "open price"]);
    const iH = find(["high", "high price"]);
    const iL = find(["low", "low price"]);
    // NSE exports carry both "ltp" and "close"; prefer a real close.
    let iC = find(["close", "close price"]);
    if (iC < 0) iC = find(["adj close", "adj_close", "last", "ltp", "last price"]);
    const iV = find(["volume", "vol", "shares traded", "total traded quantity"]);
    if (iC < 0 || iH < 0 || iL < 0)
      throw new Error("need columns: date, open, high, low, close (volume optional)");

    const d = { date: [], open: [], high: [], low: [], close: [], volume: [] };
    for (let k = 1; k < lines.length; k++) {
      const c = splitCSVLine(lines[k]);
      const close = toNum(c[iC]);
      if (!isF(close) || close <= 0) continue;
      const hi = toNum(c[iH]), lo = toNum(c[iL]);
      const op = iO >= 0 ? toNum(c[iO]) : close;
      if (!isF(hi) || !isF(lo) || hi < lo) continue;
      d.date.push(iD >= 0 ? c[iD] : String(k));
      d.open.push(isF(op) ? op : close);
      d.high.push(hi); d.low.push(lo); d.close.push(close);
      const v = iV >= 0 ? toNum(c[iV]) : 0;
      d.volume.push(isF(v) ? v : 0);
    }
    if (d.close.length < 60)
      throw new Error(`only ${d.close.length} usable rows — need at least 60`);

    // Newest-first exports (NSE does this) must be flipped to chronological.
    const t0 = Date.parse(d.date[0]), t1 = Date.parse(d.date[d.date.length - 1]);
    const reversed = (isF(t0) && isF(t1)) ? t0 > t1
                                          : d.date[0] > d.date[d.date.length - 1];
    if (reversed) for (const k of Object.keys(d)) d[k].reverse();
    return d;
  }

  function handleFile(file) {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const d = parseCSV(rd.result, file.name);
        const sym = file.name.replace(/\.(csv|txt)$/i, "").toUpperCase();
        state.loaded[sym] = d;
        runAnalysis(d, sym, "uploaded");
      } catch (err) {
        $("#drop").innerHTML = `<b class="down">Could not read that file.</b><br>
          ${esc(err.message)}<br><span class="dim">Expected a header row with
          date, open, high, low, close and optionally volume.</span>`;
      }
    };
    rd.readAsText(file);
  }
  const drop = $("#drop");
  ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => {
    e.preventDefault(); drop.classList.add("over");
  }));
  ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => {
    e.preventDefault(); drop.classList.remove("over");
  }));
  drop.addEventListener("drop", e => {
    const f = e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  $("#file").addEventListener("change", e => {
    if (e.target.files[0]) handleFile(e.target.files[0]);
  });

  /* ---------------------------------------------------------- analysis */
  // The page runs inside a frame whose outer container we cannot scroll, so
  // instead of scrolling to the result we put the result where the chooser was.
  function showChooser(on) {
    const sec = $("#loadsec");
    if (sec) sec.classList.toggle("hide", !on);
    $("#changebar").classList.toggle("hide", on);
  }
  $("#changedata").addEventListener("click", () => {
    showChooser(true);
    $("#report").classList.add("hide");
    input.value = "";
    input.focus();
  });

  function busy(msg) {
    showChooser(false);
    $("#report").classList.remove("hide");
    $("#report").innerHTML = `<div class="panel"><span class="spin"></span>${esc(msg)}</div>`;
  }

  function runAnalysis(d, label, kind) {
    state.data = d; state.label = label; state.kind = kind;
    busy(`Analysing ${label} — ${d.close.length.toLocaleString()} sessions, walk-forward validation…`);
    // let the browser paint the spinner before the main thread blocks
    setTimeout(() => {
      let a;
      try {
        a = E.analyse(d, { costBps: 5, allowShort: true });
      } catch (err) {
        $("#report").innerHTML = `<div class="warn"><b>Analysis failed.</b><br>${esc(err.message)}</div>`;
        return;
      }
      state.analysis = a;
      renderReport(a, d, label, kind);
    }, 30);
  }

  /* ---------------------------------------------------------- live price */
  /* Shown only when js/config.js names a relay. The quote is deliberately kept
   * OUT of the forecast: the engine is fitted and validated on completed daily
   * closes, so splicing in a session that has not closed would make the output
   * drift through the day while meaning less, and would invalidate the
   * out-of-sample test reported below it.
   *
   * When it cannot get a price it says why rather than rendering nothing. A
   * feature that fails invisibly is indistinguishable from one that was never
   * built, which is the wrong failure mode on a page whose whole purpose is
   * not overstating what it knows. */

  const YAHOO_INDEX = {
    NIFTY: "^NSEI", BANKNIFTY: "^NSEBANK", SENSEX: "^BSESN", INDIAVIX: "^INDIAVIX",
  };

  function liveTicker(sym, symKind) {
    if (symKind === "index") return YAHOO_INDEX[sym] || null;
    if (/-SME$/.test(sym)) return null;
    return sym + ".NS";
  }

  function liveNote(box, why) {
    box.innerHTML = `<span class="mut">No live price: ${esc(why)}. The forecast below
      is unaffected — it is computed from completed daily closes.</span>`;
    box.classList.remove("hide");
  }

  const IST = { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false };

  async function liveQuote(sym, symKind, lastDate, lastClose) {
    const box = $("#livequote");
    if (!box) return;
    box.classList.add("hide");

    let relay = (window.SSConfig || {}).quoteRelay;
    if (!relay) return;                        // not configured: say nothing at all
    /* Accept the address as people actually copy it. Cloudflare shows the host
     * without a scheme, and a scheme-less string here would be read as a path
     * on this site, producing a 404 that looks like a broken relay. */
    relay = String(relay).trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(relay)) relay = "https://" + relay.replace(/^\/+/, "");
    const tkr = liveTicker(sym, symKind);
    if (!tkr) return liveNote(box, symKind === "index"
      ? "no live feed is mapped for this index"
      : "SME counters are not quoted by the upstream feed");

    let j;
    try {
      const r = await fetch(relay + (relay.includes("?") ? "&" : "?") +
                            "symbol=" + encodeURIComponent(tkr));
      j = await r.json();
      if (!r.ok) return liveNote(box, "the relay returned HTTP " + r.status +
                                      (j && j.error ? " (" + String(j.error).slice(0, 60) + ")" : ""));
    } catch (e) {
      return liveNote(box, "the relay could not be reached (" +
                           String((e && e.message) || e).slice(0, 80) + ")");
    }

    const m = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta;
    const px = parseFloat(m && m.regularMarketPrice);
    if (!isF(px)) return liveNote(box, "the feed returned no price for this symbol");

    const prev = isF(parseFloat(m.chartPreviousClose)) ? parseFloat(m.chartPreviousClose) : lastClose;
    const ch = prev ? px / prev - 1 : 0;
    const cls = ch > 0 ? "up" : ch < 0 ? "down" : "flat";

    const t = parseFloat(m.regularMarketTime);
    const per = m.currentTradingPeriod && m.currentTradingPeriod.regular;
    const open = isF(t) && per && t >= per.start && t < per.end;
    const stamp = isF(t) ? new Date(t * 1000).toLocaleTimeString("en-GB", IST) + " IST" : "";

    /* The feed's previous close and the close stored here describe the same
     * session, so a disagreement is information: either the bundle is behind,
     * or a corporate action has rebased one of them. Say so rather than
     * quietly showing a percentage computed off a mismatched base. */
    const drift = isF(prev) && isF(lastClose) && Math.abs(prev - lastClose) > 0.005 + 0.001 * lastClose;

    box.innerHTML =
      `<b>${open ? "Live" : "Last traded"} ${num(px)}</b>
       <span class="${cls}">${ch >= 0 ? "+" : ""}${(ch * 100).toFixed(2)}%</span>
       <span class="mut">against the previous close of ${num(prev)}${
         stamp ? " · " + esc(stamp) : ""}${open ? "" : " · market closed"}.</span>` +
      (open
        ? `<br><span class="mut">Today's session has not closed, so it has no close yet.
           Everything below is computed from the ${esc(lastDate)} close, which is what the
           engine was fitted and tested on.</span>`
        : "") +
      (drift
        ? `<br><span class="mut">Note: the feed puts the previous close at ${num(prev)},
           while the history here holds ${num(lastClose)} for ${esc(lastDate)}. The bundled
           history is probably a session behind, or this symbol has had a corporate
           action.</span>`
        : "");
    box.classList.remove("hide");
  }

  function renderReport(a, d, label, kind) {
    const b = a.backtest;
    const tone = a.direction.startsWith("up") ? "up"
      : a.direction.startsWith("down") ? "down" : "flat";
    const lastDate = d.date[d.date.length - 1];

    let banner = kind === "uploaded"
      ? `<div class="note"><b>Your uploaded file.</b> Parsed
         ${d.close.length} sessions from the CSV.</div>` : "";
    // Not every symbol is equally current: NSE mainboard prices come from a
    // mirror that updates daily, SME listings, ETFs and most indices from one
    // that updates weekly. Saying "through <date>" once is not enough — if this
    // symbol lags the rest of the bundle, say so where the numbers are.
    if (kind !== "uploaded" && state.newest && lastDate < state.newest) {
      const miss = Math.round((Date.parse(state.newest) - Date.parse(lastDate)) / 86400000 * 5 / 7);
      banner += `<div class="warn"><b>This symbol is about ${miss} session${miss === 1 ? "" : "s"}
        behind the rest of the bundle.</b> Its last close is ${esc(lastDate)}; most
        symbols here run to ${esc(state.newest)}. SME listings, ETFs, very recent
        listings and most indices come from a mirror that only refreshes weekly;
        established NSE mainboard stocks come from one that updates daily. Everything below is computed from prices up to
        ${esc(lastDate)}.</div>`;
    }

    const warn = a.warnings.map(w => `<div class="warn">${esc(w)}</div>`).join("");

    let trust;
    if (!b) {
      trust = `<div class="warn">Not enough history to validate. Treat the number
        above as a description of the chart, not a forecast.</div>`;
    } else {
      const ok = b.significant;
      trust = `
      <div class="note">
        Tested on <b>${b.n}</b> out-of-sample sessions, each predicted by a model
        fitted only on earlier bars.<br>
        AUC <b>${b.auc.toFixed(3)}</b> <span class="dim">(0.50 = coin flip)</span>,
        p = ${b.aucP < 1e-4 ? b.aucP.toExponential(2) : b.aucP.toFixed(4)} &rarr;
        <b class="${ok ? "up" : "down"}">${ok ? "edge is distinguishable from chance"
          : "no edge beyond chance"}</b>.
      </div>
      <div class="cards">
        ${card("Hit rate", pct(b.hitRate), `vs ${pct(Math.max(b.baseRate, 1 - b.baseRate))} baseline`)}
        ${card("Brier (calibrated)", b.brierCal.toFixed(4),
               `skill ${b.brierSkillCal >= 0 ? "+" : ""}${b.brierSkillCal.toFixed(4)}`)}
        ${card("Signal CAGR", sgn(b.strategy.cagr, 1), `buy &amp; hold ${sgn(b.strategy.bhCagr, 1)}`)}
        ${card("Signal Sharpe", b.strategy.sharpe.toFixed(2), `B&amp;H ${b.strategy.bhSharpe.toFixed(2)}`)}
      </div>
      ${b.calibration.length ? `
      <h2>Calibration — predicted vs realised</h2>
      <div class="panel"><table><thead><tr><th>predicted P(up)</th>
        <th class="r">actually rose</th><th class="r">sessions</th></tr></thead><tbody>
        ${b.calibration.map(c => `<tr><td class="mono">${pct(c.meanP)}</td>
          <td class="r">${pct(c.realised)}</td><td class="r">${c.n}</td></tr>`).join("")}
      </tbody></table></div>` : ""}
      ${!ok ? `<div class="note" style="margin-top:10px">Because that edge is not
        significant, the probability above was pulled back toward this series'
        base rate. The tool is declining to guess.</div>` : ""}`;
    }

    const comp = a.components;
    const compRows = [
      ["Learned model", comp.model], ["Historical analogs", comp.analog],
      ["Indicator rules", comp.ta],
    ].filter(r => isF(r[1]))
     .map(r => `<tr><td>${r[0]}</td><td class="r">${pct(r[1])}</td></tr>`).join("");

    const an = a.analog;
    const pats = a.patterns.length ? a.patterns.map(p => {
      const col = p.dir > 0 ? "var(--up)" : p.dir < 0 ? "var(--down)" : "var(--flat)";
      return `<div class="pat"><span class="dotmark" style="background:${col}"></span>
        <span><b>${esc(p.name)}</b> <span class="mut">— ${esc(p.note)}</span></span></div>`;
    }).join("") : `<div class="mut">none on the last bar</div>`;

    $("#report").innerHTML = `
      ${banner}${warn}
      <div style="display:flex;justify-content:space-between;align-items:baseline;
                  gap:12px;flex-wrap:wrap;margin-top:4px">
        <h3 style="font-size:19px">${esc(label)}</h3>
        <span class="mut" style="font-size:13px">through ${esc(lastDate)} ·
          last close <span class="mono">${num(a.lastClose)}</span> ·
          ${d.close.length} sessions</span>
      </div>
      <div id="livequote" class="note hide" style="margin-top:10px"></div>

      <div class="cards">
        ${card("P(up next session)", `<span class="${tone}">${pct(a.pUp)}</span>`,
               `base rate ${pct(a.baseRate)}`,
               `<div class="gauge"><i style="width:${(a.pUp * 100).toFixed(1)}%"></i></div>`)}
        ${card("Direction", `<span class="${tone}">${esc(a.direction.split(" /")[0])}</span>`,
               esc(a.conviction))}
        ${card("Expected move", `${a.expMovePct >= 0 ? "+" : ""}${a.expMovePct.toFixed(2)}%`,
               `1-day σ ${(a.sigma * 100).toFixed(2)}%`)}
        ${card("68% range", `${num(a.band68[0])}–${num(a.band68[1])}`,
               `95%: ${num(a.band95[0])}–${num(a.band95[1])}`, "", true)}
      </div>

      <h2>Price, moving averages and levels</h2>
      <div class="chart-wrap"><div id="chart"></div>
        <div class="legend">
          <span><i style="background:var(--accent)"></i>close</span>
          <span><i style="background:#e0a040"></i>EMA 20</span>
          <span><i style="background:var(--dim)"></i>EMA 50</span>
          <span><i style="background:var(--down)"></i>resistance</span>
          <span><i style="background:var(--up)"></i>support</span>
        </div>
      </div>

      <h2>How much to trust this</h2>
      ${trust}

      <h2>What drove it</h2>
      <div class="grid2">
        <div class="panel"><table class="kv"><tbody>
          ${compRows}
          <tr><td>Raw blend &rarr; calibrated</td>
              <td class="r">${pct(comp.blendRaw)} &rarr; ${pct(comp.afterShrink)}</td></tr>
          ${comp.plattB !== null ? `<tr><td>Calibration slope</td>
              <td class="r">${comp.plattB.toFixed(3)}</td></tr>` : ""}
          <tr><td>Regime</td><td class="r">${esc(a.regime.trend)}, vol ${esc(a.regime.vol)}</td></tr>
        </tbody></table>
        <div class="dim" style="font-size:12px;margin-top:8px">
          A calibration slope near 0 means the blend did not generalise, so the
          output was pushed back to the base rate; near 1 means it passed through.
        </div></div>
        <div class="panel">
          <h3 style="font-size:13px;text-transform:uppercase;letter-spacing:.07em;
                     color:var(--mut)">Candlestick patterns</h3>
          ${pats}
          <h3 style="font-size:13px;text-transform:uppercase;letter-spacing:.07em;
                     color:var(--mut);margin-top:14px">Levels</h3>
          <div style="font-size:13.5px">
            <div><span class="mut">Resistance</span>
              <span class="mono"> ${a.levels.resistance.map(num).join(", ") || "—"}</span></div>
            <div><span class="mut">Support</span>
              <span class="mono"> ${a.levels.support.map(num).join(", ") || "—"}</span></div>
            <div class="dim" style="margin-top:6px">Pivot
              <span class="mono">${num(a.levels.pivots.P)}</span> ·
              R1 <span class="mono">${num(a.levels.pivots.R1)}</span> ·
              S1 <span class="mono">${num(a.levels.pivots.S1)}</span></div>
          </div>
        </div>
      </div>

      ${an ? `
      <h2>Closest historical analogs</h2>
      <div class="panel">
        <p class="mut" style="margin-top:0;font-size:13.5px">
          The ${an.n} windows out of ${an.pool} whose shape most resembles the last
          10 sessions. They rose next day <b class="${an.upRate > an.baseRate ? "up" : "down"}">
          ${pct(an.upRate, 0)}</b> of the time, against a ${pct(an.baseRate, 0)} base
          rate — an edge of ${sgn(an.upRate - an.baseRate, 0)}. Mean next-day move
          ${sgn(an.meanNext)}, median ${sgn(an.medianNext)}.
        </p>
        <div id="hist"></div>
        <div class="dim" style="font-size:11.5px;text-align:center;margin:2px 0 10px">
          distribution of what happened the next day
        </div>
        <table><thead><tr><th>date</th><th class="r">distance</th>
          <th class="r">next day</th></tr></thead><tbody>
          ${an.hits.slice(0, 8).map(h => `<tr>
            <td class="mono">${esc(d.date[h.i])}</td>
            <td class="r">${h.dist.toFixed(3)}</td>
            <td class="r ${h.next >= 0 ? "up" : "down"}">${sgn(h.next)}</td></tr>`).join("")}
        </tbody></table>
      </div>` : ""}

      <div class="note" style="margin-top:24px">
        <b>Not investment advice.</b> Next-day direction is close to random; treat
        any probability near 50% as no information. Backtests flatter — no
        slippage, no impact, perfect closing fills.
      </div>`;

    const e20 = E.ema(d.close, 20), e50 = E.ema(d.close, 50);
    CH.render($("#chart"), {
      dates: d.date, close: d.close, ema20: e20, ema50: e50, volume: d.volume,
      support: a.levels.support, resistance: a.levels.resistance, bars: 180,
    });
    if (an) CH.histogram($("#hist"), an.hits.map(h => h.next));

    // asked for last, so a blocked or slow lookup never delays the report
    if (kind === "real" && state.symbol)
      liveQuote(state.symbol, state.symKind, lastDate, a.lastClose);
  }

  function card(lbl, val, foot, extra = "", small = false) {
    return `<div class="card"><div class="lbl">${lbl}</div>
      <div class="val${small ? " sm" : ""}">${val}</div>
      <div class="foot">${foot}</div>${extra}</div>`;
  }

  window.SSApp = { parseCSV, splitCSVLine };   // exposed for testing

  /* ---------------------------------------------------------- startup */
  // A quick-pick runs straight away rather than just filling the box.
  $("#chips").querySelectorAll(".chip").forEach(c =>
    c.addEventListener("click", () => {
      const hits = S.search(c.textContent.trim(), 1);
      if (hits.length) choose(hits[0]);
    }));

  // The footer quotes exact validation figures. They are written into
  // data/BUILD.json by the rebuild, which reruns the engine over every bundled
  // symbol, so the page never states a number the data no longer supports.
  fetch(`data/BUILD.json?v=${BUILD}`).then(r => r.json()).then(b => {
    const put = (id, v) => { const e = document.getElementById(id);
                             if (e && v !== undefined && v !== null) e.textContent = v; };
    const N = v => Number(v).toLocaleString();
    const st = b.stats || {}, k = b.kinds || {};
    put("st-symbols", N(b.symbols)); put("st-symbols2", N(b.symbols));
    put("st-auc", st.meanAuc !== undefined ? Number(st.meanAuc).toFixed(4) : null);
    put("st-bars", st.meanBars !== undefined ? N(st.meanBars) : null);
    put("st-sig", st.significant !== undefined ? N(st.significant) : null);
    put("st-nval", st.validated !== undefined ? N(st.validated) : null);
    put("st-exp", st.expectedByChance !== undefined ? N(st.expectedByChance) : null);
    put("st-short", st.tooShort !== undefined ? N(st.tooShort) : null);
    put("st-eq", N(k.equity)); put("st-sme", N(k.sme));
    put("st-etf", N(k.etf)); put("st-idx", N(k.index));
    put("st-rejected", b.rejected !== undefined ? N(b.rejected) : null);
    put("st-current", b.atNewest !== undefined ? N(b.atNewest) : null);
    put("st-newest", b.newest);
    put("st-built", b.built ? String(b.built).slice(0, 10) : null);
  }).catch(() => {});

  fetch(`data/symbols.json?v=${BUILD}`).then(r => r.json()).then(list => {
    S.setUniverse(list);
    // Use the most common last-session date, not the newest: a couple of
    // symbols run a session ahead and quoting those would overstate how
    // current the whole bundle is.
    const tally = {};
    for (const x of list) tally[x.last] = (tally[x.last] || 0) + 1;
    const last = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0];
    state.newest = last;   // the modal session: what "current" means here
    const n = k => list.filter(x => x.kind === k).length;
    const eq = n("equity"), sme = n("sme"), etf = n("etf"), ix = n("index");
    $("#symcount").textContent = list.length.toLocaleString();
    $("#datameta").textContent =
      `${eq.toLocaleString()} NSE stocks, ${sme} SME, ${etf} ETFs and ${ix} indices · ` +
      `most prices through ${last}`;

    // Staleness is measured against the viewer's own clock, so the warning
    // appears by itself as the snapshot ages — nobody has to remember to add it.
    const days = Math.floor((Date.now() - Date.parse(last + "T12:00:00Z")) / 86400000);
    const sessions = Math.max(0, Math.round(days * 5 / 7));
    const box = $("#stale");
    if (days >= 3) {
      box.className = "warn";
      box.innerHTML = `<b>These prices are ${days} days old</b> — roughly
        ${sessions} trading session${sessions === 1 ? "" : "s"} behind. This is a
        fixed snapshot taken on ${esc(last)}, not a live feed: the history is
        baked in at build time and only changes when the page is rebuilt.
        Everything below is computed from prices up to that date. A live price,
        where one is shown, sits beside the symbol and is never fed into the
        forecast.`;
      box.classList.remove("hide");
    } else {
      box.className = "note";
      box.innerHTML = `History is a fixed snapshot through <b>${esc(last)}</b> and the
        forecast is computed from it; any live price shown is separate from that.`;
      box.classList.remove("hide");
    }

    input.disabled = false;
    input.placeholder = "Search a company or index — e.g. Tata Motors, Infosys, Bank Nifty";
  }).catch(() => {
    $("#datameta").textContent = "could not load the symbol list";
  });
})();
