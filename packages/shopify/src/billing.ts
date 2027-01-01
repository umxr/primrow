import { setTimeout as sleep } from "node:timers/promises";
import { inTransaction, type Plan, type StoreId, setPlan } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { NoAccessError, type PartnerAccess, requestPartnerGraphql, ShopifyError } from "./api.ts";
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
  /** Without a time when Shopify told none, for example for a plan without a payment. */
  | { state: "active"; handle: Handle; renewsAt?: string; next?: { handle: Handle } }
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
  | { state: "active"; plan?: string; renewsAt?: string; next?: { plan?: string }; url: string }
  | { state: "ending"; plan?: string; endsAt: string; url: string };

export interface Billing {
  /** Asks only the database. But it waits some seconds for a read that an opening started. */
  read(storeId: StoreId): Promise<BillingState>;
}

/** The person who opens the app, or the page of the plan, waits this long for Shopify. */
const MAX_WAIT_MS = 4000;
const HOURS_BETWEEN_READS = 6;
const MINUTES_AFTER_FAILURE = 5;
/** Between the starts of two reads. Shopify permits 4 each second, and two servers share them. */
const PAUSE_MS = 1000;
/** The next read of the store waits for the end of this one. */
const READ_TIMEOUT_MS = 5000;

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

/** An item can also be an event that the merchant pays for, so a plan of the settings is first. */
function readHandle(items: unknown, plans: PaidApp["plans"]): Handle {
  if (!Array.isArray(items) || items.length === 0) throw wrongShape();
  const handles = items.map((item): Handle => {
    const { handle } = readObject(item);
    if (handle !== null && typeof handle !== "string") throw wrongShape();
    return handle;
  });
  const isKnown = (handle: Handle) => handle !== null && plans.has(handle);
  return handles.find(isKnown) ?? handles.find((handle) => handle !== null) ?? null;
}

/** Only a correct answer with null is "no plan". Each other answer without a plan throws. */
function toSubscription(answer: unknown, plans: PaidApp["plans"]): Subscription {
  const { activeSubscription } = readObject(answer);
  if (activeSubscription === null) return { state: "none" };
  const { cancelAtEndOfCycle, trialEndsAt, currentBillingCycle, items, pendingUpdate } =
    readObject(activeSubscription);
  if (typeof cancelAtEndOfCycle !== "boolean") throw wrongShape();
  const handle = readHandle(items, plans);
  const nextHandle =
    pendingUpdate === null ? handle : readHandle(readObject(pendingUpdate).items, plans);
  const next = nextHandle !== handle && { next: { handle: nextHandle } };
  const cycleEnd =
    currentBillingCycle === null ? undefined : readTime(readObject(currentBillingCycle).endTime);
  const lastTrialEnd = trialEndsAt === null ? undefined : readTime(trialEndsAt);
  // A trial that is over can still be there. Without a cycle, Shopify did not start the next state yet.
  const isTrial = lastTrialEnd && (!cycleEnd || new Date(lastTrialEnd) > new Date());
  const trialEnd = isTrial ? lastTrialEnd : undefined;
  if (cancelAtEndOfCycle) {
    const endsAt = trialEnd ?? cycleEnd;
    if (!endsAt) throw wrongShape();
    return { state: "ending", handle, endsAt };
  }
  if (trialEnd) return { state: "trial", handle, endsAt: trialEnd, ...next };
  return { state: "active", handle, ...(cycleEnd && { renewsAt: cycleEnd }), ...next };
}

/** Shopify refuses this shop: it is frozen or closed, or the app has no access. */
const isShopRefused = (error: unknown) =>
  error instanceof NoAccessError || (error instanceof ShopifyError && error.isRefusal);

/**
 * Gives an error when the signal ends, but does not stop the work: Shopify possibly gave new tokens
 * already, and the server must save them.
 */
const waitUntil = <T>(signal: AbortSignal, work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => {
      const stop = () => reject(new ShopifyError("Shopify did not answer in time"));
      if (signal.aborted) stop();
      signal.addEventListener("abort", stop, { once: true });
    }),
  ]);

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
interface Read extends Claimed {
  /** A person waits for it. */
  isOpening: boolean;
  /** Never rejects. */
  ended: Promise<void>;
  end: () => void;
}
/** The next read in the background, for the case that the present one fails. */
const NEXT_TRY = `now() + ${MINUTES_AFTER_FAILURE} * interval '1 minute'`;
const CLAIMED = `shop, subscription,
  (select store_id from shopify_shop where domain = present.shop) as "storeId"`;
/** For an opening, which always reads the plan. */
const CLAIM = `
  insert into shopify_billing as present (shop, client_id, next_read_at)
  select shop, client_id, ${NEXT_TRY}
  from shopify_installation where shop = $1 and client_id = $2 and tokens is not null
  on conflict (shop, client_id) do update set next_read_at = excluded.next_read_at
  returning ${CLAIMED}`;
/** Gives no row to the second one of two servers, because it sees the time of the first one. */
const CLAIM_DUE = `
  insert into shopify_billing as present (shop, client_id, next_read_at)
  select shop, client_id, ${NEXT_TRY}
  from shopify_installation left join shopify_billing using (shop, client_id)
  where client_id = $1 and tokens is not null and coalesce(next_read_at <= now(), true)
  order by next_read_at nulls first
  limit 1
  on conflict (shop, client_id) do update set next_read_at = excluded.next_read_at
    where present.next_read_at <= now()
  returning ${CLAIMED}`;

const SAVE_APP = "update shopify_billing set app_handle = $3 where shop = $1 and client_id = $2";
const LATER = `now() + ${HOURS_BETWEEN_READS} * interval '1 hour'`;
const WAIT = `update shopify_billing set next_read_at = ${LATER} where shop = $1 and client_id = $2`;

/**
 * An older answer can come after a newer one, and also after an uninstall. Shopify can tell the next
 * state some minutes after an end. When it does not, the next regular read is sufficient.
 */
const SAVE = `
  update shopify_billing as billing set subscription = $3, read_at = $4, next_read_at = case
    when $5::timestamptz <= now() - interval '1 hour' then ${LATER}
    when $5 <= now() then ${NEXT_TRY}
    else least($5, ${LATER}) end
  from shopify_installation as installation
  where (billing.shop, billing.client_id) = ($1, $2) and (read_at is null or read_at <= $4)
    and (installation.shop, installation.client_id) = ($1, $2) and tokens is not null`;

const FIND = `
  select shop, app_handle as "appHandle", subscription
  from shopify_shop
  join shopify_installation on shop = domain
  left join shopify_billing using (shop, client_id)
  where store_id = $1 and client_id = $2 and tokens is not null`;
interface Found {
  shop: string;
  appHandle: string | null;
  subscription: Subscription | null;
}

const FORGET = `
  with old as (
    delete from shopify_billing where shop = $1 and client_id = $2 returning shop, subscription
  )
  select store_id as "storeId" from old join shopify_shop on domain = shop
  where subscription is not null`;

/**
 * For an app that lost its access to a shop. After the first answer about the paid app, the maximums of
 * the store are from Shopify. Before it, they are the ones of the operator, and stay.
 */
export async function forgetPlan(
  client: PoolClient,
  { shop, clientId }: Installation,
  paidApp: PaidApp | undefined,
) {
  const { rows } = await client.query<{ storeId: StoreId }>(FORGET, [shop, clientId]);
  if (rows[0] && clientId === paidApp?.clientId) await setPlan(client, rows[0].storeId, undefined);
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
  const stopping = new AbortController();
  const pause = (ms: number) => sleep(ms, undefined, { signal: stopping.signal }).catch(() => {});
  const waitFor = ({ ended }: Read) => Promise.race([ended, pause(MAX_WAIT_MS)]);

  /** One read of each store at most. The next one of a store starts after the end of this one. */
  const running = new Map<StoreId, Read>();
  /** Also one of each store at most. Each opening before its start can use it. */
  const waiting = new Map<StoreId, Read>();
  let isPausing = false;
  let wasOpening = false;

  function startNext() {
    if (stopping.signal.aborted) {
      // The background waits for the end of its read, also when the read does not start.
      for (const { end } of waiting.values()) end();
      waiting.clear();
    }
    if (isPausing) return;
    const ready = [...waiting.values()].filter(({ storeId }) => !running.has(storeId));
    // The openings come first, but after each of them, a background read gets its turn.
    const read = ready.find(({ isOpening }) => isOpening !== wasOpening) ?? ready[0];
    if (!read) return;
    wasOpening = read.isOpening;
    const { storeId } = read;
    waiting.delete(storeId);
    running.set(storeId, read);
    isPausing = true;
    void pause(PAUSE_MS).then(() => {
      isPausing = false;
      startNext();
    });
    void refresh(read).then(() => {
      running.delete(storeId);
      read.end();
      startNext();
    });
  }

  function queue(claimed: Claimed, { isOpening }: { isOpening: boolean }): Read {
    const present = waiting.get(claimed.storeId);
    if (present) {
      present.isOpening ||= isOpening;
      return present;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const read = { ...claimed, isOpening, ended: promise, end: resolve };
    waiting.set(claimed.storeId, read);
    startNext();
    return read;
  }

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
  async function refresh({ shop, storeId }: Claimed) {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
    try {
      const askedAt = new Date();
      const asking = connectApi({ shop, clientId }, signal)<Ids>(READ_IDS);
      const ids = await waitUntil(signal, asking).catch(async (error) => {
        if (isShopRefused(error)) await pool.query(WAIT, [shop, clientId]);
        throw error;
      });
      const { app } = ids.currentAppInstallation;
      if (!app.handle) throw new ShopifyError("Shopify gave no handle for the paid app", 200);
      await pool.query(SAVE_APP, [shop, clientId, app.handle]);
      const question = { appId: app.id, shopId: ids.shop.id };
      const answer = await requestPartnerGraphql(partner, READ_SUBSCRIPTION, question, signal);
      const subscription = toSubscription(answer, plans);
      const end = endOf(subscription);
      const values = [shop, clientId, JSON.stringify(subscription), askedAt, end];
      await inTransaction(pool, async (client) => {
        const { rowCount } = await client.query(SAVE, values);
        if (rowCount === 0) return;
        const plan = subscription.state === "none" ? undefined : planOf(subscription.handle);
        await setPlan(client, storeId, plan);
      });
      warnAboutPlans(storeId, subscription);
    } catch (error) {
      if (stopping.signal.aborted) return;
      log(`The server did not read the plan of store ${storeId}: ${describeError(error)}`);
    }
  }

  async function find(storeId: StoreId) {
    const { rows } = await pool.query<Found>(FIND, [storeId, clientId]);
    return rows[0];
  }

  return {
    async read(storeId) {
      // The merchant possibly comes back with a new plan, and must not see the old one.
      const last = waiting.get(storeId) ?? running.get(storeId);
      if (last?.isOpening) await waitFor(last);
      const found = await find(storeId);
      return found ? describe(found) : { state: "off" };
    },
    async open(installation) {
      if (installation.clientId !== clientId) return;
      try {
        const { rows } = await pool.query<Claimed>(CLAIM, [installation.shop, clientId]);
        if (!rows[0]) return;
        const read = queue(rows[0], { isOpening: true });
        const { subscription } = rows[0];
        if (!subscription || subscription.state === "none") await waitFor(read);
      } catch (error) {
        log(`The server cannot read a plan at an opening: ${describeError(error)}`);
      }
    },
    async run({ signal, log }) {
      signal.addEventListener("abort", () => stopping.abort(), { once: true });
      let isReading = false;
      await repeat({ signal, log }, "plans", async (track) => {
        if (isReading) return;
        const { rows } = await pool.query<Claimed>(CLAIM_DUE, [clientId]);
        if (!rows[0]) return;
        isReading = true;
        track(
          queue(rows[0], { isOpening: false }).ended.then(() => {
            isReading = false;
          }),
        );
      });
    },
  };
}
