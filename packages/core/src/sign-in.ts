import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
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
   * Gives the token for a link, for one use and some minutes. Send it only to the address in the answer,
   * which is the one in the list of people. Gives undefined when no owner permits the sign-in of the
   * address, when the merchants of all its stores left, and when there were too many emails.
   */
  createLink(email: string): Promise<{ token: string; email: string; minutes: number } | undefined>;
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
/** For one address. After this number, it gets one email each hour. */
const MAX_EMAILS_PER_DAY = 20;
/**
 * The time of a link when the next email must wait for an hour. A stranger who knows the address of a
 * person can cause each email, so there must always be one with a link that operates.
 */
const LAST_LINK_MINUTES = 60;
/**
 * For one merchant, to the people who did not prove that the address is theirs. An owner can write the
 * address of each person, or many addresses of one mailbox.
 */
const MAX_NEW_EMAILS_PER_DAY = 100;

type Left = { hasLeft: boolean };

const newToken = () => randomBytes(32).toString("base64url");
const hashOf = (token: string) => createHash("sha256").update(token).digest();

/**
 * Finds the merchant whose limit for new people the email uses, and locks this limit. Gives undefined
 * when there is no such merchant, and when the person proved the address.
 */
async function findInviter<T extends { organizationId: string; isProved: boolean }>(
  client: PoolClient,
  people: T[],
): Promise<T | undefined> {
  for (const person of people) {
    if (person.isProved) return undefined;
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 2))", [
      person.organizationId,
    ]);
    const { rows } = await client.query<{ sent: number }>(
      `select count(*)::int as sent from sign_in_email
       where organization_id = $1 and sent_at > now() - interval '1 day'`,
      [person.organizationId],
    );
    if ((rows[0]?.sent ?? 0) < MAX_NEW_EMAILS_PER_DAY) return person;
  }
  return undefined;
}

/**
 * `hasLeft` tells which stores have no merchant now. Their sessions stay, because the merchant can come
 * back.
 */
export function createSignIn(pool: Pool, hasLeft: StoreCondition = NOBODY_LEFT): SignIn {
  /**
   * Not in the same transaction as the session, because an owner who removes the person locks the person
   * first and then the links.
   */
  const saveProof = (address: string) =>
    pool.query(
      `update person set has_proved_address = true
       where lower(email collate "C") = $1 and signs_in and is_invited and not has_proved_address`,
      [address],
    );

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

        const { rows: people } = await client.query<{
          email: string;
          organizationId: string;
          isProved: boolean;
        }>(
          `select email, organization_id as "organizationId",
             bool_or(has_proved_address or not is_invited) over () as "isProved"
           from person
           where lower(email collate "C") = $1 and signs_in and exists (
             select from store
             where organization_id = person.organization_id and not ${hasLeft("store.id")}
           ) order by organization_id`,
          [address],
        );
        const inviter = await findInviter(client, people);
        const person = inviter ?? people.find(({ isProved }) => isProved);
        if (!person) return undefined;
        const token = newToken();
        const minutes = day + 1 < MAX_EMAILS_PER_DAY ? LINK_MINUTES : LAST_LINK_MINUTES;
        await client.query(
          `insert into sign_in_link (hash, email, expires_at)
           values ($1, $2, now() + $3 * interval '1 minute')`,
          [hashOf(token), address, minutes],
        );
        await client.query(
          "insert into sign_in_email (hash, address, organization_id) values ($1, $2, $3)",
          [hashOf(token), hashOf(address), inviter?.organizationId],
        );
        return { token, email: person.email, minutes };
      }),

    async dropLink(token) {
      for (const table of ["sign_in_link", "sign_in_email"]) {
        await pool.query(`delete from ${table} where hash = $1`, [hashOf(token)]);
      }
    },

    async useLink(token) {
      const session = newToken();
      const { rows } = await pool.query<{ email: string }>(
        `with used as (
           delete from sign_in_link where hash = $1 and expires_at > now() returning email
         )
         insert into session (hash, email, expires_at)
         select $2, email, now() + interval '${SESSION_DAYS} days' from used
         returning email`,
        [hashOf(token), hashOf(session)],
      );
      if (!rows[0]) return undefined;
      await saveProof(rows[0].email);
      return session;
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
      if (rowCount !== 1) return undefined;
      await saveProof(toAddress(email));
      return session;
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
