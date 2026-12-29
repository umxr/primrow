import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { NOBODY_LEFT, type StoreCondition, type StoreId } from "./model.ts";
import { type Role, toAddress } from "./people.ts";
import { inTransaction } from "./transaction.ts";

export interface Session {
  email: string;
  /**
   * The stores where an owner permits the sign-in of this address. Empty when the merchants of all of
   * them left the platform.
   */
  stores: { id: StoreId; role: Role }[];
}

/** For people who come without a platform. Only the person gets a token, and we store its hash. */
export interface SignIn {
  /**
   * Gives the token for a link, for one use. Send it only to the address in the answer, which is the
   * one in the list of people. Gives undefined when no owner permits the sign-in of the address, when
   * the merchants of all its stores left, and when the address or its merchants got too many emails.
   */
  createLink(email: string): Promise<{ token: string; email: string } | undefined>;
  /** For a link that did not reach the person, so that it does not count for the limit. */
  dropLink(token: string): Promise<void>;
  /** Gives the token of a new session, and undefined when the link is used, old or wrong. */
  useLink(token: string): Promise<string | undefined>;
  /**
   * For a person who proved the address in a different way. Gives the token of a new session, and
   * undefined when no owner permits the sign-in of the address.
   */
  start(email: string): Promise<string | undefined>;
  /** Gives undefined when the session does not exist, is too old or has no store now. */
  read(session: string): Promise<Session | undefined>;
  /**
   * The person that this session is in the organization of the store. With `hasLeft`, refuse the
   * request, because the merchant left the platform.
   */
  findPerson(
    session: string,
    storeId: string,
  ): Promise<{ id: string; storeId: StoreId; hasLeft?: true } | undefined>;
  /** Tells if the session existed. */
  end(session: string): Promise<boolean>;
  /** Deletes the addresses that are too old, and the ones that no owner permits now. */
  forgetExpired(): Promise<void>;
}

export const SESSION_DAYS = 14;
export const LINK_MINUTES = 15;
const MAX_LINKS = 3;
/**
 * For one address. After this number, it gets one email each hour. Without that one, a stranger who
 * knows the address of a person could stop their sign-in for a day.
 */
const MAX_EMAILS_PER_DAY = 20;
/** The different addresses that get an email because one merchant permits them. */
const MAX_ADDRESSES_PER_DAY = 100;

type Left = { hasLeft: boolean };

const newToken = () => randomBytes(32).toString("base64url");
const hashOf = (token: string) => createHash("sha256").update(token).digest();

/**
 * `hasLeft` tells which stores have no merchant now. Their sessions stay, because the merchant can come
 * back.
 */
export function createSignIn(pool: Pool, hasLeft: StoreCondition = NOBODY_LEFT): SignIn {
  return {
    createLink: (email) =>
      inTransaction(pool, async (client) => {
        const address = toAddress(email);
        // Many requests at the same time cannot pass the limit.
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 1))", [address]);
        const { rows: counts } = await client.query<{ links: number; day: number; hour: number }>(
          `select (select count(*) from sign_in_link where email = $1 and expires_at > now())::int
               as links,
             count(*)::int as day,
             (count(*) filter (where sent_at > now() - interval '1 hour'))::int as hour
           from sign_in_email where address = $2 and sent_at > now() - interval '1 day'`,
          [address, hashOf(address)],
        );
        const { links = 0, day = 0, hour = 0 } = counts[0] ?? {};
        if (links >= MAX_LINKS || (day >= MAX_EMAILS_PER_DAY && hour > 0)) return undefined;

        const { rows: people } = await client.query<{ email: string; organizationId: string }>(
          `select email, organization_id as "organizationId" from person
           where lower(email collate "C") = $1 and signs_in and exists (
             select from store
             where organization_id = person.organization_id and not ${hasLeft("store.id")}
           ) order by organization_id`,
          [address],
        );
        for (const { email, organizationId } of people) {
          await client.query("select pg_advisory_xact_lock(hashtextextended($1, 2))", [
            organizationId,
          ]);
          const { rows } = await client.query<{ others: number }>(
            `select count(distinct address)::int as others from sign_in_email
             where organization_id = $1 and address <> $2 and sent_at > now() - interval '1 day'`,
            [organizationId, hashOf(address)],
          );
          if ((rows[0]?.others ?? 0) >= MAX_ADDRESSES_PER_DAY) continue;
          const token = newToken();
          await client.query(
            `insert into sign_in_link (hash, email, expires_at)
             values ($1, $2, now() + interval '${LINK_MINUTES} minutes')`,
            [hashOf(token), address],
          );
          await client.query(
            "insert into sign_in_email (hash, address, organization_id) values ($1, $2, $3)",
            [hashOf(token), hashOf(address), organizationId],
          );
          return { token, email };
        }
        return undefined;
      }),

    async dropLink(token) {
      for (const table of ["sign_in_link", "sign_in_email"]) {
        await pool.query(`delete from ${table} where hash = $1`, [hashOf(token)]);
      }
    },

    async useLink(token) {
      const session = newToken();
      const { rowCount } = await pool.query(
        `with used as (
           delete from sign_in_link where hash = $1 and expires_at > now() returning email
         )
         insert into session (hash, email, expires_at)
         select $2, email, now() + interval '${SESSION_DAYS} days' from used`,
        [hashOf(token), hashOf(session)],
      );
      return rowCount === 1 ? session : undefined;
    },

    async start(email) {
      const session = newToken();
      // An owner who stops the access at the same time waits for the lock, and then the end of the
      // access deletes this session also.
      const { rowCount } = await pool.query(
        `with permitted as (
           select from person where lower(email collate "C") = $1 and signs_in limit 1 for share
         )
         insert into session (hash, email, expires_at)
         select $2, $1, now() + interval '${SESSION_DAYS} days' from permitted`,
        [toAddress(email), hashOf(session)],
      );
      return rowCount === 1 ? session : undefined;
    },

    async read(session) {
      const { rows } = await pool.query<Session["stores"][number] & Left & { email: string }>(
        `select session.email, store.id, role, ${hasLeft("store.id")} as "hasLeft" from session
         join person on lower(person.email collate "C") = session.email and signs_in
         join store using (organization_id)
         where hash = $1 and expires_at > now()
         order by store.id`,
        [hashOf(session)],
      );
      if (!rows[0]) return undefined;
      const stores = rows.filter(({ hasLeft }) => !hasLeft).map(({ id, role }) => ({ id, role }));
      return { email: rows[0].email, stores };
    },

    async findPerson(session, storeId) {
      const { rows } = await pool.query<{ id: string; storeId: StoreId } & Left>(
        `select person.id, store.id as "storeId", ${hasLeft("store.id")} as "hasLeft" from session
         join person on lower(person.email collate "C") = session.email and signs_in
         join store using (organization_id)
         where hash = $1 and expires_at > now() and store.id::text = $2`,
        [hashOf(session), storeId],
      );
      if (!rows[0]) return undefined;
      const { hasLeft: isLeft, ...person } = rows[0];
      return { ...person, ...(isLeft && { hasLeft: true }) };
    },

    async end(session) {
      const { rowCount } = await pool.query("delete from session where hash = $1", [
        hashOf(session),
      ]);
      return rowCount === 1;
    },

    async forgetExpired() {
      await pool.query("delete from sign_in_email where sent_at <= now() - interval '1 day'");
      for (const table of ["sign_in_link", "session"]) {
        await pool.query(
          `delete from ${table} where expires_at <= now() or not exists (
             select from person where lower(person.email collate "C") = ${table}.email and signs_in
           )`,
        );
      }
    },
  };
}
