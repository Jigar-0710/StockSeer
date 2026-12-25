/* Your settings. Edit the one line below.
 *
 * quoteRelay — the address of your own quote relay, which lets this page show
 * a live price. Yahoo publishes live NSE prices for free and without a key,
 * but does not allow browsers on other sites to read them; the relay is a
 * few lines of code on Cloudflare's free plan that fetches the quote and
 * returns it with the header the browser needs. See relay/worker.js.
 *
 * Leave it as "" and no live price is shown and nothing is fetched; the
 * forecast is unaffected either way, since it is computed from completed
 * daily closes rather than from an unfinished session.
 *
 * costRoundTripPct — what it costs, in percent of position value, to buy and
 * later sell one equity delivery position. The default is built from the
 * statutory charges, which are identical at every broker:
 *
 *     STT 0.1% on the buy + 0.1% on the sell        0.2000
 *     stamp duty 0.015% on the buy                  0.0150
 *     NSE transaction charges 0.00325% each side    0.0065
 *     SEBI turnover fee, both sides                 0.0002
 *     GST 18% on exchange and SEBI charges          0.0012
 *     brokerage, zero on delivery at a discount broker
 *                                                   ------
 *                                                   0.2229
 *
 * It excludes DP charges, a flat rupee amount per scrip rather than a
 * percentage, and excludes slippage, which outside the most liquid names is
 * larger than every statutory charge combined. The default is therefore an
 * optimistic floor. Raise it if you trade smaller companies.
 *
 * Nothing secret belongs in this file: it is served to every visitor.
 */
window.SSConfig = {
  quoteRelay: "stockseer-quotes.forwpo1234.workers.dev",
  costRoundTripPct: 0.22,
};
