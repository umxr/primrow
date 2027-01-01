// Runs in the server process, before the server. It sends each request for a Shopify store to the
// false Shopify of the test, and each request for Google or for the Partner API to its false server.
const shopify = process.env.FAKE_SHOPIFY_URL;
const google = process.env.FAKE_GOOGLE_URL ?? "http://127.0.0.1:1";
const partners = process.env.FAKE_PARTNERS_URL ?? "http://127.0.0.1:1";
const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  // A copy of a request loses the signal that stops it, so each call also gets the original one.
  const own = init?.signal ? { signal: init.signal } : {};
  if (/(^|\.)(google|googleapis)\.com$/.test(url.hostname)) {
    return realFetch(new Request(`${google}${url.pathname}${url.search}`, request), own);
  }
  if (url.hostname === "partners.shopify.com") {
    return realFetch(new Request(`${partners}${url.pathname}${url.search}`, request), own);
  }
  if (!url.hostname.endsWith(".myshopify.com")) return realFetch(request, own);
  request.headers.set("x-test-shop", url.hostname);
  return realFetch(new Request(`${shopify}${url.pathname}${url.search}`, request), own);
};
