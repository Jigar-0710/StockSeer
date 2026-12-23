/* Interactive SVG price chart: close + EMAs, support/resistance, volume,
 * crosshair and tooltip. No chart library - it is a few hundred lines and
 * keeps the page light enough to open instantly on a phone.
 */
(function (g) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const el = (n, a = {}) => {
    const e = document.createElementNS(NS, n);
    for (const k in a) e.setAttribute(k, a[k]);
    return e;
  };
  const isF = Number.isFinite;

  function niceTicks(lo, hi, count = 5) {
    if (!isF(lo) || !isF(hi) || hi <= lo) return [lo];
    const raw = (hi - lo) / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
    return out;
  }
  const fmtPrice = v => Math.abs(v) >= 1000
    ? v.toLocaleString(undefined, { maximumFractionDigits: 0 })
    : v.toFixed(2);

  function render(host, opts) {
    const { dates, close, ema20, ema50, volume, support = [], resistance = [],
            bars = 180 } = opts;
    host.innerHTML = "";
    const n = Math.min(bars, close.length);
    const s = close.length - n;
    const D = dates.slice(s), C = close.slice(s);
    const E20 = (ema20 || []).slice(s), E50 = (ema50 || []).slice(s);
    const V = (volume || []).slice(s);

    const W = 760, H = 320, PL = 8, PR = 58, PT = 12, PB = 26, VH = 46;
    const plotH = H - PT - PB - VH;

    const vals = C.concat(E20.filter(isF), E50.filter(isF));
    const lvls = support.concat(resistance);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    for (const L of lvls) if (isF(L) && L > lo * 0.88 && L < hi * 1.12) { lo = Math.min(lo, L); hi = Math.max(hi, L); }
    const pad = (hi - lo) * 0.08 || 1;
    lo -= pad; hi += pad;

    const x = i => PL + (i * (W - PL - PR)) / Math.max(n - 1, 1);
    const y = v => PT + plotH - ((v - lo) / (hi - lo)) * plotH;
    const vmax = Math.max(...V.filter(isF), 1);
    const vy = v => H - PB - (v / vmax) * VH;

    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart",
                            preserveAspectRatio: "none", role: "img",
                            "aria-label": "price chart" });

    // horizontal gridlines + price axis
    for (const t of niceTicks(lo, hi, 5)) {
      svg.appendChild(el("line", { x1: PL, x2: W - PR, y1: y(t), y2: y(t), class: "grid" }));
      const lab = el("text", { x: W - PR + 6, y: y(t) + 4, class: "axis" });
      lab.textContent = fmtPrice(t);
      svg.appendChild(lab);
    }
    // date axis
    const nTick = Math.min(5, n);
    for (let k = 0; k < nTick; k++) {
      const i = Math.round((k * (n - 1)) / Math.max(nTick - 1, 1));
      const t = el("text", { x: x(i), y: H - 8, class: "axis mid" });
      t.textContent = (D[i] || "").slice(2, 7);
      svg.appendChild(t);
    }
    // support / resistance
    const band = (arr2, cls) => arr2.forEach(L => {
      if (!isF(L) || L < lo || L > hi) return;
      svg.appendChild(el("line", { x1: PL, x2: W - PR, y1: y(L), y2: y(L), class: cls }));
    });
    band(support, "lvl sup"); band(resistance, "lvl res");

    // volume
    const bw = Math.max(1, (W - PL - PR) / n - 0.6);
    V.forEach((v, i) => {
      if (!isF(v)) return;
      const up = i === 0 || C[i] >= C[i - 1];
      svg.appendChild(el("rect", { x: x(i) - bw / 2, y: vy(v), width: bw,
        height: Math.max(0, H - PB - vy(v)), class: "vol " + (up ? "u" : "d") }));
    });

    const path = (series, cls) => {
      let d = "", pen = false;
      series.forEach((v, i) => {
        if (!isF(v)) { pen = false; return; }
        d += (pen ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1) + " ";
        pen = true;
      });
      if (d) svg.appendChild(el("path", { d, class: cls }));
    };
    // area under price, then the lines
    let ad = `M ${x(0)} ${y(C[0])} `;
    C.forEach((v, i) => { ad += `L ${x(i).toFixed(1)} ${y(v).toFixed(1)} `; });
    ad += `L ${x(n - 1)} ${PT + plotH} L ${x(0)} ${PT + plotH} Z`;
    svg.appendChild(el("path", { d: ad, class: "area" }));
    path(E50, "line ema50"); path(E20, "line ema20"); path(C, "line price");

    // crosshair
    const cx = el("line", { class: "cross", x1: 0, x2: 0, y1: PT, y2: PT + plotH, opacity: 0 });
    const dot = el("circle", { r: 3.5, class: "dot", opacity: 0 });
    svg.appendChild(cx); svg.appendChild(dot);
    host.appendChild(svg);

    const tip = document.createElement("div");
    tip.className = "chart-tip";
    tip.style.opacity = "0";
    host.appendChild(tip);

    const move = evt => {
      const r = svg.getBoundingClientRect();
      const px = ((evt.touches ? evt.touches[0].clientX : evt.clientX) - r.left) / r.width * W;
      let i = Math.round(((px - PL) / (W - PL - PR)) * (n - 1));
      i = Math.max(0, Math.min(n - 1, i));
      cx.setAttribute("x1", x(i)); cx.setAttribute("x2", x(i)); cx.setAttribute("opacity", 1);
      dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(C[i])); dot.setAttribute("opacity", 1);
      tip.innerHTML = `<b>${D[i]}</b><br>close ${fmtPrice(C[i])}` +
        (isF(E20[i]) ? `<br><span class="k20">EMA20</span> ${fmtPrice(E20[i])}` : "") +
        (isF(E50[i]) ? `<br><span class="k50">EMA50</span> ${fmtPrice(E50[i])}` : "");
      tip.style.opacity = "1";
      const frac = x(i) / W;
      tip.style.left = Math.max(2, Math.min(r.width - 132, frac * r.width - 60)) + "px";
    };
    const leave = () => { cx.setAttribute("opacity", 0); dot.setAttribute("opacity", 0); tip.style.opacity = "0"; };
    svg.addEventListener("mousemove", move);
    svg.addEventListener("mouseleave", leave);
    svg.addEventListener("touchstart", move, { passive: true });
    svg.addEventListener("touchmove", move, { passive: true });
    svg.addEventListener("touchend", leave);
  }

  /* Distribution of next-day returns across the matched analogs. */
  function histogram(host, values, bins = 15) {
    host.innerHTML = "";
    if (!values || values.length < 3) return;
    const lo = Math.min(...values), hi = Math.max(...values);
    const span = (hi - lo) || 1;
    const counts = new Array(bins).fill(0);
    for (const v of values) counts[Math.min(bins - 1, Math.floor(((v - lo) / span) * bins))]++;
    const cmax = Math.max(...counts);
    const W = 420, H = 90, PB = 16;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "hist",
                            preserveAspectRatio: "none", role: "img",
                            "aria-label": "distribution of next-day moves" });
    const bw = W / bins;
    counts.forEach((c, i) => {
      const mid = lo + ((i + 0.5) / bins) * span;
      const h = (c / cmax) * (H - PB);
      svg.appendChild(el("rect", { x: i * bw + 0.6, y: H - PB - h,
        width: bw - 1.2, height: h, class: "hb " + (mid >= 0 ? "u" : "d") }));
    });
    if (lo < 0 && hi > 0) {
      const zx = ((0 - lo) / span) * W;
      svg.appendChild(el("line", { x1: zx, x2: zx, y1: 0, y2: H - PB, class: "zero" }));
    }
    const t1 = el("text", { x: 2, y: H - 3, class: "axis" });
    t1.textContent = (lo * 100).toFixed(1) + "%";
    const t2 = el("text", { x: W - 2, y: H - 3, class: "axis end" });
    t2.textContent = "+" + (hi * 100).toFixed(1) + "%";
    svg.appendChild(t1); svg.appendChild(t2);
    host.appendChild(svg);
  }

  g.SSChart = { render, histogram };
})(typeof window !== "undefined" ? window : globalThis);
