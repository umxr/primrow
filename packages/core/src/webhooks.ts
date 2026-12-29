import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { NOBODY_LEFT, type StoreId, UnknownStoreError } from "./model.ts";
import { type Login, requireOwner } from "./people.ts";
import type { Author } from "./rule-sets.ts";
import { inTransaction } from "./transaction.ts";
import type { Vault } from "./vault.ts";

/** The status of the answer, or the reason why there is no answer. */
export type Outcome = { status: number } | { error: string };

export interface Webhook {
  id: string;
  url: string;
  createdAt: Date;
  /** The number of messages that the server of the merchant did not accept until now. */
  waiting: number;
  lastAttempt?: { at: Date } & Outcome;
  /** Absent when the server does not know it. The person or the key can be gone now. */
  madeBy?: Author;
  /** The person who made this webhook or its key is last. The one before invited this person, and so on. */
  ledBy?: string[];
}

/** A person, or a server of the merchant with a secret key. */
export type WebhookMaker = { person: Login } | { keyId: string };

/** A message for one server of a merchant. */
export interface WebhookMessage {
  webhookId: string;
  id: string;
  url: string;
  body: string;
  /** Gives the headers for an attempt at this time. Throws when the encryption key is a new one. */
  sign(time: Date): Record<string, string>;
}

export interface Webhooks {
  /**
   * Only this answer contains the secret. Throws a WebhookLimitError when the store has too many
   * webhooks, a NotOwnerError when the person is not an owner now, and an UnknownStoreError without
   * the store or the key.
   */
  create(
    storeId: StoreId,
    url: string,
    madeBy?: WebhookMaker,
  ): Promise<Webhook & { secret: string }>;
  /** The oldest webhook is first. */
  list(storeId: StoreId): Promise<Webhook[]>;
  /** Gives false when the store has no webhook with this ID. */
  remove(storeId: StoreId, id: string): Promise<boolean>;
  /**
   * Gives the first message of each webhook that can get one now, with a limit. No other server gets
   * the same webhook for LEASE_S seconds.
   */
  take(limit: number): Promise<WebhookMessage[]>;
  /** Removes the message after a success. After a failure, it comes again later. */
  finish(message: WebhookMessage, outcome: Outcome): Promise<void>;
}

export const MAX_WEBHOOKS = 10;
const LEASE_S = 20;
/** The last one repeats. A server that is off gets few requests, also when many messages wait. */
const RETRY_AFTER_S = [2, 10, 60, 300, 900, 3600];
const KEEP_DAYS = 3;

export class WebhookLimitError extends Error {
  override name = "WebhookLimitError";
}

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
/** The format of standardwebhooks.com, which has libraries for many languages. */
const SECRET_PREFIX = "whsec_";

export const isAccepted = (outcome: Outcome) =>
  "status" in outcome && outcome.status >= 200 && outcome.status < 300;

/**
 * Writes a message for each webhook of the store. It is a part of the transaction that makes the
 * change, so there is no change without its message.
 */
export const queueMessages = (
  client: PoolClient,
  storeId: StoreId,
  event: { type: string; timestamp: Date; data: object },
) =>
  client.query(
    `insert into webhook_message (id, webhook_id, body)
     select gen_random_uuid(), id, $2 from webhook where store_id = $1
     -- Without this lock, a webhook that goes away at the same time makes the publication fail.
     for key share`,
    [storeId, JSON.stringify(event)],
  );

/**
 * A webhook continues after its maker lost the access, so it keeps the people behind it. The lock
 * makes the deletion of the key wait for the end of this transaction.
 */
async function peopleBehind(client: PoolClient, storeId: StoreId, maker: WebhookMaker) {
  if ("person" in maker) {
    const { invitedBy } = await requireOwner(client, storeId, maker.person);
    return [...(invitedBy ?? []), maker.person.id];
  }
  const { rows } = await client.query<{ personId: string | null; invitedBy: string[] | null }>(
    `select person_id as "personId", invited_by as "invitedBy" from api_key
     where store_id = $1 and id = $2 for key share`,
    [storeId, maker.keyId],
  );
  if (!rows[0]) throw new UnknownStoreError(`Store ${storeId} does not have the key now`);
  const { personId, invitedBy } = rows[0];
  return personId === null ? null : [...(invitedBy ?? []), personId];
}

interface MakerRow {
  madeByKey: string | null;
  ledBy: string[] | null;
}
function toMaker({ madeByKey, ledBy }: MakerRow): Pick<Webhook, "madeBy" | "ledBy"> {
  const personId = ledBy?.at(-1);
  return {
    ...(madeByKey !== null
      ? { madeBy: { type: "key", id: madeByKey } }
      : personId !== undefined && { madeBy: { type: "person", id: personId } }),
    ...(ledBy && { ledBy }),
  };
}

/** With `hasLeft`, the messages of a store wait while it is true. */
export function createWebhooks(pool: Pool, vault: Vault, hasLeft = NOBODY_LEFT): Webhooks {
  return {
    create: (storeId, url, maker) =>
      inTransaction(pool, async (client) => {
        // Two new webhooks at the same time cannot pass the limit.
        const lock = "select from store where id = $1 for no key update";
        const store = await client.query(lock, [storeId]);
        if (store.rowCount === 0) throw new UnknownStoreError(`Store ${storeId} does not exist`);
        const ledBy = maker ? await peopleBehind(client, storeId, maker) : null;
        const madeByKey = maker && "keyId" in maker ? maker.keyId : null;
        const id = randomUUID();
        const secret = SECRET_PREFIX + randomBytes(32).toString("base64");
        const { rows } = await client.query<{ createdAt: Date }>(
          `insert into webhook (id, store_id, url, secret, made_by_key, led_by)
           select $1, $2, $3, $4, $5, $6
           where (select count(*) from webhook where store_id = $2) < ${MAX_WEBHOOKS}
           returning created_at as "createdAt"`,
          [id, storeId, url, vault.encrypt(secret, id), madeByKey, ledBy],
        );
        if (!rows[0]) {
          throw new WebhookLimitError(`A store can have ${MAX_WEBHOOKS} webhooks at most`);
        }
        return { id, url, ...rows[0], waiting: 0, ...toMaker({ madeByKey, ledBy }), secret };
      }),

    async list(storeId) {
      const { rows } = await pool.query<
        Pick<Webhook, "id" | "url" | "createdAt" | "waiting"> &
          MakerRow & { at: Date | null; status: number | null; error: string | null }
      >(
        `select id, url, created_at as "createdAt", last_attempt_at as at, last_status as status,
           last_error as error, made_by_key as "madeByKey", led_by as "ledBy",
           (select count(*)::integer from webhook_message where webhook_id = webhook.id) as waiting
         from webhook where store_id = $1 order by created_at, id`,
        [storeId],
      );
      return rows.map(({ at, status, error, madeByKey, ledBy, ...rest }) => ({
        ...rest,
        ...toMaker({ madeByKey, ledBy }),
        ...(at && { lastAttempt: { at, ...(status ? { status } : { error: error ?? "" }) } }),
      }));
    },

    async remove(storeId, id) {
      if (!UUID.test(id)) return false;
      const { rowCount } = await pool.query("delete from webhook where store_id = $1 and id = $2", [
        storeId,
        id,
      ]);
      return rowCount === 1;
    },

    async take(limit) {
      const { rows } = await pool.query<
        Pick<WebhookMessage, "webhookId" | "id" | "url" | "body"> & { secret: Buffer }
      >(
        `with due as materialized (
           select id from webhook
           where next_attempt_at <= clock_timestamp()
             and exists (select from webhook_message where webhook_id = webhook.id)
             and not ${hasLeft("webhook.store_id")}
           order by next_attempt_at limit $1
           for update skip locked
         ), taken as (
           update webhook set next_attempt_at = clock_timestamp() + interval '${LEASE_S} seconds'
           from due where webhook.id = due.id
           returning webhook.id, url, secret
         )
         select taken.id as "webhookId", url, secret, message.id, body
         from taken cross join lateral (
           select id, body from webhook_message where webhook_id = taken.id
           order by position limit 1
         ) message`,
        [limit],
      );
      return rows.map(({ secret, ...message }) => ({
        ...message,
        sign(time) {
          const text = vault.decrypt(secret, message.webhookId).slice(SECRET_PREFIX.length);
          const seconds = String(Math.floor(time.getTime() / 1000));
          const signature = createHmac("sha256", Buffer.from(text, "base64"))
            .update(`${message.id}.${seconds}.${message.body}`)
            .digest("base64");
          return {
            "webhook-id": message.id,
            "webhook-timestamp": seconds,
            "webhook-signature": `v1,${signature}`,
          };
        },
      }));
    },

    async finish({ webhookId, id }, outcome) {
      const isDone = isAccepted(outcome);
      const [status, error] =
        "status" in outcome ? [outcome.status, null] : [undefined, outcome.error];
      // Without this limit, the messages for a server that does not exist now stay for all time. A
      // server that came back gets all of them.
      await pool.query(
        `with gone as (
           delete from webhook_message where webhook_id = $1
             and case when $3 then id = $2
               else created_at < now() - interval '${KEEP_DAYS} days' end
         )
         update webhook set
           failures = case when $3 then 0 else failures + 1 end,
           next_attempt_at = clock_timestamp() + case when $3 then interval '0'
             else make_interval(secs => ($4::integer[])[least(failures + 1, cardinality($4))]) end,
           last_attempt_at = clock_timestamp(), last_status = $5, last_error = $6
         where id = $1`,
        [webhookId, id, isDone, RETRY_AFTER_S, status, error],
      );
    },
  };
}
