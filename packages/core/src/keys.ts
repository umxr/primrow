import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { NOBODY_LEFT, type StoreCondition, type StoreId, UnknownStoreError } from "./model.ts";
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
  /**
   * The person at the start: this person made the key, or made the key that made it, and so on.
   * Absent when the server does not know the person, who can be gone now.
   */
  personId?: string;
  /** The people who led to the invitation of this person, as for the person. */
  invitedBy?: string[];
}

export interface KeyOwner {
  /** The ID of the key. */
  id: string;
  type: KeyType;
  storeId: StoreId;
  /** True after the key gave products to a page that the shoppers see. */
  isLive: boolean;
  /** Refuse the key, because its merchant left the platform. Only a secret key can have it. */
  hasLeft?: true;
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

interface KeyRow extends Pick<ApiKey, "id" | "type" | "name" | "createdAt"> {
  key: string | null;
  personId: string | null;
  invitedBy: string[] | null;
  madeByKey: string | null;
}
const COLUMNS = `id, type, name, public_key as key, created_at as "createdAt",
  person_id as "personId", invited_by as "invitedBy", made_by_key as "madeByKey"`;
function toKey({ key, personId, invitedBy, madeByKey, ...rest }: KeyRow): ApiKey {
  const madeBy: Author | undefined = madeByKey
    ? { type: "key", id: madeByKey }
    : personId
      ? { type: "person", id: personId }
      : undefined;
  return {
    ...rest,
    ...(key !== null && { key }),
    ...(madeBy && { madeBy }),
    ...(personId !== null && { personId }),
    ...(invitedBy && { invitedBy }),
  };
}

/** `hasLeft` tells which stores have no merchant now. */
export function createKeys(pool: Pool, hasLeft: StoreCondition = NOBODY_LEFT): Keys {
  return {
    create: (storeId, { type, name, madeBy }) =>
      inTransaction(pool, async (client) => {
        // Two new keys at the same time cannot pass the limit. This lock does not wait for a save of
        // products, which can need seconds.
        const store = await client.query("select from store where id = $1 for no key update", [
          storeId,
        ]);
        if (store.rowCount === 0) throw new UnknownStoreError(`Store ${storeId} does not exist`);
        let personId: string | null = null;
        let invitedBy: string[] | null = null;
        let madeByKey: string | null = null;
        if (madeBy && "person" in madeBy) {
          ({ invitedBy } = await requireOwner(client, storeId, madeBy.person));
          personId = madeBy.person.id;
        }
        if (madeBy && "key" in madeBy) {
          // A person can hold a request until the merchant deletes the key. The lock makes such a
          // deletion wait for this key.
          const maker = await client.query<Pick<KeyRow, "personId" | "invitedBy">>(
            `select person_id as "personId", invited_by as "invitedBy" from api_key
             where store_id = $1 and id = $2 for key share`,
            [storeId, madeBy.key],
          );
          if (!maker.rows[0]) throw new UnknownKeyError(`Key ${madeBy.key} does not exist`);
          // The merchant can delete the maker later, so the new key has its own copy.
          ({ personId, invitedBy } = maker.rows[0]);
          madeByKey = madeBy.key;
        }
        const key = PREFIXES[type] + randomBytes(24).toString("base64url");
        const { rows } = await client.query<KeyRow>(
          `insert into api_key
             (id, store_id, type, name, hash, public_key, person_id, invited_by, made_by_key)
           select $1, $2, $3, $4, $5, $6, $7, $8, $9
           where (select count(*) from api_key where store_id = $2) < ${MAX_KEYS}
           returning ${COLUMNS}`,
          [
            ...[randomUUID(), storeId, type, name, hashOf(key), type === "public" ? key : null],
            ...[personId, invitedBy, madeByKey],
          ],
        );
        if (!rows[0]) throw new KeyLimitError(`A store can have ${MAX_KEYS} keys at most`);
        return { ...toKey(rows[0]), key };
      }),

    async list(storeId) {
      const { rows } = await pool.query<KeyRow>(
        `select ${COLUMNS} from api_key where store_id = $1 order by created_at, id`,
        [storeId],
      );
      return rows.map(toKey);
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
      const { rows } = await pool.query<Omit<KeyOwner, "hasLeft"> & { hasLeft: boolean }>(
        `select id, type, store_id as "storeId", live_at is not null as "isLive",
           case type when 'secret' then ${hasLeft("api_key.store_id")} else false end as "hasLeft"
         from api_key where hash = $1`,
        [hashOf(key)],
      );
      if (!rows[0]) return undefined;
      const { hasLeft: isLeft, ...owner } = rows[0];
      return { ...owner, ...(isLeft && { hasLeft: true }) };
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
