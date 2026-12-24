/* StockSeer engine — browser port of the validated Python implementation.
 *
 * Mirrors stockseer/{indicators,features,model,forecast,backtest,patterns}.py.
 * Numerically cross-checked against the Python original on identical data;
 * see the "parity" note in the About panel.
 *
 * Conventions kept from the Python: warm-up periods are NaN rather than
 * back-filled, Wilder smoothing is seeded from the first n valid observations,
 * and every signal is causal (bar t uses only bars <= t).
 */
(function (global) {
  "use strict";

  const nan = NaN;
  const isF = Number.isFinite;

  /* ---------------------------------------------------------------- utils */
  const arr = (n, v = nan) => new Array(n).fill(v);
  const last = a => a[a.length - 1];

  function mean(a) {
    let s = 0, k = 0;
    for (const x of a) if (isF(x)) { s += x; k++; }
    return k ? s / k : nan;
  }
  function std(a, ddof = 0) {
    const v = a.filter(isF), m = mean(v);
    if (v.length - ddof <= 0) return nan;
    let s = 0;
    for (const x of v) s += (x - m) * (x - m);
    return Math.sqrt(s / (v.length - ddof));
  }
  function quantile(sorted, q) {
    if (!sorted.length) return nan;
    const p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
    return lo === hi ? sorted[lo] : sorted[lo] + (p - lo) * (sorted[hi] - sorted[lo]);
  }

  /* --------------------------------------------------------- smoothing */
  function rma(src, n) {
    // Wilder's RMA, seeded with the mean of the first n *valid* points.
    const out = arr(src.length);
    let first = -1;
    for (let i = 0; i < src.length; i++) if (isF(src[i])) { first = i; break; }
    if (first < 0 || first + n > src.length) return out;
    let acc = 0;
    for (let i = first; i < first + n; i++) acc += src[i];
    out[first + n - 1] = acc / n;
    const k = 1 / n;
    for (let i = first + n; i < src.length; i++) {
      const prev = out[i - 1];
      out[i] = isF(src[i]) ? prev + k * (src[i] - prev) : prev;
    }
    return out;
  }
  function ema(src, n) {
    const out = arr(src.length), a = 2 / (n + 1);
    let seen = 0, prev = nan;
    for (let i = 0; i < src.length; i++) {
      if (!isF(src[i])) { out[i] = prev; continue; }
      seen++;
      prev = seen === 1 ? src[i] : prev + a * (src[i] - prev);
      if (seen >= n) out[i] = prev;
    }
    return out;
  }
  function sma(src, n) {
    const out = arr(src.length);
    let s = 0, c = 0;
    for (let i = 0; i < src.length; i++) {
      if (isF(src[i])) { s += src[i]; c++; }
      if (i >= n) { if (isF(src[i - n])) { s -= src[i - n]; c--; } }
      if (i >= n - 1 && c === n) out[i] = s / n;
    }
    return out;
  }
  function rollStd(src, n, ddof = 0) {
    const out = arr(src.length);
    for (let i = n - 1; i < src.length; i++) {
      const w = src.slice(i - n + 1, i + 1);
      if (w.every(isF)) out[i] = std(w, ddof);
    }
    return out;
  }
  function rollMax(src, n) {
    const out = arr(src.length);
    for (let i = n - 1; i < src.length; i++) {
      const w = src.slice(i - n + 1, i + 1);
      if (w.every(isF)) out[i] = Math.max(...w);
    }
    return out;
  }
  function rollMin(src, n) {
    const out = arr(src.length);
    for (let i = n - 1; i < src.length; i++) {
      const w = src.slice(i - n + 1, i + 1);
      if (w.every(isF)) out[i] = Math.min(...w);
    }
    return out;
  }
  function rollSum(src, n) {
    const out = arr(src.length);
    for (let i = n - 1; i < src.length; i++) {
      const w = src.slice(i - n + 1, i + 1);
      if (w.every(isF)) out[i] = w.reduce((a, b) => a + b, 0);
    }
    return out;
  }

  /* -------------------------------------------------------- indicators */
  function rsi(close, n = 14) {
    const g = arr(close.length), l = arr(close.length);
    for (let i = 1; i < close.length; i++) {
      const d = close[i] - close[i - 1];
      g[i] = d > 0 ? d : 0;
      l[i] = d < 0 ? -d : 0;
    }
    const ag = rma(g, n), al = rma(l, n), out = arr(close.length);
    for (let i = 0; i < close.length; i++) {
      if (!isF(ag[i])) continue;
      if (al[i] === 0) { out[i] = 100; continue; }
      if (ag[i] === 0) { out[i] = 0; continue; }
      out[i] = 100 - 100 / (1 + ag[i] / al[i]);
    }
    return out;
  }
  function macd(close, f = 12, s = 26, sig = 9) {
    const ef = ema(close, f), es = ema(close, s);
    const line = close.map((_, i) => (isF(ef[i]) && isF(es[i])) ? ef[i] - es[i] : nan);
    const signal = ema(line, sig);
    const hist = line.map((v, i) => (isF(v) && isF(signal[i])) ? v - signal[i] : nan);
    return { line, signal, hist };
  }
  function trueRange(high, low, close) {
    const out = arr(close.length);
    for (let i = 1; i < close.length; i++) {
      const pc = close[i - 1];
      out[i] = Math.max(high[i] - low[i], Math.abs(high[i] - pc), Math.abs(low[i] - pc));
    }
    return out;                       // index 0 stays NaN, as in the Python
  }
  const atr = (h, l, c, n = 14) => rma(trueRange(h, l, c), n);

  function adx(high, low, close, n = 14) {
    const N = close.length, pdm = arr(N, 0), mdm = arr(N, 0);
    for (let i = 1; i < N; i++) {
      const up = high[i] - high[i - 1], dn = low[i - 1] - low[i];
      pdm[i] = (up > dn && up > 0) ? up : 0;
      mdm[i] = (dn > up && dn > 0) ? dn : 0;
    }
    pdm[0] = nan; mdm[0] = nan;
    const trn = rma(trueRange(high, low, close), n);
    const rp = rma(pdm, n), rm = rma(mdm, n);
    const pdi = arr(N), mdi = arr(N), dx = arr(N);
    for (let i = 0; i < N; i++) {
      if (!isF(trn[i]) || trn[i] === 0) continue;
      pdi[i] = 100 * rp[i] / trn[i];
      mdi[i] = 100 * rm[i] / trn[i];
      const sum = pdi[i] + mdi[i];
      if (sum > 0) dx[i] = 100 * Math.abs(pdi[i] - mdi[i]) / sum;
    }
    return { adx: rma(dx, n), pdi, mdi };
  }
  function bollinger(close, n = 20, k = 2) {
    const mid = sma(close, n), sd = rollStd(close, n, 0);
    const up = arr(close.length), lo = arr(close.length), pb = arr(close.length);
    for (let i = 0; i < close.length; i++) {
      if (!isF(mid[i])) continue;
      up[i] = mid[i] + k * sd[i];
      lo[i] = mid[i] - k * sd[i];
      const w = up[i] - lo[i];
      if (w > 0) pb[i] = (close[i] - lo[i]) / w;
    }
    return { mid, upper: up, lower: lo, pctB: pb };
  }
  function stochastic(high, low, close, k = 14, d = 3, smooth = 3) {
    const hh = rollMax(high, k), ll = rollMin(low, k);
    const fast = close.map((c, i) => {
      const r = hh[i] - ll[i];
      return (isF(r) && r > 0) ? 100 * (c - ll[i]) / r : nan;
    });
    const slowK = sma(fast, smooth);
    return { k: slowK, d: sma(slowK, d) };
  }
  function obv(close, vol) {
    const out = arr(close.length);
    let acc = 0;
    out[0] = 0;
    for (let i = 1; i < close.length; i++) {
      const s = Math.sign(close[i] - close[i - 1]);
      acc += s * (vol[i] || 0);
      out[i] = acc;
    }
    return out;
  }
  function mfi(high, low, close, vol, n = 14) {
    const N = close.length, up = arr(N, 0), dn = arr(N, 0);
    const tp = close.map((c, i) => (high[i] + low[i] + c) / 3);
    for (let i = 1; i < N; i++) {
      const f = tp[i] * (vol[i] || 0);
      if (tp[i] > tp[i - 1]) up[i] = f;
      else if (tp[i] < tp[i - 1]) dn[i] = f;
    }
    const su = rollSum(up, n), sd = rollSum(dn, n), out = arr(N);
    for (let i = 0; i < N; i++) {
      if (!isF(su[i]) || !isF(sd[i]) || sd[i] === 0) continue;
      out[i] = 100 - 100 / (1 + su[i] / sd[i]);
    }
    return out;
  }
  function volumeRatio(vol, n = 20) {
    const m = sma(vol, n);
    return vol.map((v, i) => (isF(m[i]) && m[i] > 0) ? v / m[i] : nan);
  }
  function supertrend(high, low, close, n = 10, mult = 3) {
    const N = close.length, a = atr(high, low, close, n);
    const ub = arr(N), lb = arr(N), dir = arr(N, 1), line = arr(N);
    let start = -1;
    for (let i = 0; i < N; i++) if (isF(a[i])) { start = i; break; }
    if (start < 0) return { line, dir };
    for (let i = start; i < N; i++) {
      const hl2 = (high[i] + low[i]) / 2;
      const bu = hl2 + mult * a[i], bl = hl2 - mult * a[i];
      if (i === start || !isF(ub[i - 1])) { ub[i] = bu; lb[i] = bl; dir[i] = 1; }
      else {
        ub[i] = (bu < ub[i - 1] || close[i - 1] > ub[i - 1]) ? bu : ub[i - 1];
        lb[i] = (bl > lb[i - 1] || close[i - 1] < lb[i - 1]) ? bl : lb[i - 1];
        dir[i] = dir[i - 1] === 1 ? (close[i] < lb[i] ? -1 : 1)
                                  : (close[i] > ub[i] ? 1 : -1);
      }
      line[i] = dir[i] === 1 ? lb[i] : ub[i];
    }
    return { line, dir };
  }
  function ewmaVol(close, lam = 0.94) {
    const N = close.length, out = arr(N);
    let v = nan, seen = 0;
    for (let i = 1; i < N; i++) {
      const r = close[i] / close[i - 1] - 1;
      if (!isF(r)) continue;
      seen++;
      v = seen === 1 ? r * r : v + (1 - lam) * (r * r - v);
      if (seen >= 20) out[i] = Math.sqrt(v);
    }
    return out;
  }
  function parkinsonVol(high, low, n = 20) {
    const hl = high.map((h, i) => Math.pow(Math.log(h / low[i]), 2));
    const m = sma(hl, n);
    return m.map(v => isF(v) ? Math.sqrt(v / (4 * Math.LN2)) : nan);
  }
  function pctChange(a) {
    const out = arr(a.length);
    for (let i = 1; i < a.length; i++) out[i] = a[i] / a[i - 1] - 1;
    return out;
  }

  const ATR_TO_SIGMA = Math.PI / 2;   // measured at 1.571 on simulated bars

  function nextDaySigma(d) {
    const { high, low, close } = d;
    const ew = last(ewmaVol(close));
    const pk = last(parkinsonVol(high, low, 20));
    const a = last(atr(high, low, close, 14)) / last(close) / ATR_TO_SIGMA;
    const rv = last(rollStd(pctChange(close), 20, 1));
    const parts = [[ew, 0.40], [pk, 0.25], [a, 0.20], [rv, 0.15]].filter(p => isF(p[0]));
    if (!parts.length) return 0.01;
    const pos = parts.filter(p => p[0] > 0);
    if (!pos.length) return 0;        // genuinely unmoving series
    let num = 0, den = 0;
    for (const [v, w] of pos) { num += v * w; den += w; }
    return num / den;
  }

  /* ------------------------------------------------------------ levels */
  function swingLevels(high, low, close, lookback = 120, order = 5, maxEach = 4) {
    const px = last(close);
    const h = high.slice(-lookback), l = low.slice(-lookback);
    const hs = [], ls = [];
    for (let i = order; i < h.length - order; i++) {
      const wh = h.slice(i - order, i + order + 1);
      if (h[i] === Math.max(...wh)) hs.push(h[i]);
      const wl = l.slice(i - order, i + order + 1);
      if (l[i] === Math.min(...wl)) ls.push(l[i]);
    }
    const tol = Math.max(px * 0.005, 1e-9);
    const cluster = v => {
      v = v.slice().sort((a, b) => a - b);
      const g = [];
      for (const x of v) {
        if (g.length && Math.abs(x - last(last(g))) <= tol) last(g).push(x);
        else g.push([x]);
      }
      return g.map(mean);
    };
    const H = cluster(hs), L = cluster(ls);
    let res = H.filter(v => v > px).sort((a, b) => a - b).slice(0, maxEach);
    let sup = L.filter(v => v < px).sort((a, b) => b - a).slice(0, maxEach);
    if (!res.length && H.length) res = [Math.max(...H)];
    if (!sup.length && L.length) sup = [Math.min(...L)];
    return { support: sup, resistance: res };
  }
  function pivots(h, l, c) {
    const p = (h + l + c) / 3;
    return { P: p, R1: 2 * p - l, S1: 2 * p - h, R2: p + (h - l), S2: p - (h - l) };
  }

  /* ---------------------------------------------------------- features */
  const FEATURES = ["rsi_c", "macd_h", "px_ema20", "ema20_50", "pct_b", "atr_pct",
    "adx_c", "di_spread", "stoch_c", "vol_ratio_l", "ret1", "ret3", "ret5",
    "ret10", "clv", "gap", "dist_hi20", "dist_lo20", "mfi_c", "obv_slope",
    "vol_of_vol"];

  function buildFeatures(d) {
    const { open, high, low, close, volume } = d, N = close.length;
    const F = {};
    F.rsi_c = rsi(close, 14).map(v => (v - 50) / 50);
    const m = macd(close);
    F.macd_h = m.hist.map((v, i) => v / close[i]);
    const e20 = ema(close, 20), e50 = ema(close, 50);
    F.px_ema20 = close.map((c, i) => c / e20[i] - 1);
    F.ema20_50 = e20.map((v, i) => v / e50[i] - 1);
    F.pct_b = bollinger(close, 20, 2).pctB.map(v => v - 0.5);
    F.atr_pct = atr(high, low, close, 14).map((v, i) => v / close[i]);
    const A = adx(high, low, close, 14);
    F.adx_c = A.adx.map(v => (v - 25) / 25);
    F.di_spread = A.pdi.map((v, i) => (v - A.mdi[i]) / 100);
    F.stoch_c = stochastic(high, low, close).k.map(v => v / 100 - 0.5);
    F.vol_ratio_l = volumeRatio(volume, 20).map(v => (isF(v) && v > 0) ? Math.log(v) : nan);

    const lr = arr(N);
    for (let i = 1; i < N; i++) lr[i] = Math.log(close[i] / close[i - 1]);
    F.ret1 = lr.slice();
    F.ret3 = rollSum(lr, 3); F.ret5 = rollSum(lr, 5); F.ret10 = rollSum(lr, 10);

    F.clv = close.map((c, i) => {
      const r = high[i] - low[i];
      return r > 0 ? (c - low[i]) / r - 0.5 : nan;
    });
    F.gap = arr(N);
    for (let i = 1; i < N; i++) F.gap[i] = open[i] / close[i - 1] - 1;

    const hi20 = rollMax(high, 20), lo20 = rollMin(low, 20);
    F.dist_hi20 = close.map((c, i) => c / hi20[i] - 1);
    F.dist_lo20 = close.map((c, i) => c / lo20[i] - 1);
    F.mfi_c = mfi(high, low, close, volume, 14).map(v => (v - 50) / 50);

    const ob = obv(close, volume), obsd = rollStd(ob, 60, 0);
    F.obv_slope = ob.map((v, i) => (i >= 5 && isF(obsd[i]) && obsd[i] > 0)
      ? (v - ob[i - 5]) / obsd[i] : nan);

    const pc = pctChange(close);
    const rv20 = rollStd(pc, 20, 0).map(v => v * Math.sqrt(252));
    const rv60 = rollStd(pc, 60, 0).map(v => v * Math.sqrt(252));
    F.vol_of_vol = rv20.map((v, i) => (isF(rv60[i]) && rv60[i] > 0) ? v / rv60[i] - 1 : nan);

    // Indices report no volume; zero those columns out rather than feeding NaN.
    let vsum = 0;
    for (const v of volume) vsum += Math.abs(v || 0);
    if (vsum === 0) for (const k of ["vol_ratio_l", "mfi_c", "obv_slope"]) F[k] = arr(N, 0);

    const fwd = arr(N), target = arr(N);
    for (let i = 0; i < N - 1; i++) {
      fwd[i] = close[i + 1] / close[i] - 1;
      target[i] = fwd[i] > 0 ? 1 : 0;
    }
    return { F, fwd, target };
  }

  function cleanMatrix(built) {
    const { F, fwd, target } = built, N = fwd.length;
    const X = [], y = [], fw = [], idx = [];
    for (let i = 0; i < N; i++) {
      if (!isF(target[i]) || !isF(fwd[i])) continue;
      const row = FEATURES.map(k => F[k][i]);
      if (!row.every(isF)) continue;
      X.push(row); y.push(target[i]); fw.push(fwd[i]); idx.push(i);
    }
    return { X, y, fwd: fw, idx };
  }
  function liveRow(built) {
    const { F } = built, N = F.ret1.length;
    for (let i = N - 1; i >= 0; i--) {
      const row = FEATURES.map(k => F[k][i]);
      if (row.every(isF)) return { row, i };
    }
    return { row: null, i: -1 };
  }

  /* --------------------------------------------------- logistic model */
  function solve(A, b) {                       // Gaussian elimination, partial pivot
    const n = b.length, M = A.map((r, i) => r.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-14) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        if (!f) continue;
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((r, i) => r[n] / r[i][i] !== undefined ? r[n] / M[i][i] : 0);
  }
  const sigmoid = x => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x))));
  const logit = p => Math.log(Math.max(1e-6, Math.min(1 - 1e-6, p)) /
                              (1 - Math.max(1e-6, Math.min(1 - 1e-6, p))));

  function standardize(X) {
    const d = X[0].length, mu = arr(d, 0), sd = arr(d, 0);
    for (let j = 0; j < d; j++) {
      const col = X.map(r => r[j]);
      mu[j] = mean(col);
      sd[j] = std(col, 0) || 1;
      if (sd[j] < 1e-12) sd[j] = 1;
    }
    return { mu, sd };
  }
  function fitLogistic(X, y, C = 0.08, iters = 60, warm = null) {
    // L2 logistic by IRLS; same objective as sklearn's (lambda = 1/C,
    // intercept unpenalised). Hot path: this is refitted on every walk-forward
    // step, so the design matrix is a flat Float64Array and the caller can pass
    // the previous solution as `warm` — with 10 years of bars that turns ~12
    // Newton steps per refit into 2-4, without changing the fixed point.
    const n = X.length, d = X[0].length, lam = 1 / C, D = d + 1;
    const { mu, sd } = standardize(X);
    const Z = new Float64Array(n * D);
    for (let i = 0; i < n; i++) {
      const o = i * D, r = X[i];
      Z[o] = 1;
      for (let j = 0; j < d; j++) Z[o + j + 1] = (r[j] - mu[j]) / sd[j];
    }
    const w = new Float64Array(D);
    if (warm && warm.length === D) w.set(warm);
    const g = new Float64Array(D), H = new Float64Array(D * D);
    for (let it = 0; it < iters; it++) {
      g.fill(0); H.fill(0);
      for (let i = 0; i < n; i++) {
        const o = i * D;
        let z = 0;
        for (let a = 0; a < D; a++) z += Z[o + a] * w[a];
        const p = sigmoid(z);
        const wi = Math.max(1e-6, p * (1 - p)), resid = y[i] - p;
        for (let a = 0; a < D; a++) {
          const za = Z[o + a];
          g[a] += za * resid;
          const ro = a * D;
          for (let b = a; b < D; b++) H[ro + b] += za * Z[o + b] * wi;
        }
      }
      const Hm = [], gv = [];
      for (let a = 0; a < D; a++) {
        const row = new Array(D);
        for (let b = 0; b < D; b++) row[b] = b >= a ? H[a * D + b] : H[b * D + a];
        if (a > 0) row[a] += lam;
        Hm.push(row);
        gv.push(a > 0 ? g[a] - lam * w[a] : g[a]);
      }
      const step = solve(Hm, gv);
      if (!step) break;
      let mx = 0;
      for (let a = 0; a < D; a++) { w[a] += step[a]; mx = Math.max(mx, Math.abs(step[a])); }
      if (mx < 1e-9) break;
    }
    const wa = Array.from(w);
    const predict = row => sigmoid(wa[0] +
      row.reduce((s, v, j) => s + wa[j + 1] * (v - mu[j]) / sd[j], 0));
    return { predict, coef: wa.slice(1), weights: wa };
  }

  function auc(y, p) {
    const n = y.length;
    if (!n) return 0.5;
    const pos = y.reduce((a, b) => a + b, 0), neg = n - pos;
    if (!pos || !neg) return 0.5;
    const order = p.map((v, i) => i).sort((a, b) => p[a] - p[b]);
    const ranks = arr(n, 0);
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && p[order[j + 1]] === p[order[i]]) j++;
      const r = 0.5 * (i + j) + 1;
      for (let k = i; k <= j; k++) ranks[order[k]] = r;
      i = j + 1;
    }
    let sum = 0;
    for (let k = 0; k < n; k++) if (y[k] === 1) sum += ranks[k];
    return (sum - pos * (pos + 1) / 2) / (pos * neg);
  }
  function aucSignificance(a, y) {
    const n1 = y.reduce((s, v) => s + v, 0), n0 = y.length - n1;
    if (n1 < 2 || n0 < 2) return { se: nan, z: nan, p: nan };
    const A = Math.max(1e-6, Math.min(1 - 1e-6, a));
    const q1 = A / (2 - A), q2 = 2 * A * A / (1 + A);
    const v = (A * (1 - A) + (n1 - 1) * (q1 - A * A) + (n0 - 1) * (q2 - A * A)) / (n0 * n1);
    const se = Math.sqrt(Math.max(v, 1e-18)), z = (A - 0.5) / se;
    return { se, z, p: normSf(z) };
  }
  function erfc(x) {                        // Abramowitz & Stegun 7.1.26
    const z = Math.abs(x), t = 1 / (1 + z / 2);
    const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 +
      t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 +
      t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); 
    return x >= 0 ? r : 2 - r;
  }
  const normSf = z => isF(z) ? 0.5 * erfc(z / Math.SQRT2) : nan;

  function walkForward(X, y, fwd, minTrain = 250, refit = 21, C = 0.08, embargo = 1) {
    const n = X.length;
    if (n < minTrain + 40) return null;
    const probs = [], pos = [];
    let coef = null, t = minTrain, warm = null;
    while (t < n) {
      const end = Math.min(t + refit, n);
      const trEnd = Math.max(1, t - embargo);
      const Xtr = X.slice(0, trEnd), ytr = y.slice(0, trEnd);
      const uniq = new Set(ytr);
      if (uniq.size < 2) {
        const base = Math.min(0.98, Math.max(0.02, mean(ytr)));
        for (let i = t; i < end; i++) { probs.push(base); pos.push(i); }
      } else {
        // warm-started from the previous refit: same fixed point, far fewer
        // Newton steps, which is what makes a 10-year walk-forward affordable
        const m = fitLogistic(Xtr, ytr, C, 60, warm);
        warm = m.weights;
        coef = m.coef;
        for (let i = t; i < end; i++) { probs.push(m.predict(X[i])); pos.push(i); }
      }
      t = end;
    }
    const truth = pos.map(i => y[i]);
    return { probs, truth, fwd: pos.map(i => fwd[i]), pos, coef,
             auc: auc(truth, probs) };
  }

  /* ----------------------------------------------- Platt calibration */
  function fitPlatt(p, y, baseRate) {
    const z = [], t = [];
    for (let i = 0; i < p.length; i++) {
      if (isF(p[i]) && isF(y[i])) { z.push(logit(p[i])); t.push(y[i]); }
    }
    const fallback = [logit(isF(baseRate) ? baseRate : (mean(t) || 0.5)), 0];
    if (z.length < 50 || new Set(t).size < 2 || std(z, 0) < 1e-9) return fallback;
    let a = logit(mean(t)), b = 0.5;
    for (let it = 0; it < 100; it++) {
      let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
      for (let i = 0; i < z.length; i++) {
        const mu = sigmoid(a + b * z[i]), w = Math.max(1e-9, mu * (1 - mu)), r = t[i] - mu;
        g0 += r; g1 += r * z[i];
        h00 += w; h01 += w * z[i]; h11 += w * z[i] * z[i];
      }
      h00 += 1e-8; h11 += 1e-8;
      const det = h00 * h11 - h01 * h01;
      if (!isF(det) || Math.abs(det) < 1e-14) break;
      const da = (h11 * g0 - h01 * g1) / det, db = (h00 * g1 - h01 * g0) / det;
      a += da; b += db;
      if (Math.max(Math.abs(da), Math.abs(db)) < 1e-10) break;
    }
    if (!isF(a) || !isF(b)) return fallback;
    return [a, Math.max(0, Math.min(1.5, b))];
  }
  const applyPlatt = (p, a, b) => sigmoid(a + b * logit(p));

  function walkForwardPlatt(p, y, minFit = 150, step = 21) {
    const out = arr(p.length);
    let i = minFit;
    while (i < p.length) {
      const end = Math.min(i + step, p.length);
      const [a, b] = fitPlatt(p.slice(0, i), y.slice(0, i));
      for (let k = i; k < end; k++) out[k] = sigmoid(a + b * logit(p[k]));
      i = end;
    }
    return out;
  }
  function shrunkBaseRate(y, k = 60) {
    const v = y.filter(isF);
    if (!v.length) return 0.5;
    return (v.reduce((a, b) => a + b, 0) + 0.5 * k) / (v.length + k);
  }

  /* ---------------------------------------------------------- analogs */
  function analogSignatures(d, window, useRange, mode) {
    /* `mode` controls how the intraday range is standardised:
     *   "expanding" — stats from bars 0..i only, for the backtest, where each
     *                 bar must know nothing of what came after it.
     *   "upto"      — one pass over bars 0..N-1, for the live forecast, where
     *                 N-1 is today and using all of it is still causal.
     * The Python does exactly this split (analog_series vs find_analogs), and
     * the two give different pools, so the port has to keep them apart.
     */
    const { high, low, close } = d, N = close.length;
    const lr = arr(N);
    for (let i = 1; i < N; i++) lr[i] = Math.log(close[i] / close[i - 1]);
    const rel = close.map((c, i) => (high[i] - low[i]) / c);

    const rz = arr(N);
    if (mode === "upto") {
      const v = rel.filter(isF);
      const m = mean(v), sd = std(v, 0) || 1;
      for (let i = 0; i < N; i++) if (isF(rel[i])) rz[i] = (rel[i] - m) / (sd > 1e-12 ? sd : 1);
    } else {
      let s = 0, ss = 0, c = 0;
      for (let i = 0; i < N; i++) {
        if (isF(rel[i])) { s += rel[i]; ss += rel[i] * rel[i]; c++; }
        if (c >= 20) {
          const m = s / c, sd = Math.sqrt(Math.max(ss / c - m * m, 0));
          rz[i] = sd > 1e-12 ? (rel[i] - m) / sd : 0;
        }
      }
    }

    const dims = window * (useRange ? 2 : 1);
    const S = new Array(N).fill(null);
    for (let j = window - 1; j < N; j++) {
      const seg = lr.slice(j - window + 1, j + 1);
      if (!seg.every(isF)) continue;
      const sd = std(seg, 0);
      const sig = seg.map(v => sd > 1e-12 ? v / sd : 0);
      if (useRange) {
        const rseg = rz.slice(j - window + 1, j + 1);
        if (!rseg.every(isF)) continue;
        S[j] = sig.concat(rseg);
      } else S[j] = sig;
      if (S[j].length !== dims) S[j] = null;
    }
    return S;
  }
  function findAnalogs(d, window = 10, k = 40, minPool = 60) {
    const { close } = d, N = close.length, t = N - 1;
    const S = analogSignatures(d, window, true, "upto");
    if (!S[t]) return null;
    const nxt = arr(N);
    for (let i = 0; i < N - 1; i++) nxt[i] = close[i + 1] / close[i] - 1;
    const cand = [];
    for (let j = window; j < t - window; j++) if (S[j] && isF(nxt[j])) cand.push(j);
    if (cand.length < minPool) return null;
    const q = S[t];
    const scored = cand.map(j => {
      let s = 0;
      for (let a = 0; a < q.length; a++) { const dd = S[j][a] - q[a]; s += dd * dd; }
      return { j, dist: Math.sqrt(s) / Math.sqrt(q.length) };
    }).sort((a, b) => a.dist - b.dist).slice(0, k);
    const rets = scored.map(x => nxt[x.j]);
    const poolRets = cand.map(j => nxt[j]);
    const sorted = rets.slice().sort((a, b) => a - b);
    return {
      n: scored.length, pool: cand.length,
      upRate: rets.filter(r => r > 0).length / rets.length,
      baseRate: poolRets.filter(r => r > 0).length / poolRets.length,
      meanNext: mean(rets), medianNext: quantile(sorted, 0.5),
      hits: scored.map((x, i) => ({ i: x.j, dist: x.dist, next: rets[i] })),
    };
  }
  function analogSeries(d, window = 10, k = 40, minPool = 60) {
    /* Per-bar analog probability, used as a model feature and in validation.
     * Hot path: this is O(N * pool) and at 10 years N is ~2500, so the pool is
     * walked over a flat Float64Array, the eligible prefix is tracked with a
     * moving pointer instead of re-filtering, and the k nearest are kept in a
     * bounded insertion buffer rather than sorting the whole pool each bar.
     */
    const { close } = d, N = close.length;
    const S = analogSignatures(d, window, true, "expanding");
    const nxt = arr(N);
    for (let i = 0; i < N - 1; i++) nxt[i] = close[i + 1] / close[i] - 1;
    const out = arr(N);

    const ok = [];
    for (let j = 0; j < N; j++) if (S[j] && isF(nxt[j])) ok.push(j);
    if (!ok.length) return out;
    const dims = S[ok[0]].length;

    // flat copy of the eligible signatures, in ok order
    const M = ok.length;
    const sig = new Float64Array(M * dims);
    const up = new Uint8Array(M);
    for (let m = 0; m < M; m++) {
      const s = S[ok[m]];
      sig.set(s, m * dims);
      up[m] = nxt[ok[m]] > 0 ? 1 : 0;
    }

    const bestD = new Float64Array(k), bestU = new Uint8Array(k);
    let ptr = 0;                       // ok[0..ptr) are the bars with index < hi

    for (let t = 0; t < N; t++) {
      if (!S[t]) continue;
      const hi = t - window;
      if (hi <= window) continue;
      while (ptr < M && ok[ptr] < hi) ptr++;
      if (ptr < minPool) continue;

      const q = S[t];
      let cnt = 0, worst = Infinity;
      for (let m = 0; m < ptr; m++) {
        const o = m * dims;
        let s = 0;
        for (let a = 0; a < dims; a++) { const dd = sig[o + a] - q[a]; s += dd * dd; }
        if (cnt === k && s >= worst) continue;
        // insertion into the bounded buffer, nearest first
        let i = cnt < k ? cnt++ : k - 1;
        while (i > 0 && bestD[i - 1] > s) { bestD[i] = bestD[i - 1]; bestU[i] = bestU[i - 1]; i--; }
        bestD[i] = s; bestU[i] = up[m];
        worst = bestD[cnt - 1];
      }
      let u = 0;
      for (let i = 0; i < cnt; i++) u += bestU[i];
      out[t] = u / cnt;
    }
    return out;
  }

  /* ------------------------------------------------------- rule score */
  function taScoreSeries(d) {
    const { high, low, close, volume } = d, N = close.length;
    const e20 = ema(close, 20), e50 = ema(close, 50);
    const e200 = N >= 200 ? ema(close, 200) : e50;
    const r = rsi(close, 14), m = macd(close), A = adx(high, low, close, 14);
    const st = stochastic(high, low, close), bb = bollinger(close, 20, 2);
    const sup = supertrend(high, low, close);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const out = arr(N);
    const vr = volumeRatio(volume, 20);
    let vsum = 0;
    for (const v of volume) vsum += Math.abs(v || 0);
    for (let i = 0; i < N; i++) {
      const parts = [
        [Math.sign(close[i] / e20[i] - 1), 1.0],
        [Math.sign(e20[i] / e50[i] - 1), 1.0],
        [Math.sign(close[i] / e200[i] - 1), 0.8],
        [clamp((r[i] - 50) / 20, -1, 1), 1.0],
        [Math.sign(m.hist[i]), 1.0],
        [clamp((A.pdi[i] - A.mdi[i]) / 20, -1, 1) * clamp(A.adx[i] / 25, 0, 1.5), 1.0],
        [clamp((st.k[i] - 50) / 30, -1, 1), 0.6],
        [clamp((bb.pctB[i] - 0.5) * 2, -1, 1), 0.6],
        [sup.dir[i], 1.0],
      ];
      if (!parts.every(p => isF(p[0]))) continue;
      let num = 0, den = 0;
      for (const [v, w] of parts) { num += v * w; den += w; }
      let s = clamp(num / den, -1, 1);
      if (vsum > 0 && isF(vr[i])) s = s * (0.8 + 0.2 * clamp(vr[i], 0.4, 2.0));
      out[i] = clamp(s, -1, 1);
    }
    return out;
  }
  const taProb = s => sigmoid(0.9 * s);

  /* ------------------------------------------------------ candlesticks */
  function detectCandles(d, trendLookback = 10) {
    const { open: o, high: h, low: l, close: c } = d;
    const i = c.length - 1;
    if (i < 4) return [];
    const hits = [];
    const rng = h[i] - l[i];
    if (rng <= 0) return [];
    const body = Math.abs(c[i] - o[i]);
    const upper = h[i] - Math.max(o[i], c[i]);
    const lower = Math.min(o[i], c[i]) - l[i];
    const bf = body / rng;
    let ab = 0, nb = 0;
    for (let j = Math.max(0, i - 19); j <= i; j++) { ab += Math.abs(c[j] - o[j]); nb++; }
    ab = ab / nb || body;
    const start = Math.max(0, i - 1 - trendLookback);
    const trend = start < i - 1 ? Math.sign(c[i - 1] - c[start]) : 0;
    const add = (name, dir, note) => hits.push({ name, dir, note });

    if (bf < 0.1) {
      const uf = upper / rng, lf = lower / rng;
      if (lf >= 0.6 && uf <= 0.15)
        add("Dragonfly doji", trend <= 0 ? 1 : -1,
            trend <= 0 ? "rejection of lows" : "long lower wick into a rise");
      else if (uf >= 0.6 && lf <= 0.15)
        add("Gravestone doji", trend >= 0 ? -1 : 1,
            trend >= 0 ? "rejection of highs" : "long upper wick after a decline");
      else if (uf >= 0.3 && lf >= 0.3) add("Long-legged doji", 0, "indecision, wide range");
      else add("Doji", 0, "open and close nearly equal");
    } else if (bf > 0.9) {
      add("Marubozu", c[i] > o[i] ? 1 : -1, "full-bodied bar, closed at the extreme");
    }
    if (lower >= 0.5 * rng && upper <= 0.15 * rng && bf <= 0.4)
      trend < 0 ? add("Hammer", 1, "long lower wick after a decline")
                : add("Hanging man", -1, "long lower wick after a rise");
    if (upper >= 0.5 * rng && lower <= 0.15 * rng && bf <= 0.4)
      trend > 0 ? add("Shooting star", -1, "long upper wick after a rise")
                : add("Inverted hammer", 1, "long upper wick after a decline");

    const pb = Math.abs(c[i - 1] - o[i - 1]), pBull = c[i - 1] > o[i - 1], cBull = c[i] > o[i];
    if (cBull && !pBull && c[i] >= o[i - 1] && o[i] <= c[i - 1] && body > pb)
      add("Bullish engulfing", 1, "today's body swallows yesterday's down bar");
    if (!cBull && pBull && o[i] >= c[i - 1] && c[i] <= o[i - 1] && body > pb)
      add("Bearish engulfing", -1, "today's body swallows yesterday's up bar");
    if (pb > 0 && body < 0.6 * pb &&
        Math.max(o[i], c[i]) <= Math.max(o[i - 1], c[i - 1]) &&
        Math.min(o[i], c[i]) >= Math.min(o[i - 1], c[i - 1]))
      add("Harami", pBull ? -1 : 1, "small bar inside the previous body");
    if (!pBull && cBull && c[i] > (o[i - 1] + c[i - 1]) / 2 && o[i] < c[i - 1] && c[i] < o[i - 1])
      add("Piercing line", 1, "closed above the midpoint of the down bar");
    if (pBull && !cBull && c[i] < (o[i - 1] + c[i - 1]) / 2 && o[i] > c[i - 1] && c[i] > o[i - 1])
      add("Dark cloud cover", -1, "closed below the midpoint of the up bar");
    if (h[i] <= h[i - 1] && l[i] >= l[i - 1]) add("Inside bar", 0, "range contained by the previous bar");
    else if (h[i] > h[i - 1] && l[i] < l[i - 1])
      add("Outside bar", cBull ? 1 : -1, "range engulfs the previous bar");
    if (l[i] > h[i - 1]) add("Gap up", 1, "opened and held above yesterday's high");
    if (h[i] < l[i - 1]) add("Gap down", -1, "opened and held below yesterday's low");

    if (i >= 2) {
      const b2 = Math.abs(c[i-2]-o[i-2]), b1 = Math.abs(c[i-1]-o[i-1]);
      if (c[i-2] < o[i-2] && b1 < 0.5*b2 && cBull && c[i] > (o[i-2]+c[i-2])/2)
        add("Morning star", 1, "three-bar bottoming sequence");
      if (c[i-2] > o[i-2] && b1 < 0.5*b2 && !cBull && c[i] < (o[i-2]+c[i-2])/2)
        add("Evening star", -1, "three-bar topping sequence");
      const solid = j => { const r = h[j]-l[j]; return r > 0 && Math.abs(c[j]-o[j]) >= 0.6*r; };
      const s3 = solid(i-2) && solid(i-1) && solid(i);
      const up3 = c[i-2]>o[i-2] && c[i-1]>o[i-1] && c[i]>o[i];
      const dn3 = c[i-2]<o[i-2] && c[i-1]<o[i-1] && c[i]<o[i];
      const minb = Math.min(b2, b1, body);
      if (up3 && s3 && c[i]>c[i-1] && c[i-1]>c[i-2] && minb > 0.5*ab)
        add("Three white soldiers", 1, "three strong up bars");
      if (dn3 && s3 && c[i]<c[i-1] && c[i-1]<c[i-2] && minb > 0.5*ab)
        add("Three black crows", -1, "three strong down bars");
    }
    return hits;
  }

  function regime(d) {
    const { close } = d, N = close.length;
    if (N < 60) return { trend: "unknown", vol: "unknown" };
    const px = last(close);
    const ma20 = last(sma(close, 20)), ma50 = last(sma(close, 50));
    const ma200 = N >= 200 ? last(sma(close, 200)) : nan;
    const trend = (px > ma20 && ma20 > ma50) ? "uptrend"
      : (px < ma20 && ma20 < ma50) ? "downtrend" : "sideways";
    const pc = pctChange(close);
    const v20 = std(pc.slice(-20), 0), v100 = std(pc.slice(-100), 0);
    const ratio = (isF(v100) && v100 > 0) ? v20 / v100 : 1;
    return {
      trend, volRatio: ratio,
      vol: ratio > 1.25 ? "elevated" : ratio < 0.8 ? "compressed" : "normal",
      above200: isF(ma200) ? px > ma200 : null,
      pctFrom200: isF(ma200) ? (px / ma200 - 1) * 100 : null,
    };
  }

  /* --------------------------------------------------------- backtest */
  function simulate(p, fwd, longTh = 0.55, shortTh = 0.45, costBps = 5, allowShort = true) {
    const n = p.length, pos = arr(n, 0);
    for (let i = 0; i < n; i++) {
      if (p[i] >= longTh) pos[i] = 1;
      else if (allowShort && p[i] <= shortTh) pos[i] = -1;
    }
    let eq = 1, bh = 1, trades = 0, inMkt = 0, wins = 0, traded = 0;
    const eqC = [], bhC = [];
    let prev = 0;
    const rets = [];
    for (let i = 0; i < n; i++) {
      const turn = Math.abs(pos[i] - prev);
      if (turn > 0) trades++;
      const r = pos[i] * fwd[i] - turn * (costBps / 10000);
      rets.push(r);
      eq *= 1 + r; bh *= 1 + fwd[i];
      eqC.push(eq); bhC.push(bh);
      if (pos[i] !== 0) { inMkt++; traded++; if (r > 0) wins++; }
      prev = pos[i];
    }
    const yrs = Math.max(n / 252, 1e-9);
    const dd = c => {
      let peak = -Infinity, worst = 0;
      for (const v of c) { peak = Math.max(peak, v); worst = Math.min(worst, v / peak - 1); }
      return worst;
    };
    const sr = a => { const s = std(a, 1); return s > 0 ? mean(a) / s * Math.sqrt(252) : 0; };
    return {
      days: n, trades, daysInMarket: inMkt,
      totalReturn: eq - 1, cagr: Math.pow(eq, 1 / yrs) - 1, sharpe: sr(rets),
      maxDrawdown: dd(eqC), winRate: traded ? wins / traded : 0,
      bhReturn: bh - 1, bhCagr: Math.pow(bh, 1 / yrs) - 1, bhSharpe: sr(fwd),
      bhMaxDrawdown: dd(bhC), costBps, equity: eqC, bhEquity: bhC,
    };
  }
  function calibrationTable(p, y, bins = 5) {
    const sorted = p.slice().sort((a, b) => a - b);
    const edges = [];
    for (let i = 0; i <= bins; i++) edges.push(quantile(sorted, i / bins));
    const uniq = [...new Set(edges)];
    const out = [];
    for (let i = 0; i < uniq.length - 1; i++) {
      const lo = uniq[i], hi = uniq[i + 1];
      const sel = [];
      for (let k = 0; k < p.length; k++) {
        const inBin = (i === uniq.length - 2) ? (p[k] >= lo && p[k] <= hi) : (p[k] >= lo && p[k] < hi);
        if (inBin) sel.push(k);
      }
      if (sel.length >= 10)
        out.push({ meanP: mean(sel.map(k => p[k])), realised: mean(sel.map(k => y[k])), n: sel.length });
    }
    return out;
  }
  function evaluate(p, y, fwd, costBps, allowShort) {
    const base = mean(y);
    const brier = mean(p.map((v, i) => (v - y[i]) * (v - y[i])));
    const brierRef = mean(y.map(v => (base - v) * (base - v)));
    const A = auc(y, p);
    const hit = mean(p.map((v, i) => ((v > 0.5 ? 1 : 0) === y[i]) ? 1 : 0));
    const sig = aucSignificance(A, y);
    const pc = walkForwardPlatt(p, y);
    const okIdx = [];
    for (let i = 0; i < pc.length; i++) if (isF(pc[i])) okIdx.push(i);
    let brierCal = nan, brierSkillCal = nan;
    if (okIdx.length >= 50) {
      const yy = okIdx.map(i => y[i]), pp = okIdx.map(i => pc[i]), bm = mean(yy);
      brierCal = mean(pp.map((v, i) => (v - yy[i]) * (v - yy[i])));
      const ref = mean(yy.map(v => (bm - v) * (bm - v)));
      brierSkillCal = ref > 0 ? 1 - brierCal / ref : 0;
    }
    return {
      n: p.length, auc: A, aucSe: sig.se, aucZ: sig.z, aucP: sig.p,
      significant: isF(sig.p) && sig.p <= 0.10,
      hitRate: hit, baseRate: base, brier,
      brierSkill: brierRef > 0 ? 1 - brier / brierRef : 0,
      brierCal, brierSkillCal, nCal: okIdx.length,
      directionalEdge: hit - Math.max(base, 1 - base),
      calibration: calibrationTable(p, y),
      strategy: simulate(p, fwd, 0.55, 0.45, costBps, allowShort),
    };
  }

  /* ------------------------------------------------------------- blend */
  const W_MODEL = 0.45, W_ANALOG = 0.30, W_TA = 0.25, NEWS_MAX_SHIFT = 0.06;

  function blend(pm, pa, pt, baseRate) {
    const comp = {}, lo = [], w = [];
    const push = (k, v, wt) => {
      if (isF(v)) { comp[k] = v; lo.push(logit(v)); w.push(wt); }
    };
    push("model", pm, W_MODEL); push("analog", pa, W_ANALOG); push("ta", pt, W_TA);
    if (!lo.length) return { p: baseRate, comp };
    let num = 0, den = 0;
    for (let i = 0; i < lo.length; i++) { num += lo[i] * w[i]; den += w[i]; }
    return { p: sigmoid(num / den), comp };
  }
  function applySkillShrink(p, skill, baseRate) {
    const s = Math.max(0, Math.min(1, skill));
    return sigmoid(logit(baseRate) + s * (logit(p) - logit(baseRate)));
  }
  /* Conviction is measured against the symbol's OWN base rate, not against
   * 50%. For a stock that rises on 45.7% of days, 50% is not the neutral
   * point — 45.7% is, and a forecast of 44.1% is saying almost nothing beyond
   * "this one usually drifts down". Measured from 50% that same forecast
   * scored a 5.9-point edge and earned a "moderate" label; measured from the
   * base rate it is 1.6 points, which is what it is actually worth. The old
   * way systematically flattered every symbol whose base rate sits far from
   * even. */
  function convictionLabel(p, skill, aucP, nTest, baseRate) {
    const edge = Math.abs(p - (isF(baseRate) ? baseRate : 0.5));
    if (nTest && nTest < 120) return "none (too little out-of-sample history to judge)";
    if (isF(aucP) && aucP > 0.10) return "none (edge not distinguishable from chance)";
    if (skill <= 0.005 || edge < 0.005) return "none (no measurable edge)";
    if (edge < 0.02) return "very low";
    if (edge < 0.04) return "low";
    if (edge < 0.07) return "moderate";
    return "high";
  }

  /* ------------------------------------------------------------- main */
  function analyse(d, opts = {}) {
    const o = Object.assign({ costBps: 5, allowShort: true, analogWindow: 10,
      analogK: 40, minTrain: 250, newsScore: 0 }, opts);
    const warnings = [];
    const built = buildFeatures(d);
    const { X, y, fwd, idx } = cleanMatrix(built);
    const lr = liveRow(built);

    const wf = X.length ? walkForward(X, y, fwd, o.minTrain) : null;
    if (!wf) warnings.push(`Only ${X.length} usable sessions — too few to validate a ` +
      `model (about ${o.minTrain + 40} needed). The forecast falls back to rules and ` +
      `analogs, and confidence is held near the base rate.`);

    let pModel = nan;
    if (wf && lr.row) pModel = fitLogistic(X, y).predict(lr.row);

    const an = analogSeries(d, o.analogWindow, o.analogK);
    const ta = taScoreSeries(d);
    const taP = ta.map(v => isF(v) ? taProb(v) : nan);
    const analog = findAnalogs(d, o.analogWindow, o.analogK);
    const pAnalog = analog ? analog.upRate : nan;
    const pTa = isF(last(taP)) ? last(taP) : nan;

    let back = null, platt = null, pBlendOos = null;
    if (wf) {
      const keep = [];
      for (let k = 0; k < wf.pos.length; k++) {
        const i = idx[wf.pos[k]];
        if (isF(wf.probs[k]) && isF(wf.truth[k]) && isF(wf.fwd[k])) keep.push({ k, i });
      }
      const pb = keep.map(({ k, i }) => {
        const a = an[i], t = taP[i];
        let num = W_MODEL * logit(wf.probs[k]), den = W_MODEL;
        if (isF(a)) { num += W_ANALOG * logit(a); den += W_ANALOG; }
        if (isF(t)) { num += W_TA * logit(t); den += W_TA; }
        return sigmoid(num / den);
      });
      const yy = keep.map(({ k }) => wf.truth[k]);
      const ff = keep.map(({ k }) => wf.fwd[k]);
      back = evaluate(pb, yy, ff, o.costBps, o.allowShort);
      back.startIdx = idx[wf.pos[0]];
      back.endIdx = idx[last(wf.pos)];
      pBlendOos = pb;
      if (pb.length >= 150) platt = fitPlatt(pb, yy, back.baseRate);
    }

    const baseRate = (back && back.n >= 250) ? back.baseRate : shrunkBaseRate(y);
    let skill = back ? Math.max(0, Math.min(1, 2 * (back.auc - 0.5))) : 0;
    if (!wf) skill = Math.min(skill, 0.10);

    const b = blend(pModel, pAnalog, pTa, baseRate);
    const pShrunk = platt ? applyPlatt(b.p, platt[0], platt[1])
                          : applySkillShrink(b.p, skill, baseRate);
    const newsShift = NEWS_MAX_SHIFT * Math.max(-1, Math.min(1, o.newsScore || 0));
    const pFinal = Math.max(0.01, Math.min(0.99, pShrunk + newsShift));

    const sigma = nextDaySigma(d);
    if (sigma <= 0) warnings.push("Price has not moved over the measurable window — " +
      "no range can be projected.");
    const lastClose = last(d.close);
    const drift = (pFinal - 0.5) * 2 * sigma * 0.5;

    const conviction = convictionLabel(pFinal, skill, back ? back.aucP : nan,
                                       back ? back.n : 0, baseRate);
    const direction = conviction.startsWith("none") ? "flat / no tradeable edge"
      : pFinal > 0.51 ? "up" : pFinal < 0.49 ? "down" : "flat / no clear edge";

    const lv = swingLevels(d.high, d.low, d.close);
    return {
      asOfIdx: d.close.length - 1, lastClose, pUp: pFinal, direction, conviction,
      sigma, expMovePct: drift * 100,
      band68: [lastClose * (1 + drift - sigma), lastClose * (1 + drift + sigma)],
      band95: [lastClose * (1 + drift - 1.96 * sigma), lastClose * (1 + drift + 1.96 * sigma)],
      components: Object.assign({}, b.comp, {
        blendRaw: b.p, afterShrink: pShrunk, newsShift,
        plattA: platt ? platt[0] : null, plattB: platt ? platt[1] : null,
      }),
      skill, baseRate, backtest: back, analog, regime: regime(d),
      patterns: detectCandles(d),
      levels: Object.assign({}, lv, {
        pivots: pivots(last(d.high), last(d.low), lastClose),
      }),
      warnings, featureCount: FEATURES.length, usableSessions: X.length,
    };
  }

  global.SSEngine = {
    analyse, FEATURES, rsi, ema, sma, rma, macd, atr, adx, bollinger, stochastic,
    obv, mfi, supertrend, volumeRatio, ewmaVol, parkinsonVol, nextDaySigma,
    buildFeatures, cleanMatrix, liveRow, fitLogistic, walkForward, auc,
    aucSignificance, normSf, fitPlatt, applyPlatt, walkForwardPlatt,
    shrunkBaseRate, findAnalogs, analogSeries, taScoreSeries, taProb,
    detectCandles, regime, evaluate, simulate, blend, applySkillShrink,
    convictionLabel, swingLevels, pivots, sigmoid, logit, ATR_TO_SIGMA,
  };
})(typeof window !== "undefined" ? window : globalThis);
