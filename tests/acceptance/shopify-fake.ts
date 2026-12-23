// Runs in the server process, before the server. It sends each request for a Shopify store to the
// false Shopify of the test, and stops all other requests to the internet.
const shopify = process.env.FAKE_SHOPIFY_URL;
const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (!url.hostname.endsWith(".myshopify.com")) return realFetch(request);
  request.headers.set("x-test-shop", url.hostname);
  return realFetch(new Request(`${shopify}${url.pathname}${url.search}`, request));
};
