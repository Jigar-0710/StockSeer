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
 * Nothing secret belongs in this file: it is served to every visitor.
 */
window.SSConfig = {
  quoteRelay: "stockseer-quotes.forwpo1234.workers.dev",
};
