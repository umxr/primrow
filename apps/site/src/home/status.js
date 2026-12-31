const TEXTS = {
  operates: ["Primrow operates", "The search and the app answer as usual."],
  slow: ["Primrow is slow", "The search and the app answer, but later than usual."],
  search: ["The search does not operate", "Themes show the products of Shopify in this time."],
  database: [
    "Merchants cannot save their work",
    "The database does not operate. Shoppers can search for one hour at most.",
  ],
  stopped: [
    "Primrow does not answer",
    "Themes show the products of Shopify in this time, and the app does not open.",
  ],
  unknown: [
    "This page cannot check Primrow now",
    "This does not tell that Primrow stopped. Look at your connection, then load the page again.",
  ],
};

/** Caddy asks the server for stores. See infra/demo/Caddyfile. */
async function check() {
  const wait = new AbortController();
  setTimeout(() => wait.abort(), 20_000);
  const answer = await fetch("/status/now", { signal: wait.signal }).catch(() => undefined);
  const body = await answer?.json().catch(() => undefined);
  if (!body?.dependencies) return answer?.status >= 500 ? "stopped" : "unknown";
  if (body.dependencies.search !== "up") return "search";
  if (body.dependencies.database !== "up") return "database";
  return Number(answer.headers.get("x-answer-ms")) > 1000 ? "slow" : "operates";
}

const [title, text] = document.querySelectorAll("[role=status] > *");
const time = document.querySelector(".time");

async function show() {
  const [name, meaning] = TEXTS[await check()];
  // A screen reader tells each change, so the same text stays as it is.
  if (title.textContent !== name) {
    title.textContent = name;
    text.textContent = meaning;
  }
  time.textContent = `Last check: ${new Date().toLocaleTimeString([], { timeStyle: "short" })}`;
  setTimeout(show, 30_000);
}
title.textContent = "Checking…";
show();
