import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { type StoreId, UnknownStoreError } from "./model.ts";
import { type Login, requireOwner } from "./people.ts";
import type { Author } from "./rule-sets.ts";
import { inTransaction } from "./transaction.ts";

/** The pages of a storefront show a public key to all people. A secret key can change the store. */
export type KeyType = "public" | "secret";

/** What the merchant sees. */
export interface ApiKey {
  id: string;
  type: KeyType;
  name: string;
  /** Absent for a secret key, because we store only its hash. */
  key?: string;
  createdAt: Date;
  /** Absent when the server does not know it. The person or the key can be gone now. */
  madeBy?: Author;
}

export interface KeyOwner {
  /** The ID of the key. */
  id: string;
  type: KeyType;
  storeId: StoreId;
  /** True after the key gave products to a page that the shoppers see. */
  isLive: boolean;
}

export interface Keys {
  /**
   * Only this answer contains a secret key. `madeBy` is the ID of the key or the person that asks for
   * the new one. Throws a KeyLimitError when the store has too many keys, an UnknownKeyError when
   * the key does not exist now, a NotOwnerError when the person is not an owner now, and an
   * UnknownStoreError without a store.
   */
  create(
    storeId: StoreId,
    key: Pick<ApiKey, "type" | "name"> & { madeBy?: { key: string } | { person: Login } },
  ): Promise<ApiKey & { key: string }>;
  /** The oldest key is first. */
  list(storeId: StoreId): Promise<ApiKey[]>;
  /** Gives false when the store has no key with this ID. */
  remove(storeId: StoreId, id: string): Promise<boolean>;
  /** Gives undefined when the key does not exist. */
  findOwner(key: string): Promise<KeyOwner | undefined>;
  /** Remembers the first time only. Changes nothing for a key that does not exist. */
  markLive(id: string): Promise<void>;
  /** Tells if a key of the store has the mark. */
  hasLive(storeId: StoreId): Promise<boolean>;
}

export const MAX_KEYS = 50;

export class KeyLimitError extends Error {
  override name = "KeyLimitError";
}
export class UnknownKeyError extends Error {
  override name = "UnknownKeyError";
}

const PREFIXES = { public: "pk_", secret: "sk_" };
const KEY = /^(pk|sk)_[\w-]{32}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** False for a text that cannot be a key. Only the database knows if the key exists. */
export const hasKeyFormat = (text: string) => KEY.test(text);

const hashOf = (key: string) => createHash("sha256").update(key).digest();

export function createKeys(pool: Pool): Keys {
  return {
    create: (storeId, { type, name, madeBy }) =>
      inTransaction(pool, async (client) => {
        // Two new keys at the same time cannot pass the limit. This lock does not wait for a save of
        // products, which can need seconds.
        const store = await client.query("select from store where id = $1 for no key update", [
          storeId,
        ]);
        if (store.rowCount === 0) throw new UnknownStoreError(`Store ${storeId} does not exist`);
        if (madeBy && "person" in madeBy) await requireOwner(client, storeId, madeBy.person);
        if (madeBy && "key" in madeBy) {
          // A person can hold a request until the merchant deletes the key. The lock makes such a
          // deletion wait for this key.
          const maker = await client.query(
            "select from api_key where store_id = $1 and id = $2 for key share",
            [storeId, madeBy.key],
          );
          if (maker.rowCount === 0) throw new UnknownKeyError(`Key ${madeBy.key} does not exist`);
        }
        const author: Author | undefined =
          madeBy &&
          ("person" in madeBy
            ? { type: "person", id: madeBy.person.id }
            : { type: "key", id: madeBy.key });
        const key = PREFIXES[type] + randomBytes(24).toString("base64url");
        const { rows } = await client.query<{ id: string; createdAt: Date }>(
          `insert into api_key (id, store_id, type, name, hash, public_key, made_by)
           select $1, $2, $3, $4, $5, $6, $7
           where (select count(*) from api_key where store_id = $2) < ${MAX_KEYS}
           returning id, created_at as "createdAt"`,
          [
            ...[randomUUID(), storeId, type, name, hashOf(key), type === "public" ? key : null],
            author ?? null,
          ],
        );
        if (!rows[0]) throw new KeyLimitError(`A store can have ${MAX_KEYS} keys at most`);
        return { ...rows[0], type, name, key, ...(author && { madeBy: author }) };
      }),

    async list(storeId) {
      const { rows } = await pool.query<
        Omit<ApiKey, "key" | "madeBy"> & { key: string | null; madeBy: Author | null }
      >(
        `select id, type, name, public_key as key, created_at as "createdAt", made_by as "madeBy"
         from api_key
         where store_id = $1 order by created_at, id`,
        [storeId],
      );
      return rows.map(({ key, madeBy, ...rest }) => ({
        ...rest,
        ...(key !== null && { key }),
        ...(madeBy && { madeBy }),
      }));
    },

    async remove(storeId, id) {
      if (!UUID.test(id)) return false;
      const { rowCount } = await pool.query("delete from api_key where store_id = $1 and id = $2", [
        storeId,
        id,
      ]);
      return rowCount === 1;
    },

    async findOwner(key) {
      const { rows } = await pool.query<KeyOwner>(
        `select id, type, store_id as "storeId", live_at is not null as "isLive"
         from api_key where hash = $1`,
        [hashOf(key)],
      );
      return rows[0];
    },

    async markLive(id) {
      await pool.query(
        // Another change of the key can keep the row for a long time. The next search then tries again.
        `update api_key set live_at = clock_timestamp()
         where id = (select id from api_key where id = $1 and live_at is null for update skip locked)`,
        [id],
      );
    },

    async hasLive(storeId) {
      const { rowCount } = await pool.query(
        "select from api_key where store_id = $1 and live_at is not null limit 1",
        [storeId],
      );
      return rowCount === 1;
    },
  };
}
