// Searches before the demo opens. A new search engine is slow in its first searches, and a new small
// server has no reserve of processor time. The first visitor then got an error.
// node apps/demo/warm.ts <the address of the Primrow server>
import { setTimeout as sleep } from "node:timers/promises";

const FAST_MS = 300;
const PAUSE_MS = 200;
/** The searches of the start page: usual words, a typing error, a synonym and a description. */
const TEXTS = ["coffee", "snowbord", "couch", "warm jacket"];
/** A visitor writes the text first, and gets suggestions. The search page also counts the filters. */
const QUERIES = { autocomplete: {}, search: { count: "store", limit: "24" } };

const [address = ""] = process.argv.slice(2);
const { VITE_PRIMROW_KEY: key = "", WARM_SECONDS = "60" } = process.env;
if (!URL.canParse(address) || !key.startsWith("pk_")) {
  console.error("Give the address of the Primrow server, and its public key in VITE_PRIMROW_KEY.");
  process.exit(1);
}
const limitMs = Number(WARM_SECONDS) * 1000;

/** A new store has no products in its index for some moments, and then has nothing to search. */
async function isFast(path: keyof typeof QUERIES, q: string, signal: AbortSignal) {
  const start = performance.now();
  try {
    const query = new URLSearchParams({ key, q, locale: "en", country: "GB", ...QUERIES[path] });
    const response = await fetch(`${address}/v1/${path}?${query}`, { signal });
    const { products = [] } = await response.json();
    return response.ok && products.length > 0 && performance.now() - start < FAST_MS;
  } catch {
    return false;
  }
}

async function areAllFast(signal: AbortSignal) {
  let all = true;
  for (const q of TEXTS) {
    for (const path of ["autocomplete", "search"] as const)
      all = (await isFast(path, q, signal)) && all;
  }
  return all;
}

const start = performance.now();
const signal = AbortSignal.timeout(limitMs);
let fast = await areAllFast(signal);
while (!fast && !signal.aborted) {
  await sleep(PAUSE_MS);
  fast = await areAllFast(signal);
}
const seconds = Math.round((performance.now() - start) / 1000);
// A slow demo is better than no demo, so this is not an error.
console.log(`The search is ${fast ? "fast" : "still slow"} after ${seconds} s`);
