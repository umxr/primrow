import { isDeepStrictEqual } from "node:util";
import { createCatalog, createKeys, inTransaction, type StoreId } from "@primrow/core";
import type { Pool } from "pg";
import { WITH_ACCESS } from "./access.ts";
import type { Graphql } from "./api.ts";
import { type ChangedCollection, COUNT, changedSince, pagesOf } from "./changed-items.ts";
import { type FoundItem, markFound, markMoved, SECONDS_BETWEEN_COMPARISONS } from "./changes.ts";
import { describeError } from "./errors.ts";
import { comparePrices, type PricePosition } from "./fixed-prices.ts";
import { queueImportAfter } from "./import-queue.ts";
import { selectMoved } from "./moved-collections.ts";
import { ifPixelIsFree, keepPixel, removePixel } from "./pixel.ts";
import { ImportError, type Plan, readAll, readPlan } from "./plan.ts";
import { type RunOptions, repeat } from "./repeat.ts";
import type { ConnectApi } from "./shopify.ts";
import { connectTheme } from "./theme-connection.ts";

/** They wait for Shopify most of the time. Each one keeps a connection only while it gets a token. */
const MAX_COMPARISONS = 10;
/** To read more items than this only to compare them takes longer than an import. */
const MAX_FOUND = 10_000;

interface Comparison {
  shop: string;
  clientId: string;
  /** The last import. */
  runId: string;
  storeId: StoreId;
  plan: Plan;
  pricePosition: PricePosition | null;
  since: Date;
  /** The clock of the database before the first request. */
  startedAt: Date;
}

/** The next time is also the time for a new try after a failure or a crash. */
const CLAIM_NEXT = `
  with next as (
    select import.shop, installation.client_id
    from shopify_import import ${WITH_ACCESS}
    where next_comparison_at <= now() and next_attempt_at is null and compare_since is not null
    order by next_comparison_at
    limit $1
    for update of import skip locked
  )
  update shopify_import import set next_comparison_at = now() + ${SECONDS_BETWEEN_COMPARISONS} * interval '1 second'
  from next join shopify_shop on domain = next.shop
  where import.shop = next.shop
  returning import.shop, next.client_id as "clientId", run_id as "runId", store_id as "storeId", plan,
    compare_since as since, price_position as "pricePosition", clock_timestamp() as "startedAt"`;

/** A merchant who moves to a different app of ours has two for some time. */
const FIND_OTHER_APPS = `
  select client_id as "clientId" from shopify_installation
  where shop = $1 and client_id <> $2 and tokens is not null`;

/** The search of Shopify can find a change some time later, so the next comparison looks back. */
const COMPLETE = `
  update shopify_import
  set compare_since = greatest(started_at, $3::timestamptz - interval '5 minutes')
  where shop = $1 and run_id = $2 and next_attempt_at is null`;

/** For the operator. Shopify answered all requests of the comparison. */
const SAVE_END = `
  update shopify_import set compared_at = clock_timestamp()
  where shop = $1 and run_id = $2 and next_attempt_at is null`;

/**
 * An import that is active uses the reads of the last day, and no import is active here. A change that
 * the server gave up stays until a read or the next import, so that the operator learns about it.
 */
const FORGET_OLD_READS = `
  delete from shopify_change
  where shop = $1 and due_at is null and unread_since is null
    and coalesce(read_at, marked_at) < now() - interval '1 day'`;

/** Gives undefined when there are too many. */
async function findChanged(graphql: Graphql, since: Date) {
  type Found = { id: string; updatedAt: string };
  const products = await readAll<Found>(graphql, changedSince("products", since), MAX_FOUND);
  const collections = await readAll<ChangedCollection>(
    graphql,
    changedSince("collections", since, COUNT),
    MAX_FOUND,
  );
  if (products.length + collections.length > MAX_FOUND) return undefined;
  const items: FoundItem[] = [
    ...products.map((product) => ({ ...product, pages: 0 })),
    ...collections.map(({ id, updatedAt, productsCount }) => ({
      id,
      updatedAt,
      pages: pagesOf(productsCount?.count ?? 0),
    })),
  ];
  return { items, collections };
}

/**
 * Compares each shop with Shopify every 5 minutes, until the signal stops it. This finds the changes
 * of the settings and of the fixed prices, for which we get no webhook, and the items whose webhook
 * got lost. It cannot find a deleted item, but the import of each day can. With `publicUrl`, it also
 * keeps the connection of the theme and of the pixel correct.
 */
export async function runComparisons(
  { signal, log }: RunOptions,
  pool: Pool,
  connectApi: ConnectApi,
  publicUrl?: string,
): Promise<void> {
  const keys = createKeys(pool);
  const catalog = createCatalog(pool);
  async function keepOnePixel(
    { shop, clientId, storeId }: Pick<Comparison, "shop" | "clientId" | "storeId">,
    url: string,
  ) {
    const graphql = connectApi({ shop, clientId }, signal);
    if ((await keepPixel(graphql, { keys, storeId, url })) !== "on") return;
    const { rows } = await pool.query<{ clientId: string }>(FIND_OTHER_APPS, [shop, clientId]);
    for (const other of rows) await removePixel(connectApi({ shop, ...other }, signal));
  }
  async function compare({ since, startedAt, ...comparison }: Comparison) {
    const { shop, runId, storeId, plan } = comparison;
    const graphql = connectApi(comparison, signal);
    const present = await readPlan(graphql, () => {}).catch(async (error) => {
      // Shopify answered, but the shop has settings with which Primrow cannot read more.
      if (error instanceof ImportError) await pool.query(SAVE_END, [shop, runId]);
      throw error;
    });
    if (publicUrl) {
      // The comparison must also operate without the theme.
      const connection = { keys, storeId, url: publicUrl };
      const failed = (part: string) => (error: unknown) => {
        if (signal.aborted) return;
        log(`The ${part} of store ${storeId} has no new connection: ${describeError(error)}`);
      };
      await connectTheme(graphql, connection).catch(failed("theme"));
      const keepPixels = () => keepOnePixel(comparison, publicUrl);
      await ifPixelIsFree(storeId, keepPixels).catch(failed("pixel"));
    }
    const hasSamePlan = isDeepStrictEqual(present, plan);
    const found = hasSamePlan ? await findChanged(graphql, since) : undefined;
    if (!found) {
      const reason = hasSamePlan ? "too many items changed" : "the settings of the shop changed";
      log(`Store ${storeId} needs a new import, because ${reason}`);
      await queueImportAfter(pool, runId, comparison);
      return;
    }
    // The watch of the collections does not see a move after an import, or a very late one. The changes
    // of the shop do not wait for this count, because it is not in the transaction.
    const moved = await selectMoved(catalog.forStore(storeId), found.collections);
    await inTransaction(pool, async (client) => {
      const { rowCount } = await client.query(COMPLETE, [shop, runId, startedAt]);
      // A new import finds the same changes.
      if (rowCount === 0) return;
      await markMoved(client, shop, moved);
      await markFound(client, shop, found.items);
      await client.query(FORGET_OLD_READS, [shop]);
    });
    await comparePrices(graphql, pool, comparison, log);
    await pool.query(SAVE_END, [shop, runId]);
  }

  let active = 0;
  await repeat({ signal, log }, "comparisons", async (track) => {
    if (active === MAX_COMPARISONS) return;
    const { rows } = await pool.query<Comparison>(CLAIM_NEXT, [MAX_COMPARISONS - active]);
    for (const comparison of rows) {
      active++;
      track(
        compare(comparison)
          .catch((error) => {
            if (signal.aborted) return;
            const { storeId } = comparison;
            log(`The comparison of store ${storeId} stopped: ${describeError(error)}`);
          })
          .finally(() => active--),
      );
    }
  });
}
