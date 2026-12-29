import type { Pool, PoolClient } from "pg";
import { WITH_ACCESS } from "./access.ts";
import { START } from "./import.ts";
import type { Installation } from "./shopify.ts";

/** To read more changed items than this one by one takes longer than an import. */
export const MANY_CHANGES = 1000;

/**
 * `shops` gives the shop and the client ID of each new import. With a condition on the last import,
 * two servers that find the same shop start only one. The clock runs after the wait for a last batch
 * of the previous run, so that this batch is old.
 */
const queue = (shops: string, condition = "true") => `
  insert into shopify_import as import
    (shop, client_id, run_id, started_at, attempts, next_attempt_at, next_import_at, state)
  select shop, client_id, gen_random_uuid(), clock_timestamp(), 0, clock_timestamp(),
    clock_timestamp() + interval '1 day', $1
  from (${shops}) as new_import (shop, client_id)
  on conflict (shop) do update set
    client_id = excluded.client_id,
    run_id = excluded.run_id,
    started_at = clock_timestamp(),
    attempts = 0,
    next_attempt_at = clock_timestamp(),
    next_import_at = clock_timestamp() + interval '1 day',
    state = excluded.state
  where ${condition}`;

const ONE_SHOP = "values ($2, $3)";
const QUEUE = queue(ONE_SHOP);
/** A person can open a second app of ours. The app of the failed import keeps the work while it has access. */
const QUEUE_AFTER_FAILURE = queue(
  `select $2, coalesce((
     select client_id from shopify_import join shopify_installation using (shop, client_id)
     where shop = $2 and tokens is not null
   ), $3)`,
  "import.state->>'step' = 'failed'",
);
const QUEUE_AFTER_RUN = queue(ONE_SHOP, "import.next_attempt_at is null and import.run_id = $4");
/**
 * A large collection that waits for a later time is not a reason for an import. Many changes start no
 * import after a failed one, because it can fail again immediately. The order
 * makes PostgreSQL use the index. Without it, it can read all changes of all shops for each shop.
 */
const QUEUE_REGULAR = queue(
  `select import.shop, installation.client_id
   from shopify_import import ${WITH_ACCESS}
   where import.next_attempt_at is null and (
     import.next_import_at <= now()
     or import.state->>'step' = 'done' and exists (
       select from shopify_change change
       where change.shop = import.shop and due_at <= now()
       order by marked_at
       offset ${MANY_CHANGES} limit 1
     )
   )
   order by import.shop`,
  "import.next_attempt_at is null",
);

/** Starts a new import, also when one is active. */
export const queueImport = (client: PoolClient, { shop, clientId }: Installation) =>
  client.query(QUEUE, [START, shop, clientId]);

export const queueImportAfterFailure = (pool: Pool, { shop, clientId }: Installation) =>
  pool.query(QUEUE_AFTER_FAILURE, [START, shop, clientId]);

/** Does nothing when this run is active, or is not the last one. */
export const queueImportAfter = (
  database: Pool | PoolClient,
  runId: string,
  { shop, clientId }: Installation,
) => database.query(QUEUE_AFTER_RUN, [START, shop, clientId, runId]);

/** Starts an import for each shop with access: one time each day, and when too many changes wait. */
export const queueRegularImports = (pool: Pool) => pool.query(QUEUE_REGULAR, [START]);
