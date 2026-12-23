/* Recomputes the page's validation statistics by running the real engine over
 * every bundled series, then merges them into data/BUILD.json so the footer can
 * state them without anyone hand-editing a number.
 *   node stats.js <shard> <nshard> <seriesDir> <engine.js> -> writes stats_<shard>.json
 *   node stats.js merge <buildJsonPath>                    -> merges into BUILD.json
 */
const fs = require('fs'), path = require('path');
function loadEngine(p) {
  const g = {}; (new Function('window', fs.readFileSync(p, 'utf8') + '\n;return window;'))(g);
  return g.SSEngine;
}
const argv = process.argv.slice(2);

if (argv[0] === 'merge') {
  const buildPath = argv[1];
  let rows = [];
  for (const f of fs.readdirSync(process.cwd()))
    if (/^stats_\d+\.json$/.test(f)) rows = rows.concat(JSON.parse(fs.readFileSync(f, 'utf8')));
  const val = rows.filter(r => r.auc !== null && r.auc !== undefined);
  const mean = a => a.reduce((s, v) => s + v, 0) / (a.length || 1);
  const sig = val.filter(r => r.p !== null && r.p <= 0.10).length;
  const build = JSON.parse(fs.readFileSync(buildPath, 'utf8'));
  build.stats = {
    analysed: rows.length,
    validated: val.length,
    tooShort: rows.length - val.length,
    meanAuc: +mean(val.map(r => r.auc)).toFixed(4),
    meanBars: Math.round(mean(val.map(r => r.tn))),
    significant: sig,
    expectedByChance: Math.round(0.10 * val.length),
  };
  fs.writeFileSync(buildPath, JSON.stringify(build, null, 1));
  console.log('stats merged:', JSON.stringify(build.stats));
} else {
  const [shard, nshard, seriesDir, enginePath] = [parseInt(argv[0], 10), parseInt(argv[1], 10), argv[2], argv[3]];
  const E = loadEngine(enginePath);
  const files = fs.readdirSync(seriesDir).sort();
  const out = [];
  for (let i = shard; i < files.length; i += nshard) {
    const r = JSON.parse(fs.readFileSync(path.join(seriesDir, files[i]), 'utf8'));
    const d = { date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume };
    try {
      const a = E.analyse(d, { costBps: 5, allowShort: true });
      out.push({ k: r.key, auc: a.backtest ? a.backtest.auc : null,
                 p: a.backtest ? a.backtest.aucP : null, tn: a.backtest ? a.backtest.n : null });
    } catch (e) { out.push({ k: r.key, auc: null, p: null, tn: null, err: e.message }); }
  }
  fs.writeFileSync(`stats_${shard}.json`, JSON.stringify(out));
  console.error(`stats shard ${shard}: ${out.length} symbols`);
}
