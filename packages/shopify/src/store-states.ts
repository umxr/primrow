import type { StoreId, StoreProblem } from "@primrow/core";
import type { Pool } from "pg";
import { MAX_ATTEMPTS_AFTER_UNKNOWN_ERROR } from "./import.ts";
import type { ImportFailure } from "./plan.ts";
import { DELETION_AT, IS_REMOVED } from "./removal.ts";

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
  /** When the server deletes the store, if no merchant opens an app before that. */
  deletionAt?: Date;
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
/** The server tries it each hour. Shopify gives 30 days, so the operator then has 3 weeks. */
const DELETION_LIMIT = 24 * HOUR;

const LOOK_AT_LOG = "Search the ID of the store in the log of the server.";
const ASK_MERCHANT = "Ask the merchant to open the app in the Shopify admin.";

/** A shop without the Online Store is the choice of its merchant, who sees the reason in the app. */
const FAILURES: Record<Exclude<ImportFailure, "no_online_store">, [text: string, step: string]> = {
  bulk_access_denied: [
    "Shopify does not let the app read the full catalog.",
    "Open the app in the Dev Dashboard of Shopify, and turn on bulk queries in its access requests.",
  ],
  access_denied: ["The app does not have all its permissions.", ASK_MERCHANT],
  no_access: [
    "Shopify stopped the access of the app.",
    `${ASK_MERCHANT} If the merchant left, delete the store, as docs/self-hosting.md tells.`,
  ],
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
  deletionAt: Date | null;
  deletionDelay: number | null;
  step: string;
  reason: ImportFailure | null;
  attempts: number;
  importDelay: number | null;
  lastComparison: number | null;
  oldestProduct: number | null;
  oldestCollection: number | null;
}

/**
 * Reads the changes of all shops one time, because PostgreSQL can read the full table for each shop in a
 * lateral join.
 *
 * The server deletes a store some days after the uninstall of its last app. Without access and without a
 * known uninstall, it keeps the store, and the operator must decide.
 *
 * The age of a change starts at `unread_since`. It is in the future for a large collection that waits
 * on purpose. `due_at` cannot tell the age, because it moves after each refusal of Shopify. A change
 * that the server stopped to try counts until the next import.
 */
const READ_STATES = `
  select store_id as "storeId", domain, "hasAccess", "isRemoved", "deletionAt", state->>'step' as step,
    state->>'reason' as reason, attempts, "oldestProduct", "oldestCollection",
    extract(epoch from now() - least(next_attempt_at, next_import_at))::float as "importDelay",
    extract(epoch from now() - "deletionAt")::float as "deletionDelay",
    extract(epoch from now() - compared_at)::float as "lastComparison"
  from shopify_shop
  join shopify_import import on import.shop = domain
  cross join lateral (
    select coalesce(bool_or(tokens is not null), false) as "hasAccess",
      coalesce(bool_and(${IS_REMOVED}), false) as "isRemoved",
      ${DELETION_AT} as "deletionAt"
    from shopify_installation where shop = domain
  ) installation
  left join (
    select shop,
      extract(epoch from now() - min(unread_since) filter (where is_product))::float as "oldestProduct",
      extract(epoch from now() - min(unread_since) filter (where not is_product))::float
        as "oldestCollection"
    from (
      select shop, unread_since, item_id like 'gid://shopify/Product/%' as is_product
      from shopify_change
      where unread_since <= now()
    ) waiting
    group by shop
  ) change on change.shop = domain`;

const minutes = (seconds: number) => `${Math.floor(seconds / MINUTE)} minutes`;

function findProblem(row: Row): StoreProblem | undefined {
  const { step, reason, attempts, importDelay, lastComparison, oldestProduct } = row;
  if (row.isRemoved) {
    const delay = row.deletionDelay ?? 0;
    if (delay <= DELETION_LIMIT) return undefined;
    return {
      code: "deletion_late",
      text: `The data of the store is not deleted. The deletion is ${Math.floor(delay / HOUR)} hours late, and Shopify gives 30 days after the uninstall.`,
      firstStep: LOOK_AT_LOG,
      isDelay: true,
    };
  }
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
        ...(row.deletionAt && { deletionAt: row.deletionAt }),
        ...(problem && { problem }),
      };
      return [row.storeId, state];
    }),
  );
}
