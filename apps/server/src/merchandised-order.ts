import type { Catalog, RuleSets, StoreId } from "@primrow/core";
import type { ListRules, RuleMark, SearchEngine } from "@primrow/search";
import { type ActiveRules, activate } from "./rules.ts";
import type { Turns } from "./turns.ts";

/** The engine gives the marks of so many products in one search. */
const MAX_MARKED = 1000;
/** To prepare the rules again only costs time. */
const MAX_STORES = 1000;

interface Dependencies {
  catalog: Pick<Catalog, "forStore">;
  ruleSets: Pick<RuleSets, "readNewer">;
  engine: Pick<SearchEngine, "markRules">;
  turns: Turns;
}

/**
 * Gives a function for all products of a collection in the order that shoppers see now, without a
 * market, a language or a limit. A shop platform has one order for all of them, so a rule for only
 * some markets does not operate here. The platform cannot hide a product in only one collection, so
 * the hidden products are last.
 */
export function createMerchandisedOrder({ catalog, ruleSets, engine, turns }: Dependencies) {
  const known = new Map<StoreId, ActiveRules>();

  async function readRules(storeId: StoreId) {
    const old = known.get(storeId);
    const { version, content } = await ruleSets.readNewer(storeId, "published", old?.version);
    if (!content) return old;
    const rules = await activate(version, content);
    known.delete(storeId);
    known.set(storeId, rules);
    const [oldest] = known.keys();
    if (known.size > MAX_STORES && oldest) known.delete(oldest);
    return rules;
  }

  return async (storeId: StoreId, collectionId: string): Promise<string[] | undefined> => {
    const collection = await catalog.forStore(storeId).readCollectionForMerchant(collectionId);
    if (!collection) return undefined;
    const { productIds } = collection;
    const rules = (await readRules(storeId))?.forCollection(collectionId, { at: Date.now() });
    if (!rules) return productIds;

    async function mark(rules: ListRules) {
      const marks = new Map<string, RuleMark>();
      for (let start = 0; start < productIds.length; start += MAX_MARKED) {
        const ids = productIds.slice(start, start + MAX_MARKED);
        const found = await engine.markRules(storeId, { ids, rules }, (search) =>
          turns.take({ storeId }, search),
        );
        for (const [id, mark] of found) marks.set(id, mark);
      }
      return marks;
    }
    const marks = await mark(rules);
    // No list has a hidden product, so the engine has no mark for it.
    const { hide } = rules;
    const hidden = await mark({ hide: [], pin: [], boost: [], bury: hide });

    const members = new Set(productIds);
    const levels = {
      pin: rules.pin.filter((id) => members.has(id) && !hidden.has(id)),
      boost: [] as string[],
      normal: [] as string[],
      bury: [] as string[],
      hidden: [] as string[],
    };
    for (const id of productIds) {
      const mark = marks.get(id);
      if (hidden.has(id)) levels.hidden.push(id);
      else if (mark !== "pin") levels[mark ?? "normal"].push(id);
    }
    return Object.values(levels).flat();
  };
}
