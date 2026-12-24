/* StockSeer quote relay — a Cloudflare Worker.
 *
 * Why this exists: Yahoo serves live NSE quotes for free and without a key,
 * but sends no CORS header, so a browser on another origin is not allowed to
 * read the response. This Worker fetches the quote server-side, where the
 * same-origin rule does not apply, and hands it back with the one header the
 * browser is waiting for. It holds no secret and stores nothing.
 *
 * Deploy: Cloudflare dashboard -> Workers & Pages -> Create -> Worker ->
 * paste this, Deploy. The free plan allows 100,000 requests a day.
 */

/* Only this origin may read the response, so the Worker is not an open proxy
 * that anyone can point at any URL. Change it if the site ever moves. */
const ALLOWED_ORIGIN = "https://jigar-0710.github.io";

/* Tickers only: letters, digits, dot, dash, ampersand, leading ^ for indices.
 * The symbol is the only thing the caller controls, and it is pasted into an
 * upstream URL, so it is checked rather than trusted. */
const TICKER = /^\^?[A-Za-z0-9][A-Za-z0-9.\-&]{0,23}$/;

const headers = (extra) => ({
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Content-Type": "application/json",
  /* A few seconds of edge cache: several viewers asking for the same symbol
   * in the same moment cost one upstream request, and a price that is up to
   * ten seconds old is still a live price. */
  "Cache-Control": "public, max-age=10",
  ...extra,
});

export default {
  async fetch(request) {
    if (request.method === "OPTIONS")
      return new Response(null, { headers: headers({ "Access-Control-Allow-Methods": "GET" }) });
    if (request.method !== "GET")
      return new Response('{"error":"GET only"}', { status: 405, headers: headers() });

    const symbol = new URL(request.url).searchParams.get("symbol") || "";
    if (!TICKER.test(symbol))
      return new Response('{"error":"bad symbol"}', { status: 400, headers: headers() });

    const upstream = "https://query1.finance.yahoo.com/v8/finance/chart/" +
                     encodeURIComponent(symbol) + "?interval=1d&range=1d";

    let r;
    try {
      r = await fetch(upstream, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; StockSeer/1.0)" },
        cf: { cacheTtl: 10, cacheEverything: true },
      });
    } catch (e) {
      return new Response('{"error":"upstream unreachable"}', { status: 502, headers: headers() });
    }
    /* Pass the body through unchanged: the page does its own parsing, and a
     * relay that reshapes data is a second place for it to go wrong. */
    return new Response(r.body, { status: r.status, headers: headers() });
  },
};
