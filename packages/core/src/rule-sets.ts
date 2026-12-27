import type { Pool, PoolClient } from "pg";
import { type StoreId, UnknownStoreError } from "./model.ts";
import { inTransaction } from "./transaction.ts";

/** The products of a rule: these IDs, or each product with one of the values. */
export type RuleProducts =
  | { products: string[] }
  /** The name of the filter in the API, such as "option.Color". */
  | { filter: string; values: string[] };

/** What the merchant changes in the lists for some texts and collections. */
export interface Rule {
  /** Only for the merchant. */
  name?: string | undefined;
  /** The texts that a shopper searches for. */
  queries?: string[] | undefined;
  /** The IDs of the collections. */
  collections?: string[] | undefined;
  /** The IDs of the products that are first, in this order. */
  pin?: string[] | undefined;
  hide?: RuleProducts[] | undefined;
  boost?: RuleProducts[] | undefined;
  bury?: RuleProducts[] | undefined;
}

/** Texts that mean the same, or texts that a search for `from` also finds. */
export type SynonymTexts = { words: string[] } | { from: string[]; to: string[] };

/** The page that a storefront shows for some search texts. */
export interface Redirect {
  queries: string[];
  url: string;
}

/** All that a merchant publishes together. */
export interface RuleSet {
  rules: Rule[];
  synonyms?: SynonymTexts[] | undefined;
  redirects?: Redirect[] | undefined;
}

/** The last version that the merchant saved. It is 0 when the merchant saved nothing. */
export interface Draft extends RuleSet {
  version: number;
  /** True when the shoppers have this version. */
  published: boolean;
}

export interface PublishedVersion {
  version: number;
  publishedAt: Date;
}

/** A store keeps so many published versions. */
export const MAX_VERSIONS = 100;

/** The draft now has a different version. */
export class StaleVersionError extends Error {
  override name = "StaleVersionError";
}

export interface RuleSets {
  readDraft(storeId: StoreId): Promise<Draft>;
  /**
   * Replaces the draft, and the published version stays. `basedOn` is the version that the merchant
   * changed. Throws a StaleVersionError when it is not the last one, and an UnknownStoreError
   * without a store.
   */
  saveDraft(storeId: StoreId, content: RuleSet, basedOn?: number): Promise<Draft>;
  /**
   * Gives the draft to the shoppers. The same request again changes nothing. Throws a
   * StaleVersionError when the version is not the last one.
   */
  publish(storeId: StoreId, version: number): Promise<PublishedVersion>;
  /** The last published version is first. */
  listVersions(storeId: StoreId): Promise<PublishedVersion[]>;
  /** Gives undefined for a version that the merchant did not publish. */
  readVersion(storeId: StoreId, version: number): Promise<(PublishedVersion & RuleSet) | undefined>;
  /**
   * For the searches. The content is absent when the version is the known one. The version is 0 when
   * the merchant saved or published nothing.
   */
  readNewer(
    storeId: StoreId,
    state: "draft" | "published",
    known?: number,
  ): Promise<{ version: number; content?: RuleSet | undefined }>;
}

const PUBLISHED = `version, published_at as "publishedAt"`;

/**
 * Two changes of the settings of one store wait for each other. A save of products does not wait.
 * Throws an UnknownStoreError without a store.
 */
export async function lockStore(client: PoolClient, storeId: StoreId) {
  const store = "select from store where id = $1 for no key update";
  const { rowCount } = await client.query(store, [storeId]);
  if (rowCount === 0) throw new UnknownStoreError(`Store ${storeId} does not exist`);
}

export function createRuleSets(pool: Pool): RuleSets {
  const change = <T>(storeId: StoreId, work: (client: PoolClient, last: number) => Promise<T>) =>
    inTransaction(pool, async (client) => {
      await lockStore(client, storeId);
      const { rows } = await client.query<{ last: number }>(
        "select coalesce(max(version), 0) as last from rule_version where store_id = $1",
        [storeId],
      );
      return work(client, rows[0]?.last ?? 0);
    });

  return {
    async readDraft(storeId) {
      const { rows } = await pool.query<Omit<Draft, "rules"> & { content: RuleSet }>(
        `select version, published_at is not null as published, content from rule_version
         where store_id = $1 order by version desc limit 1`,
        [storeId],
      );
      const { version = 0, published = false, content = { rules: [] } } = rows[0] ?? {};
      return { version, published, ...content };
    },

    saveDraft: (storeId, content, basedOn) =>
      change(storeId, async (client, last) => {
        if (basedOn !== undefined && basedOn !== last) {
          throw new StaleVersionError(`The draft has version ${last}`);
        }
        await client.query(
          "delete from rule_version where store_id = $1 and published_at is null",
          [storeId],
        );
        await client.query(
          "insert into rule_version (store_id, version, content) values ($1, $2, $3)",
          [storeId, last + 1, JSON.stringify(content)],
        );
        return { version: last + 1, published: false, ...content };
      }),

    publish: (storeId, version) =>
      change(storeId, async (client, last) => {
        const { rows } = await client.query<PublishedVersion>(
          `update rule_version set published_at = coalesce(published_at, clock_timestamp())
           where store_id = $1 and version = $2 and version = $3 returning ${PUBLISHED}`,
          [storeId, version, last],
        );
        if (!rows[0]) throw new StaleVersionError(`The draft has version ${last}`);
        await client.query(
          `delete from rule_version where store_id = $1 and version in (
             select version from rule_version where store_id = $1 order by version desc
             offset ${MAX_VERSIONS}
           )`,
          [storeId],
        );
        return rows[0];
      }),

    async listVersions(storeId) {
      const { rows } = await pool.query<PublishedVersion>(
        `select ${PUBLISHED} from rule_version
         where store_id = $1 and published_at is not null order by version desc`,
        [storeId],
      );
      return rows;
    },

    async readVersion(storeId, version) {
      const { rows } = await pool.query<PublishedVersion & { content: RuleSet }>(
        `select ${PUBLISHED}, content from rule_version
         where store_id = $1 and version = $2 and published_at is not null`,
        [storeId, version],
      );
      if (!rows[0]) return undefined;
      const { content, ...published } = rows[0];
      return { ...published, ...content };
    },

    async readNewer(storeId, state, known) {
      const { rows } = await pool.query<{ version: number; content: RuleSet | null }>(
        `select version, case when version is distinct from $2 then content end as content
         from rule_version where store_id = $1 and (published_at is not null or $3)
         order by version desc limit 1`,
        [storeId, known, state === "draft"],
      );
      if (!rows[0]) return { version: 0, ...(known !== 0 && { content: { rules: [] } }) };
      const { version, content } = rows[0];
      return { version, ...(content && { content }) };
    },
  };
}
