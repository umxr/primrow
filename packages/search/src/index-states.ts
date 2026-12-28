import type { StoreId } from "@primrow/core";
import { DOCUMENT_VERSION } from "./document.ts";
import type { SearchEngine, StoreIndexes } from "./engine.ts";

/**
 * Only a "ready" index answers the searches of this version of Primrow. An "old" or a "newer" one
 * belongs to a different version.
 */
export type IndexState = "ready" | "absent" | "old" | "newer" | "damaged";

function stateOf(live: StoreIndexes["live"], damaged: Set<string>): IndexState {
  if (!live) return "absent";
  if (live.version !== DOCUMENT_VERSION) return live.version < DOCUMENT_VERSION ? "old" : "newer";
  return damaged.has(live.name) ? "damaged" : "ready";
}

/**
 * `isBuilding` tells that the servers make a new index for one of these stores. They make only some at
 * the same time, so the other stores wait. A different database can use the same engine, so this looks
 * only at the given stores.
 */
export async function readIndexStates(
  engine: Pick<SearchEngine, "readIndexes" | "listDamagedIndexes">,
  storeIds: readonly StoreId[],
): Promise<{ states: Map<StoreId, IndexState>; isBuilding: boolean }> {
  const [indexes, damaged] = await Promise.all([
    engine.readIndexes(),
    engine.listDamagedIndexes().then((names) => new Set(names)),
  ]);
  return {
    states: new Map(storeIds.map((id) => [id, stateOf(indexes.get(id)?.live, damaged)])),
    isBuilding: storeIds.some((id) => (indexes.get(id)?.others.length ?? 0) > 0),
  };
}
