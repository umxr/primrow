import { setTimeout as sleep } from "node:timers/promises";
import { inTransaction, type Plan, type StoreId, setPlan } from "@primrow/core";
import type { Pool } from "pg";
import { type PartnerAccess, requestPartnerGraphql, ShopifyError } from "./api.ts";
import { describeError } from "./errors.ts";
import { type RunOptions, repeat } from "./repeat.ts";
import type { ConnectApi, Installation } from "./shopify.ts";

/** The app of the App Store, for which Shopify takes the payment. */
export interface PaidApp {
  clientId: string;
  partner: PartnerAccess;
  /** By the handle of the plan in Shopify. */
  plans: ReadonlyMap<string, Plan>;
}

/** The handle of a plan. Null when Shopify gave the plan without one. */
type Handle = string | null;

/** What Shopify told about the plan of one shop. The times are ISO texts in UTC. */
type Subscription =
  | { state: "none" }
  /** `next` is the plan that replaces this one later. */
  | { state: "trial"; handle: Handle; endsAt: string; next?: { handle: Handle } }
  | { state: "active"; handle: Handle; renewsAt: string; next?: { handle: Handle } }
  /** Cancelled, but still there until the end. */
  | { state: "ending"; handle: Handle; endsAt: string };

/** A plan without a name is a plan that the settings of this server do not have. */
export type BillingState =
  /** The merchant does not pay for this store in the shop platform. */
  | { state: "off" }
  /** The platform never told the plan. */
  | { state: "unknown"; url?: string }
  | { state: "none"; url: string }
  | { state: "trial"; plan?: string; endsAt: string; next?: { plan?: string }; url: string }
  | { state: "active"; plan?: string; renewsAt: string; next?: { plan?: string }; url: string }
  | { state: "ending"; plan?: string; endsAt: string; url: string };

export interface Billing {
  /** Asks only the database. But it waits some seconds for a read that an opening started. */
  read(storeId: StoreId): Promise<BillingState>;
}

/** The person who opens the app, or the page of the plan, waits this long for Shopify. */
const MAX_WAIT_MS = 4000;
const HOURS_BETWEEN_READS = 6;
const MINUTES_AFTER_FAILURE = 5;
/** Shopify permits 4 requests each second. Two servers and the openings of the app share them. */
const PAUSE_MS = 1000;
const PARTNER_TIMEOUT_MS = 30_000;

const READ_IDS = "{ shop { id } currentAppInstallation { app { id handle } } }";
interface Ids {
  shop: { id: string };
  currentAppInstallation: { app: { id: string; handle: string | null } };
}
const READ_SUBSCRIPTION = `
  query ($appId: ID!, $shopId: ID!) {
    activeSubscription(appId: $appId, shopId: $shopId) {
      cancelAtEndOfCycle
      trialEndsAt
      currentBillingCycle { endTime }
      items { handle }
      pendingUpdate { items { handle } }
    }
  }`;

const wrongShape = () => new ShopifyError("Shopify gave a plan that Primrow cannot read", 200);

function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw wrongShape();
  return value as Record<string, unknown>;
}

function readTime(value: unknown): string {
  const time = new Date(typeof value === "string" ? value : Number.NaN);
  if (Number.isNaN(time.getTime())) throw wrongShape();
  return time.toISOString();
}

function readHandle(items: unknown): Handle {
  if (!Array.isArray(items)) throw wrongShape();
  const handles = items.map((item) => readObject(item).handle);
  return handles.find((handle) => typeof handle === "string") ?? null;
}

/** Only a correct answer with null is "no plan". Each other answer without a plan throws. */
function toSubscription(answer: unknown): Subscription {
  const { activeSubscription } = readObject(answer);
  if (activeSubscription === null) return { state: "none" };
  const { cancelAtEndOfCycle, trialEndsAt, currentBillingCycle, items, pendingUpdate } =
    readObject(activeSubscription);
  if (typeof cancelAtEndOfCycle !== "boolean") throw wrongShape();
  const handle = readHandle(items);
  const isTrial = currentBillingCycle === null;
  const end = readTime(isTrial ? trialEndsAt : readObject(currentBillingCycle).endTime);
  if (cancelAtEndOfCycle) return { state: "ending", handle, endsAt: end };
  const nextHandle = pendingUpdate ? readHandle(readObject(pendingUpdate).items) : handle;
  const next = nextHandle !== handle && { next: { handle: nextHandle } };
  return isTrial
    ? { state: "trial", handle, endsAt: end, ...next }
    : { state: "active", handle, renewsAt: end, ...next };
}

const endOf = (subscription: Subscription) => {
  if (subscription.state === "none") return undefined;
  return subscription.state === "active" ? subscription.renewsAt : subscription.endsAt;
};

interface Claimed {
  shop: string;
  storeId: StoreId;
  /** The last answer. */
  subscription: Subscription | null;
}
/** The next read in the background, for the case that the present one fails. */
const NEXT_TRY = `now() + ${MINUTES_AFTER_FAILURE} * interval '1 minute'`;
const CLAIMED = `shop, subscription,
  (select store_id from shopify_shop where domain = present.shop) as "storeId"`;
/** For an opening, which always reads the plan. */
const CLAIM = `
  insert into shopify_billing as present (shop, next_read_at) values ($1, ${NEXT_TRY})
  on conflict (shop) do update set next_read_at = excluded.next_read_at
  returning ${CLAIMED}`;
/** Gives no row to the second one of two servers, because it sees the time of the first one. */
const CLAIM_DUE = `
  insert into shopify_billing as present (shop, next_read_at)
  select shop, ${NEXT_TRY}
  from shopify_installation left join shopify_billing using (shop)
  where client_id = $1 and tokens is not null and coalesce(next_read_at <= now(), true)
  order by next_read_at nulls first
  limit 1
  on conflict (shop) do update set next_read_at = excluded.next_read_at
    where present.next_read_at <= now()
  returning ${CLAIMED}`;

const SAVE_APP = "update shopify_billing set app_handle = $2 where shop = $1";

/** An older answer can come after a newer one. Shopify can tell the next state some time after an end. */
const SAVE = `
  update shopify_billing set subscription = $2, read_at = $3, next_read_at = case
    when $4::timestamptz <= now() then ${NEXT_TRY}
    else least($4, now() + ${HOURS_BETWEEN_READS} * interval '1 hour') end
  where shop = $1 and (read_at is null or read_at <= $3)`;

const FIND = `
  select shop, app_handle as "appHandle", subscription
  from shopify_shop
  join shopify_installation on shop = domain
  left join shopify_billing using (shop)
  where store_id = $1 and client_id = $2 and tokens is not null`;
interface Found {
  shop: string;
  appHandle: string | null;
  subscription: Subscription | null;
}

/** Shopify shows the plans there, and then brings the merchant back to the app. */
const urlOf = (shop: string, appHandle: string) =>
  `https://admin.shopify.com/store/${shop.replace(/\.myshopify\.com$/, "")}/charges/${appHandle}/pricing_plans`;

export interface BillingOfShops extends Billing {
  /**
   * Reads the plan again, because the merchant comes back from the page with the plans through an
   * opening. Waits some seconds when the plan can be new. Never rejects, so the app always opens.
   */
  open(installation: Installation): Promise<void>;
  /** Reads each plan again after some hours, and at its end. */
  run(options: RunOptions): Promise<void>;
}

export function createBilling(
  pool: Pool,
  connectApi: ConnectApi,
  { clientId, partner, plans }: PaidApp,
  log: (message: string) => void,
): BillingOfShops {
  /** The last read of each shop that an opening started. These promises never reject. */
  const openings = new Map<string, Promise<void>>();
  const waitFor = (reading: Promise<void>) =>
    Promise.race([reading, sleep(MAX_WAIT_MS, undefined, { ref: false })]);

  const planOf = (handle: Handle) => (handle === null ? undefined : plans.get(handle));
  const nameOf = (handle: Handle) => {
    const plan = planOf(handle);
    return plan && { plan: plan.name };
  };

  function describe({ shop, appHandle, subscription }: Found): BillingState {
    if (!appHandle) return { state: "unknown" };
    const url = urlOf(shop, appHandle);
    if (!subscription) return { state: "unknown", url };
    if (subscription.state === "none") return { state: "none", url };
    if (subscription.state === "ending") {
      const { handle, ...facts } = subscription;
      return { ...facts, ...nameOf(handle), url };
    }
    const { handle, next, ...facts } = subscription;
    const waiting = next && { next: { ...nameOf(next.handle) } };
    return { ...facts, ...nameOf(handle), ...waiting, url };
  }

  /** One line for each answer. The handles are not secret. */
  function warnAboutPlans(storeId: StoreId, subscription: Subscription) {
    if (subscription.state === "none") return;
    const handles = [subscription.handle];
    if (subscription.state !== "ending" && subscription.next)
      handles.push(subscription.next.handle);
    const unknown = handles.filter((handle) => !planOf(handle));
    if (unknown.length === 0) return;
    const names = unknown.map((handle) => handle ?? "a plan without a handle").join(", ");
    log(`Store ${storeId} has a plan that is not in SHOPIFY_PLANS: ${names}`);
  }

  /** Never rejects. Without a correct answer, the last one stays. */
  async function refresh({ shop, storeId }: Claimed, signal: AbortSignal) {
    try {
      const askedAt = new Date();
      const ids = await connectApi({ shop, clientId }, signal)<Ids>(READ_IDS);
      const { app } = ids.currentAppInstallation;
      if (!app.handle) throw new ShopifyError("Shopify gave no handle for the paid app", 200);
      await pool.query(SAVE_APP, [shop, app.handle]);
      const answer = await requestPartnerGraphql(
        partner,
        READ_SUBSCRIPTION,
        { appId: app.id, shopId: ids.shop.id },
        AbortSignal.any([signal, AbortSignal.timeout(PARTNER_TIMEOUT_MS)]),
      );
      const subscription = toSubscription(answer);
      const values = [shop, JSON.stringify(subscription), askedAt, endOf(subscription)];
      await inTransaction(pool, async (client) => {
        const { rowCount } = await client.query(SAVE, values);
        if (rowCount === 0) return;
        const plan = subscription.state === "none" ? undefined : planOf(subscription.handle);
        await setPlan(client, storeId, plan);
      });
      warnAboutPlans(storeId, subscription);
    } catch (error) {
      if (signal.aborted) return;
      log(`The server did not read the plan of store ${storeId}: ${describeError(error)}`);
    }
  }

  async function find(storeId: StoreId) {
    const { rows } = await pool.query<Found>(FIND, [storeId, clientId]);
    return rows[0];
  }

  return {
    async read(storeId) {
      const found = await find(storeId);
      if (!found) return { state: "off" };
      const reading = openings.get(found.shop);
      if (!reading) return describe(found);
      // The merchant possibly comes back with a new plan, and must not see the old one.
      await waitFor(reading);
      return describe((await find(storeId)) ?? found);
    },
    async open(installation) {
      const { shop } = installation;
      if (installation.clientId !== clientId) return;
      try {
        const { rows } = await pool.query<Claimed>(CLAIM, [shop]);
        if (!rows[0]) return;
        const { subscription } = rows[0];
        // Not one read for two openings: the earlier one possibly started before the merchant paid.
        const reading = refresh(rows[0], new AbortController().signal).then(() => {
          if (openings.get(shop) === reading) openings.delete(shop);
        });
        openings.set(shop, reading);
        const isKnown = subscription !== null && subscription.state !== "none";
        if (!isKnown) await waitFor(reading);
      } catch (error) {
        log(`The server cannot read a plan at an opening: ${describeError(error)}`);
      }
    },
    async run({ signal, log }) {
      let isReading = false;
      await repeat({ signal, log }, "plans", async (track) => {
        if (isReading) return;
        const { rows } = await pool.query<Claimed>(CLAIM_DUE, [clientId]);
        if (!rows[0]) return;
        isReading = true;
        track(
          refresh(rows[0], signal)
            .then(() => sleep(PAUSE_MS, undefined, { signal }).catch(() => {}))
            .finally(() => {
              isReading = false;
            }),
        );
      });
    },
  };
}
