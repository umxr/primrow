// No answer of Shopify moves the time of a deletion to an earlier moment, and each new time is at least
// one day in the future. This file tries all sequences of three events after an uninstall.
import { createHmac, randomBytes } from "node:crypto";
import { migrate } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createShopify, deleteRemovedStores, migrations } from "./index.ts";
import { findShopsWithoutAccess } from "./removal.ts";

// The pauses between the tries of a request.
vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const DAY = 86_400_000;
const oldApp = { clientId: "old-app", secret: "old-secret" };
const newApp = { clientId: "new-app", secret: "new-secret" };
type App = typeof oldApp;

let database: TestDatabase;
let pool: Pool;
let servers: ReturnType<typeof createShopify>[];
/** The status that Shopify gives for each request for tokens of this shop, or 0 for no answer. */
const statuses = new Map<string, number>();
/** The tokens that operate, with their app and their shop. */
const tokens = new Map<string, string>();

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url, max: 30 });
  await migrate(pool);
  await migrate(pool, migrations);
  const encryptionKey = randomBytes(32);
  servers = [0, 1].map(() =>
    createShopify({
      ...{ pool, webhookPool: pool, apps: [oldApp, newApp], encryptionKey, log: () => {} },
    }),
  );
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(address);
    const status = statuses.get(hostname) ?? 200;
    if (!pathname.endsWith("/access_token")) {
      const token = new Headers(init.headers).get("x-shopify-access-token") ?? "";
      if (!tokens.has(token)) return new Response("{}", { status: 401 });
      return Response.json({ data: { shopLocales: [{ locale: "de", primary: true }] } });
    }
    const wanted = new URLSearchParams(String(init.body));
    const old = wanted.get("refresh_token");
    if (old && !tokens.has(old)) return Response.json({ error: "invalid_grant" }, { status: 401 });
    if (status === 0) throw new TypeError("fetch failed");
    if (status !== 200) return new Response("{}", { status });
    if (String(init.body).includes("%3Aonline-access-token")) {
      const user = { id: 1, first_name: "Olive", last_name: "Owner" };
      return Response.json({ access_token: "online", associated_user: user });
    }
    const [access_token, refresh_token] = [1, 2].map(() => randomBytes(8).toString("hex"));
    for (const token of [access_token, refresh_token]) {
      if (token) tokens.set(token, `${wanted.get("client_id")} ${hostname}`);
    }
    const times = { expires_in: 3600, refresh_token_expires_in: 7_776_000 };
    return Response.json({ access_token, refresh_token, ...times, scope: "read_products" });
  });
}, 120_000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await pool?.end();
  await database?.stop();
});

const sign = (app: App, text: string, form: "base64" | "base64url") =>
  createHmac("sha256", app.secret).update(text).digest(form);

function open(shop: string, app: App, status: number, server = servers[0]) {
  statuses.set(shop, status);
  const now = Math.floor(Date.now() / 1000);
  const site = { iss: `https://${shop}/admin`, dest: `https://${shop}` };
  const content = [
    { alg: "HS256" },
    { ...site, aud: app.clientId, sub: "1", nbf: now, iat: now, exp: now + 60 },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return server?.openApp(`${content}.${sign(app, content, "base64url")}`).then(
    () => true,
    () => false,
  );
}

function tell(shop: string, app: App, topic: string, daysAgo = 0, payload: object = {}) {
  if (topic === "app/uninstalled" && daysAgo === 0) {
    for (const [token, owner] of tokens) {
      if (owner === `${app.clientId} ${shop}`) tokens.delete(token);
    }
  }
  const body = JSON.stringify({ shop_domain: shop, ...payload });
  const headers = new Headers({
    "x-shopify-topic": topic,
    "x-shopify-shop-domain": shop,
    "x-shopify-triggered-at": new Date(Date.now() - daysAgo * DAY).toISOString(),
    "x-shopify-hmac-sha256": sign(app, body, "base64"),
  });
  return servers[1]?.receiveWebhook(headers, Buffer.from(body));
}

/** `days` is the time since the uninstall of the old app. */
type Event = (shop: string, days: number) => Promise<unknown> | undefined;
const answers: Record<string, Event> = {
  "new app: 400": (shop) => open(shop, newApp, 400),
  "new app: 401": (shop) => open(shop, newApp, 401),
  "new app: 403": (shop) => open(shop, newApp, 403, servers[1]),
  "new app: no answer": (shop) => open(shop, newApp, 0),
  "new app: confirmed": (shop) => open(shop, newApp, 200),
  "old app: 400": (shop) => open(shop, oldApp, 400),
  "old app: 403": (shop) => open(shop, oldApp, 403),
  "old app: no answer": (shop) => open(shop, oldApp, 0, servers[1]),
};
const messages: Record<string, Event> = {
  "new app: uninstall": (shop) => tell(shop, newApp, "app/uninstalled"),
  "new app: permissions": (shop) =>
    tell(shop, newApp, "app/scopes_update", 0, { current: ["read_products"] }),
  "old app: the first message again": (shop, days) => tell(shop, oldApp, "app/uninstalled", days),
  "old app: late shop/redact": (shop, days) => tell(shop, oldApp, "shop/redact", days - 2),
};
const events = Object.entries({ ...answers, ...messages });

/** Makes each saved time of all shops older, as if these days passed. */
async function passDays(days: number) {
  const { rows } = await pool.query<{ name: string }>(
    `select column_name as name from information_schema.columns
     where table_name = 'shopify_installation' and data_type = 'timestamp with time zone'`,
  );
  const changes = rows.map(({ name }) => `${name} = ${name} - ${days} * interval '1 day'`);
  await pool.query(`update shopify_installation set ${changes.join()}`);
}

/** The days until the deletion of each shop that has a time for it. */
async function readTimes() {
  const found = await findShopsWithoutAccess(pool);
  return new Map(
    found.flatMap(({ shop, deletionAt }) =>
      deletionAt ? [[shop, (deletionAt.getTime() - Date.now()) / DAY]] : [],
    ),
  );
}
const readShops = async () =>
  new Set(
    (await pool.query<{ domain: string }>("select domain from shopify_shop")).rows.map(
      ({ domain }) => domain,
    ),
  );

it("never makes the time of a deletion earlier, and deletes no store before the time that it told", async () => {
  const each = [0, 1, 2].reduce<(typeof events)[]>(
    (all) => all.flatMap((before) => events.map((event) => [...before, event])),
    [[]],
  );
  const shops = each.map((steps, index) => ({ shop: `sequence-${index}.myshopify.com`, steps }));
  await Promise.all(shops.map(({ shop }) => open(shop, oldApp, 200)));
  await passDays(1);
  await Promise.all(shops.map(({ shop }) => tell(shop, oldApp, "app/uninstalled")));

  const mistakes: string[] = [];
  let told = await readTimes();
  expect(told.size).toBe(shops.length);
  /** The deletion must follow the last time that the server told before it. */
  async function check(step: number, passed: number, isAnswer: (name: string) => boolean) {
    const signal = new AbortController().signal;
    await deleteRemovedStores(pool, { signal, log: () => {} });
    const [times, present] = [await readTimes(), await readShops()];
    for (const { shop, steps } of shops) {
      const before = told.get(shop);
      const after = times.get(shop);
      const names = steps.slice(0, step + 1).map(([name]) => name);
      const say = (text: string) => mistakes.push(`${names.join(", ")}: ${text}`);
      const last = before === undefined ? undefined : before - passed;
      if (!present.has(shop)) {
        if (told.has(shop) && (last ?? 0) > 0.001)
          say(`deleted ${last?.toFixed(1)} days too early`);
        continue;
      }
      if (after === undefined) continue;
      if (last === undefined) {
        if (after < 1) say(`a new time only ${after.toFixed(1)} days before the deletion`);
      } else if (after < last - 0.001 && (isAnswer(names.at(-1) ?? "") || after < 1)) {
        say(`the time moved from ${last.toFixed(1)} to ${after.toFixed(1)} days`);
      }
    }
    told = times;
  }

  for (const step of [0, 1, 2]) {
    await passDays(3.4);
    await check(step - 1, 3.4, () => true);
    const present = await readShops();
    await Promise.all(
      shops.map(({ shop, steps }) =>
        // Without a store, an opening is a first installation.
        present.has(shop) ? steps[step]?.[1](shop, 3.4 * (step + 1)) : undefined,
      ),
    );
    await check(step, 0, (name) => name in answers);
  }
  await passDays(30);
  const planned = told.size;
  await check(2, 30, () => true);
  expect(planned, "some stores wait for their deletion at the end").toBeGreaterThan(50);
  expect([...new Set(mistakes)]).toEqual([]);
});
