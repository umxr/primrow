import {
  type Catalog,
  createCatalog,
  findFullStores,
  findLateReports,
  findStoppedStores,
  type PlanUse,
  readPlanUses,
  type StoreId,
  type StoreProblem,
} from "@primrow/core";
import { type IndexState, readIndexStates } from "@primrow/search";
import { readShopStates, type ShopState } from "@primrow/shopify";
import type { Pool } from "pg";

/** The facts about one store, for the operator of the server. */
export interface StoreState {
  id: StoreId;
  /** Absent for a store without a platform. */
  shop?: ShopState;
  /** The age in seconds of the oldest change that the shoppers do not see. Null without a change. */
  oldestChange: number | null;
  /** Absent when the search engine does not answer. */
  index?: IndexState;
  /** Absent for a store without a maximum. A store above its plan has no problem, because it operates. */
  plan?: PlanUse;
  problems: StoreProblem[];
}

type IndexReader = Parameters<typeof readIndexStates>[0];

const MINUTE = 60;
/**
 * A change needs less than 10 seconds. After the import of a large store, the engine needs some minutes
 * for the last products.
 */
const INDEX_LIMIT = 10 * MINUTE;
/** The import of a large store can save its products faster than the engine accepts them. */
const INDEX_LIMIT_OF_IMPORT = 60 * MINUTE;
/**
 * A new version of Primrow can need new indexes for all stores. The servers make two at the same time,
 * and the other stores wait.
 */
const BUILD_MINUTES = 60;

const NO_SEARCH = "The search of the store does not operate.";
const INDEX_PROBLEMS: Record<Exclude<IndexState, "ready">, [text: string, step: string]> = {
  absent: [
    `The search index is absent. ${NO_SEARCH}`,
    "Examine the free space of the disk, and search the ID of the store in the log of the server.",
  ],
  old: [
    `The search index is from an older version of Primrow. ${NO_SEARCH}`,
    "Examine the free space of the disk, and search the ID of the store in the log of the server.",
  ],
  newer: [
    `The search index is from a newer version of Primrow. ${NO_SEARCH}`,
    "Start the newest version of Primrow.",
  ],
  damaged: [
    `The search index is damaged. ${NO_SEARCH}`,
    "Start the search engine again. If this does not help, delete the index of this store, as docs/self-hosting.md tells.",
  ],
};

/** It stays until the end of the next day. A store that is full on each day thus gives one alert. */
const EVENTS_PROBLEM: StoreProblem = {
  code: "events_full",
  text: "The store had its maximum number of events today or yesterday, so its reports are not complete.",
  firstStep:
    "Compare the number of events with the visits of the shop. If the events are real, increase MAX_EVENTS_PER_DAY, as docs/self-hosting.md tells.",
};

/** It stays until the start, so that nobody forgets the store. */
const stoppedProblem = (id: StoreId): StoreProblem => ({
  code: "stopped",
  text: "You stopped Primrow for this store, so its shoppers do not see the products of Primrow.",
  firstStep: `Correct the fault, then use scripts/server.sh start-store ${id}`,
});

const REPORTS_PROBLEM: StoreProblem = {
  code: "reports_late",
  text: "The reports do not get the new searches. The last count was more than 1 hour ago.",
  firstStep: "Search the ID of the store in the log of the server.",
  isDelay: true,
};

function findIndexProblem(
  index: IndexState | undefined,
  { delay, isBuilding, isImporting }: { delay: number; isBuilding: boolean; isImporting: boolean },
): StoreProblem | undefined {
  // Without an answer of the engine, all changes wait, and this is not a problem of one store.
  if (!index) return undefined;
  if (index !== "ready") {
    const [text, firstStep] = INDEX_PROBLEMS[index];
    const isNext = isBuilding && (index === "absent" || index === "old");
    return {
      code: `index_${index}`,
      text,
      firstStep,
      isDelay: true,
      ...(isNext && { patienceMinutes: BUILD_MINUTES }),
    };
  }
  if (delay <= (isImporting ? INDEX_LIMIT_OF_IMPORT : INDEX_LIMIT)) return undefined;
  return {
    code: "index_late",
    text: `The search index does not get the changes. The oldest one waits for ${Math.floor(delay / MINUTE)} minutes.`,
    firstStep: "Search the ID of the store in the log of the server.",
    isDelay: true,
  };
}

/** True while an import runs, because only its end tells if the store is correct. */
export const isImporting = ({ shop }: StoreState) => shop?.import === "running";

/** Tells if the problem is a fact now. The others are normal work that must end in some time. */
export const isPresent = ({ patienceMinutes }: StoreProblem) => patienceMinutes === undefined;

/**
 * Rejects when the database does not answer. Without the engine, it gives the facts of the database
 * and the error of the engine.
 */
export async function readStoreStates(
  database: Pool,
  engine: IndexReader,
): Promise<{ stores: StoreState[]; engineError?: Error }> {
  const catalog: Pick<Catalog, "readIndexDelays"> = createCatalog(database);
  // The indexes come last, because the server can make a store and its index after the first read.
  const [delays, shops, fullStores, lateReports, stoppedStores, plans] = await Promise.all([
    catalog.readIndexDelays(),
    readShopStates(database),
    findFullStores(database),
    findLateReports(database),
    findStoppedStores(database),
    readPlanUses(database),
  ]);
  const ids = [...delays.keys()];
  let engineError: Error | undefined;
  const indexes = await readIndexStates(engine, ids).catch((error: Error) => {
    engineError = error;
    return undefined;
  });

  const stores = ids.map((id): StoreState => {
    const shop = shops.get(id);
    const index = indexes?.states.get(id);
    const plan = plans.get(id);
    const delay = delays.get(id) ?? null;
    const isImporting = shop?.import === "running";
    const isBuilding = indexes?.isBuilding ?? false;
    // Nobody searches in a store that waits for its deletion, or reads its reports.
    const ownProblems =
      shop?.import === "app removed"
        ? []
        : [
            stoppedStores.has(id) ? stoppedProblem(id) : undefined,
            findIndexProblem(index, { delay: delay ?? 0, isBuilding, isImporting }),
            fullStores.has(id) ? EVENTS_PROBLEM : undefined,
            lateReports.has(id) ? REPORTS_PROBLEM : undefined,
          ];
    const problems = [shop?.problem, ...ownProblems].filter((problem) => problem !== undefined);
    const ages = [delay, shop?.oldestChange ?? null].filter((age) => age !== null);
    return {
      id,
      ...(shop && { shop }),
      oldestChange: ages.length > 0 ? Math.max(...ages) : null,
      ...(index && { index }),
      ...(plan && { plan }),
      problems,
    };
  });
  return { stores, ...(engineError && { engineError }) };
}
