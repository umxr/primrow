import type { StoreId, StoreProblem } from "@primrow/core";
import type { Pool } from "pg";
import { MAX_ATTEMPTS } from "./changes.ts";
import { MAX_ATTEMPTS_AFTER_UNKNOWN_ERROR } from "./import.ts";
import type { ImportFailure } from "./plan.ts";

/** What the operator of the server must know about one shop. */
export interface ShopState {
  /** It is the name of a merchant, so it must not go into a log or an alert. */
  domain: string;
  import: "running" | "done" | "failed" | "no access" | "app removed";
  /** Only a failed import has it. */
  reason?: ImportFailure;
  /** The age of the oldest change that Primrow must read now, in seconds. Null without a change. */
  oldestChange: number | null;
  /** The seconds since Shopify answered a comparison. Null before the end of the first import. */
  lastComparison: number | null;
  /** Only the first cause, because it also causes the others. */
  problem?: StoreProblem;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
/**
 * A change needs less than 10 seconds. The server reads up to 1,000 changes of a shop one by one, and
 * more of them start an import. With the limits of the smallest plan of Shopify, this needs some minutes.
 */
const PRODUCT_LIMIT = 10 * MINUTE;
/** A collection with 250,000 products has 1,000 pages, and `SECONDS_FOR_PAGE` gives them 23 minutes. */
const COLLECTION_LIMIT = HOUR;
/** There is a comparison every 5 minutes, so this is the sixth one without an answer. */
const COMPARISON_LIMIT = 30 * MINUTE;
/**
 * A server starts the import of each day in less than one second. Two imports run at the same time, and
 * a third one waits while they save their files. An active import changes its time with each batch.
 */
const IMPORT_LIMIT = HOUR;

const LOOK_AT_LOG = "Search the ID of the store in the log of the server.";
const ASK_MERCHANT = "Ask the merchant to open the app in the Shopify admin.";

/** A shop without the Online Store is the choice of its merchant, who sees the reason in the app. */
const FAILURES: Record<Exclude<ImportFailure, "no_online_store">, [text: string, step: string]> = {
  bulk_access_denied: [
    "Shopify does not let the app read the full catalog.",
    "Open the app in the Dev Dashboard of Shopify, and turn on bulk queries in its access requests.",
  ],
  access_denied: ["The app does not have all its permissions.", ASK_MERCHANT],
  no_access: ["Shopify stopped the access of the app.", ASK_MERCHANT],
  unusable_file: [
    "The file from Shopify is not complete, or has too many wrong items.",
    LOOK_AT_LOG,
  ],
  shopify_refused: [
    "Shopify refused a request. The shop can be closed, or Shopify does not accept the address of this server.",
    LOOK_AT_LOG,
  ],
  unexpected_error: ["Primrow has a fault, or cannot save the data.", LOOK_AT_LOG],
};

interface Row {
  storeId: StoreId;
  domain: string;
  hasAccess: boolean;
  isRemoved: boolean;
  step: string;
  reason: ImportFailure | null;
  attempts: number;
  importDelay: number | null;
  lastComparison: number | null;
  oldestProduct: number | null;
  oldestCollection: number | null;
}

/**
 * An uninstall removes the tokens and the time of the last opening. Without only the tokens, Shopify
 * refused them, and nobody told us about an uninstall.
 *
 * A large collection waits on purpose until its `due_at`, and only then is it late. A product never
 * waits on purpose, and its `due_at` moves after each refusal of Shopify, so its age starts at the
 * mark. A row without `due_at` counts when the server stopped to try, until the next import.
 */
const READ_STATES = `
  select store_id as "storeId", domain, "hasAccess", "isRemoved", state->>'step' as step,
    state->>'reason' as reason, attempts, "oldestProduct", "oldestCollection",
    extract(epoch from now() - least(next_attempt_at, next_import_at))::float as "importDelay",
    extract(epoch from now() - compared_at)::float as "lastComparison"
  from shopify_shop
  join shopify_import import on import.shop = domain
  cross join lateral (
    select coalesce(bool_or(tokens is not null), false) as "hasAccess",
      coalesce(bool_and(tokens is null and opened_at is null), true) as "isRemoved"
    from shopify_installation where shop = domain
  ) installation
  cross join lateral (
    select
      extract(epoch from now() - min(marked_at) filter (where is_product))::float as "oldestProduct",
      extract(epoch from now() - min(greatest(marked_at, due_at)) filter (where not is_product))::float
        as "oldestCollection"
    from (
      select marked_at, due_at, item_id like 'gid://shopify/Product/%' as is_product
      from shopify_change
      where shop = domain and (
        due_at <= now()
        or due_at is not null and item_id like 'gid://shopify/Product/%'
        or due_at is null and attempts >= ${MAX_ATTEMPTS} and marked_at > import.started_at
      )
    ) waiting
  ) change`;

const minutes = (seconds: number) => `${Math.floor(seconds / MINUTE)} minutes`;

function findProblem(row: Row): StoreProblem | undefined {
  const { step, reason, attempts, importDelay, lastComparison, oldestProduct } = row;
  if (row.isRemoved) return undefined;
  if (!row.hasAccess) {
    const [text, firstStep] = FAILURES.no_access;
    return { code: "no_access", text, firstStep };
  }
  if (importDelay !== null && importDelay > IMPORT_LIMIT) {
    return {
      code: "import_late",
      text: `The import does not continue or does not end. It is ${minutes(importDelay)} late.`,
      firstStep: LOOK_AT_LOG,
      isDelay: true,
    };
  }
  if (step === "failed") {
    if (!reason || reason === "no_online_store") return undefined;
    const [text, firstStep] = FAILURES[reason];
    return { code: "import_failed", text: `The import failed (${reason}). ${text}`, firstStep };
  }
  if (step !== "done") {
    if (attempts < MAX_ATTEMPTS_AFTER_UNKNOWN_ERROR) return undefined;
    return {
      code: "import_stopped",
      text: `The import makes no progress. It failed ${attempts} times.`,
      firstStep: LOOK_AT_LOG,
    };
  }
  const change = [
    { age: oldestProduct ?? 0, limit: PRODUCT_LIMIT },
    { age: row.oldestCollection ?? 0, limit: COLLECTION_LIMIT },
  ].find(({ age, limit }) => age > limit);
  if (change) {
    return {
      code: "changes_late",
      text: `Changes on Shopify do not arrive. The oldest one waits for ${minutes(change.age)}.`,
      firstStep: LOOK_AT_LOG,
      isDelay: true,
    };
  }
  if (lastComparison !== null && lastComparison > COMPARISON_LIMIT) {
    return {
      code: "comparison_late",
      text: `Primrow cannot compare the store with Shopify. The last comparison is ${minutes(lastComparison)} old.`,
      firstStep: LOOK_AT_LOG,
      isDelay: true,
    };
  }
  return undefined;
}

function toImport({ isRemoved, hasAccess, step }: Row): ShopState["import"] {
  if (isRemoved) return "app removed";
  if (!hasAccess) return "no access";
  return step === "done" || step === "failed" ? step : "running";
}

/** Asks only the database, so it also operates without the settings of an app. */
export async function readShopStates(pool: Pool): Promise<Map<StoreId, ShopState>> {
  const { rows } = await pool.query<Row>(READ_STATES);
  return new Map(
    rows.map((row) => {
      const problem = findProblem(row);
      const ages = [row.oldestProduct, row.oldestCollection].filter((age) => age !== null);
      const state: ShopState = {
        domain: row.domain,
        import: toImport(row),
        ...(row.reason && { reason: row.reason }),
        oldestChange: ages.length > 0 ? Math.max(...ages) : null,
        lastComparison: row.lastComparison,
        ...(problem && { problem }),
      };
      return [row.storeId, state];
    }),
  );
}
