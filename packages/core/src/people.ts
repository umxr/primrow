import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { type StoreId, UnknownStoreError } from "./model.ts";
import { inTransaction } from "./transaction.ts";

/** Each role can also do all that the roles before it can do. */
export const ROLES = ["viewer", "editor", "owner"] as const;
export type Role = (typeof ROLES)[number];

export const hasRole = (role: Role, least: Role) => ROLES.indexOf(role) >= ROLES.indexOf(least);

export interface Person {
  id: string;
  name: string;
  /** Absent when no platform verified an address of the person. */
  email?: string;
  role: Role;
}

export interface NewPerson {
  name: string;
  email?: string | undefined;
  /** The person pays for the store on its platform. */
  ownsAccount: boolean;
}

/** A person has one role for all stores of the organization. */
export interface People {
  /**
   * Adds a person to the organization of the store, and gives the ID. The first person and the owner
   * of the account become owners, and all others become editors. The caller must open a transaction.
   */
  add(storeId: StoreId, person: NewPerson, client: PoolClient): Promise<string>;
  /** The person who came first is first. */
  list(storeId: StoreId): Promise<Person[]>;
  /** Gives undefined when the person does not belong to the organization of the store. */
  findRole(storeId: StoreId, personId: string): Promise<Role | undefined>;
  /**
   * Gives undefined when the organization has no such person. Throws a NotOwnerError when `changedBy`
   * is not an owner now, and a LastOwnerError when no owner would stay.
   */
  changeRole(
    storeId: StoreId,
    personId: string,
    role: Role,
    changedBy: string,
  ): Promise<Person | undefined>;
}

export class NotOwnerError extends Error {
  override name = "NotOwnerError";
}
export class LastOwnerError extends Error {
  override name = "LastOwnerError";
}

type PersonRow = Omit<Person, "email"> & { email: string | null };
const toPerson = ({ email, ...person }: PersonRow): Person => ({
  ...person,
  ...(email !== null && { email }),
});

/**
 * A person can hold a request until an owner takes the role away. The lock makes such a change wait
 * for the end of this transaction.
 */
export async function requireOwner(client: PoolClient, storeId: StoreId, personId: string) {
  const { rowCount } = await client.query(
    `select from person
     where id = $2 and role = 'owner'
       and organization_id = (select organization_id from store where id = $1)
     for share`,
    [storeId, personId],
  );
  if (rowCount === 0) throw new NotOwnerError("Only an owner can do this");
}

export function createPeople(pool: Pool): People {
  /** Only one transaction at a time changes the people of an organization. */
  async function lockOrganization(client: PoolClient, storeId: StoreId) {
    // This lock does not wait for a save of products, which can need seconds.
    const { rows } = await client.query<{ organizationId: string | null }>(
      `select organization_id as "organizationId" from store where id = $1 for no key update`,
      [storeId],
    );
    if (!rows[0]) throw new UnknownStoreError(`Store ${storeId} does not exist`);
    const { organizationId } = rows[0];
    await client.query("select from organization where id = $1 for no key update", [
      organizationId,
    ]);
    return organizationId;
  }

  return {
    async add(storeId, { name, email, ownsAccount }, client) {
      let organizationId = await lockOrganization(client, storeId);
      if (organizationId === null) {
        organizationId = randomUUID();
        await client.query("insert into organization (id) values ($1)", [organizationId]);
        await client.query("update store set organization_id = $2 where id = $1", [
          storeId,
          organizationId,
        ]);
      }
      const id = randomUUID();
      await client.query(
        `insert into person (id, organization_id, name, email, role)
         select $1, $2, $3, $4,
           case when $5 or not exists (select from person where organization_id = $2)
             then 'owner' else 'editor' end`,
        [id, organizationId, name, email ?? null, ownsAccount],
      );
      return id;
    },

    async list(storeId) {
      const { rows } = await pool.query<PersonRow>(
        `select person.id, name, email, role from person join store using (organization_id)
         where store.id = $1 order by created_at, person.id`,
        [storeId],
      );
      return rows.map(toPerson);
    },

    async findRole(storeId, personId) {
      const { rows } = await pool.query<{ role: Role }>(
        `select role from person join store using (organization_id)
         where store.id = $1 and person.id = $2`,
        [storeId, personId],
      );
      return rows[0]?.role;
    },

    changeRole: (storeId, personId, role, changedBy) =>
      inTransaction(pool, async (client) => {
        const organizationId = await lockOrganization(client, storeId);
        await requireOwner(client, storeId, changedBy);
        const { rows } = await client.query<PersonRow>(
          "select id, name, email, role from person where organization_id = $1",
          [organizationId],
        );
        const person = rows.find(({ id }) => id === personId.toLowerCase());
        if (!person) return undefined;
        const isOwner = (each: PersonRow) => (each === person ? role : each.role) === "owner";
        if (!rows.some(isOwner)) throw new LastOwnerError("A store must keep one owner");
        await client.query("update person set role = $2 where id = $1", [person.id, role]);
        return toPerson({ ...person, role });
      }),
  };
}
