import type { Pool, PoolClient } from "pg";
import { type Locale, type StoreId, UnknownStoreError } from "./model.ts";
import { inTransaction } from "./transaction.ts";
import { queueMessages } from "./webhooks.ts";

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
  /** The IDs of the markets whose shoppers get the rule. Absent for all markets. */
  markets?: string[] | undefined;
  /** The rule operates from this time, in the form of ISO 8601. Absent for "always". */
  startsAt?: string | undefined;
  /** The rule does not operate at this time and later. */
  endsAt?: string | undefined;
}

/** Texts that mean the same, or texts that a search for `from` also finds. */
export type SynonymTexts = { words: string[] } | { from: string[]; to: string[] };

/** The page that a storefront shows for some search texts. */
export interface Redirect {
  queries: string[];
  url: string;
}

/** Values that a shopper sees as one value, for example "navy" and "sky" as "blue". */
export interface ValueGroup {
  /** The name of the group. A product with this value is also in the group. */
  value: string;
  /** The names in other languages. */
  labels?: Record<Locale, string> | undefined;
  values: string[];
}

/** One filter that the merchant selected for the storefront. */
export interface StoreFilter {
  /** The name in the API, such as "option.Color". */
  name: string;
  groups?: ValueGroup[] | undefined;
}

/** All that a merchant publishes together. */
export interface RuleSet {
  rules: Rule[];
  synonyms?: SynonymTexts[] | undefined;
  redirects?: Redirect[] | undefined;
  /** In the order of the merchant. Absent when the merchant selected none. */
  filters?: StoreFilter[] | undefined;
}

/** The last version that the merchant saved. It is 0 when the merchant saved nothing. */
export interface Draft extends RuleSet {
  version: number;
  /** True when the shoppers have this version. */
  published: boolean;
}

/** A person, or a server of the merchant with a key. */
export interface Author {
  type: "person" | "key";
  id: string;
}

export interface PublishedVersion {
  version: number;
  publishedAt: Date;
  /** Absent for a version from before the history had it. */
  publishedBy?: Author;
  /** All who changed the draft after the version before this one. */
  changedBy: Author[];
  /** This version has the content of an older version. */
  restoredFrom?: number;
}

/** A store keeps so many published versions. */
export const MAX_VERSIONS = 100;

export interface ChangeOptions {
  by?: Author | undefined;
  /** The version that the merchant saw. */
  basedOn?: number | undefined;
}

/** The draft now has a different version. */
export class StaleVersionError extends Error {
  override name = "StaleVersionError";
}

export interface RuleSets {
  readDraft(storeId: StoreId): Promise<Draft>;
  /**
   * Replaces the draft, and the published version stays. Without `filters`, the draft keeps those of
   * the last version, because a program that knows only rules must not remove the filters of a
   * storefront. Throws a StaleVersionError when `basedOn` is not the last version, and an
   * UnknownStoreError without a store.
   */
  saveDraft(storeId: StoreId, content: RuleSet, options?: ChangeOptions): Promise<Draft>;
  /**
   * Gives the draft to the shoppers. The same request again changes nothing. Throws a
   * StaleVersionError when the version is not the last one.
   */
  publish(storeId: StoreId, version: number, by?: Author): Promise<PublishedVersion>;
  /**
   * Publishes the content of an old version again, as a new version. Gives undefined for a version
   * that the merchant did not publish. Throws a StaleVersionError when `basedOn` is not the last
   * version, or when it is absent and the draft has changes that nobody published. Also throws it when
   * `replaces` is not the last published version, because a publication keeps the number of the draft.
   */
  restore(
    storeId: StoreId,
    version: number,
    options?: ChangeOptions & { replaces?: number | undefined },
  ): Promise<PublishedVersion | undefined>;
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

const PUBLISHED = `version, published_at as "publishedAt", published_by as "publishedBy",
  changed_by as "changedBy", restored_from as "restoredFrom"`;
type PublishedRow = Pick<PublishedVersion, "version" | "publishedAt" | "changedBy"> & {
  publishedBy: Author | null;
  restoredFrom: number | null;
};
const toPublished = ({ publishedBy, restoredFrom, ...rest }: PublishedRow): PublishedVersion => ({
  ...rest,
  ...(publishedBy && { publishedBy }),
  ...(restoredFrom !== null && { restoredFrom }),
});
const isSame = (one: Author, other: Author) => one.type === other.type && one.id === other.id;

/**
 * Two changes of the settings of one store wait for each other. A save of products does not wait.
 * Throws an UnknownStoreError without a store.
 */
export async function lockStore(client: PoolClient, storeId: StoreId) {
  const store = "select from store where id = $1 for no key update";
  const { rowCount } = await client.query(store, [storeId]);
  if (rowCount === 0) throw new UnknownStoreError(`Store ${storeId} does not exist`);
}

/** The last version of a store, which is the draft or the published version. */
interface Last {
  version: number;
  isDraft: boolean;
  changedBy: Author[];
}

/** The store keeps only the last versions. */
const removeOldVersions = (client: PoolClient, storeId: StoreId) =>
  client.query(
    `delete from rule_version where store_id = $1 and version in (
       select version from rule_version where store_id = $1 order by version desc
       offset ${MAX_VERSIONS}
     )`,
    [storeId],
  );
const removeDraft = (client: PoolClient, storeId: StoreId) =>
  client.query("delete from rule_version where store_id = $1 and published_at is null", [storeId]);

/** The message has no person, because it goes to a different server. */
const tellPublication = (
  client: PoolClient,
  storeId: StoreId,
  { version, publishedAt, restoredFrom }: PublishedVersion,
) =>
  queueMessages(client, storeId, {
    type: "rules.published",
    timestamp: publishedAt,
    data: { version, restoredFrom },
  });

/** Reads them here and not in PostgreSQL, whose functions for JSON refuse the character 0. */
async function readFilters(client: PoolClient, storeId: StoreId, version: number) {
  const { rows } = await client.query<{ content: RuleSet }>(
    "select content from rule_version where store_id = $1 and version = $2",
    [storeId, version],
  );
  return rows[0]?.content.filters;
}

export function createRuleSets(pool: Pool): RuleSets {
  const change = <T>(storeId: StoreId, work: (client: PoolClient, last: Last) => Promise<T>) =>
    inTransaction(pool, async (client) => {
      await lockStore(client, storeId);
      const { rows } = await client.query<Last>(
        `select version, published_at is null as "isDraft", changed_by as "changedBy"
         from rule_version where store_id = $1 order by version desc limit 1`,
        [storeId],
      );
      return work(client, rows[0] ?? { version: 0, isDraft: false, changedBy: [] });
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

    saveDraft: (storeId, content, { by, basedOn } = {}) =>
      change(storeId, async (client, last) => {
        if (basedOn !== undefined && basedOn !== last.version) {
          throw new StaleVersionError(`The draft has version ${last.version}`);
        }
        // The changes of the old draft are a part of the new one.
        const before = last.isDraft ? last.changedBy : [];
        const isKnown = !by || before.some((one) => isSame(one, by));
        const changedBy = isKnown ? before : [...before, by];
        const { filters = await readFilters(client, storeId, last.version), ...others } = content;
        const next: RuleSet = { ...others, ...(filters && { filters }) };
        await removeDraft(client, storeId);
        const version = last.version + 1;
        await client.query(
          `insert into rule_version (store_id, version, content, changed_by)
           values ($1, $2, $3, $4)`,
          [storeId, version, JSON.stringify(next), JSON.stringify(changedBy)],
        );
        return { version, published: false, ...next };
      }),

    publish: (storeId, version, by) =>
      change(storeId, async (client, last) => {
        const { rows } = await client.query<PublishedRow>(
          `update rule_version set
             published_at = coalesce(published_at, clock_timestamp()),
             published_by = case when published_at is null then $4 else published_by end
           where store_id = $1 and version = $2 and version = $3 returning ${PUBLISHED}`,
          [storeId, version, last.version, by && JSON.stringify(by)],
        );
        if (!rows[0]) throw new StaleVersionError(`The draft has version ${last.version}`);
        await removeOldVersions(client, storeId);
        const published = toPublished(rows[0]);
        if (last.isDraft) await tellPublication(client, storeId, published);
        return published;
      }),

    restore: (storeId, version, { by, basedOn, replaces } = {}) =>
      change(storeId, async (client, last) => {
        if (basedOn !== undefined ? basedOn !== last.version : last.isDraft) {
          throw new StaleVersionError(
            `The draft has version ${last.version}. To remove its changes, send this number as basedOn`,
          );
        }
        if (replaces !== undefined) {
          const { rows } = await client.query<{ version: number }>(
            `select coalesce(max(version), 0) as version from rule_version
             where store_id = $1 and published_at is not null`,
            [storeId],
          );
          const live = rows[0]?.version;
          if (live !== replaces) {
            throw new StaleVersionError(`Shoppers now have version ${live}, not ${replaces}`);
          }
        }
        const { rows } = await client.query<PublishedRow>(
          `insert into rule_version
             (store_id, version, content, published_at, published_by, restored_from)
           select store_id, $3, content, clock_timestamp(), $4, version from rule_version
           where store_id = $1 and version = $2 and published_at is not null
           returning ${PUBLISHED}`,
          [storeId, version, last.version + 1, by && JSON.stringify(by)],
        );
        if (!rows[0]) return undefined;
        await removeDraft(client, storeId);
        await removeOldVersions(client, storeId);
        const published = toPublished(rows[0]);
        await tellPublication(client, storeId, published);
        return published;
      }),

    async listVersions(storeId) {
      const { rows } = await pool.query<PublishedRow>(
        `select ${PUBLISHED} from rule_version
         where store_id = $1 and published_at is not null order by version desc`,
        [storeId],
      );
      return rows.map(toPublished);
    },

    async readVersion(storeId, version) {
      const { rows } = await pool.query<PublishedRow & { content: RuleSet }>(
        `select ${PUBLISHED}, content from rule_version
         where store_id = $1 and version = $2 and published_at is not null`,
        [storeId, version],
      );
      if (!rows[0]) return undefined;
      const { content, ...published } = rows[0];
      return { ...toPublished(published), ...content };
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
