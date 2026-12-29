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
  /** The person can also sign in with the email address, without the platform. */
  signIn: boolean;
  /** An owner wrote the email address, and no platform knows the person yet. */
  isInvited: boolean;
  /**
   * The IDs of the people who led to the invitation. The last one invited this person, the one before
   * invited that one, and so on. They can be gone now. Absent when the server knows no such person.
   */
  invitedBy?: string[];
  /**
   * The IDs of the people who led to a higher role or to the sign-in of this person. The last one gave
   * it. Absent when nobody did, and after an owner took all of it away.
   */
  raisedBy?: string[];
}

/** A person who sends a request. An owner must permit each login outside of the platform. */
export interface Login {
  id: string;
  isOutsidePlatform: boolean;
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
   * Adds a person who comes from a platform to the organization of the store, and gives the ID. The
   * first person and the owner of the account become owners, and all others become editors. An
   * invited person with the same address keeps the role. The caller must open a transaction.
   */
  add(storeId: StoreId, person: NewPerson, client: PoolClient): Promise<string>;
  /** The person who came first is first. */
  list(storeId: StoreId): Promise<Person[]>;
  /**
   * Gives undefined when the person does not belong to the organization of the store, and when an
   * owner does not permit this login now.
   */
  findRole(storeId: StoreId, person: Login): Promise<Role | undefined>;

  // `changedBy` is the person who asks. The functions below throw a NotOwnerError when this person is
  // not an owner now or lost the login, and a PeopleConflictError when the change is not possible.

  /** Permits the sign-in of an address that is not in the organization. */
  invite(
    storeId: StoreId,
    person: { email: string; role: Role },
    changedBy: Login,
  ): Promise<Person>;
  /** Gives undefined when the organization has no such person. An absent value stays as it is. */
  change(
    storeId: StoreId,
    personId: string,
    changes: { role?: Role | undefined; signIn?: boolean | undefined },
    changedBy: Login,
  ): Promise<Person | undefined>;
  /** Only for an invited person. Gives false when the organization has no such person. */
  remove(storeId: StoreId, personId: string, changedBy: Login): Promise<boolean>;
}

export const MAX_PEOPLE = 500;
/** Each person and each key has a copy of these IDs, so the lists must stay small. */
export const MAX_INVITERS = 100;

export class NotOwnerError extends Error {
  override name = "NotOwnerError";
}
/** The caller can show the message, because it contains nothing about the person. */
export class PeopleConflictError extends Error {
  override name = "PeopleConflictError";
}

type PersonRow = Omit<Person, "email" | "invitedBy" | "raisedBy"> & {
  email: string | null;
  invitedBy: string[] | null;
  raisedBy: string[] | null;
};
const toPerson = ({ email, invitedBy, raisedBy, ...person }: PersonRow): Person => ({
  ...person,
  ...(email !== null && { email }),
  ...(invitedBy && { invitedBy }),
  ...(raisedBy && { raisedBy }),
});

/** All who led to the access of a person. An owner can remove them later, so the others copy it. */
const leadersOf = ({ invitedBy, raisedBy }: Pick<PersonRow, "invitedBy" | "raisedBy">) => [
  ...new Set([...(invitedBy ?? []), ...(raisedBy ?? [])]),
];
const COLUMNS = `person.id, name, email, role, signs_in as "signIn", is_invited as "isInvited",
  invited_by as "invitedBy", raised_by as "raisedBy"`;
/**
 * Makes small letters of A to Z only. With other letters, the address of a different person could
 * look the same. In SQL, use `lower(email collate "C")`.
 */
export const toAddress = (email: string) =>
  email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const isSameAddress = (one: string | null, other: string) =>
  one !== null && toAddress(one) === toAddress(other);

/**
 * A person can hold a request until an owner takes the role or the login away. The lock makes such a
 * change wait for the end of this transaction. Gives the people who led to the access of this person.
 */
export async function requireOwner(
  client: PoolClient,
  storeId: StoreId,
  { id, isOutsidePlatform }: Login,
) {
  const { rows } = await client.query<Pick<PersonRow, "invitedBy" | "raisedBy">>(
    `select invited_by as "invitedBy", raised_by as "raisedBy" from person
     where id = $2 and role = 'owner' and (signs_in or not $3)
       and organization_id = (select organization_id from store where id = $1)
     for share`,
    [storeId, id, isOutsidePlatform],
  );
  if (!rows[0]) throw new NotOwnerError("Only an owner can do this");
  return leadersOf(rows[0]);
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

  /** Gives the people who the owner `changedBy` can change until the end of the transaction. */
  const inOrganization = <T>(
    storeId: StoreId,
    changedBy: Login,
    work: (
      people: PersonRow[],
      client: PoolClient,
      /** The people who led to the access of the owner. */
      leaders: string[],
      organizationId: string | null,
    ) => Promise<T>,
  ) =>
    inTransaction(pool, async (client) => {
      const organizationId = await lockOrganization(client, storeId);
      const leaders = await requireOwner(client, storeId, changedBy);
      const { rows } = await client.query<PersonRow>(
        `select ${COLUMNS} from person where organization_id = $1`,
        [organizationId],
      );
      return work(rows, client, leaders, organizationId);
    });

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
      // The platform verified the address, so this is the person that the owner invited.
      const invited = await client.query<{ id: string }>(
        `update person
         set is_invited = false, name = $3, role = case when $4 then 'owner' else role end
         where organization_id = $1 and is_invited
           and lower(email collate "C") = lower($2 collate "C")
         returning id`,
        [organizationId, email ?? null, name, ownsAccount],
      );
      if (invited.rows[0]) return invited.rows[0].id;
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
        `select ${COLUMNS} from person join store using (organization_id)
         where store.id = $1 order by created_at, person.id`,
        [storeId],
      );
      return rows.map(toPerson);
    },

    async findRole(storeId, { id, isOutsidePlatform }) {
      const { rows } = await pool.query<{ role: Role }>(
        `select role from person join store using (organization_id)
         where store.id = $1 and person.id = $2 and (signs_in or not $3)`,
        [storeId, id, isOutsidePlatform],
      );
      return rows[0]?.role;
    },

    invite: (storeId, { email, role }, changedBy) =>
      inOrganization(storeId, changedBy, async (all, client, leaders, organizationId) => {
        if (all.some((each) => isSameAddress(each.email, email))) {
          throw new PeopleConflictError("A person with this email address is already in the list");
        }
        if (all.length >= MAX_PEOPLE) {
          throw new PeopleConflictError(`The list can have ${MAX_PEOPLE} people at most`);
        }
        if (leaders.length >= MAX_INVITERS) {
          throw new PeopleConflictError(
            `You cannot invite a person, because ${MAX_INVITERS} people led to your own access. Ask an owner who came from your e-commerce platform to invite this person`,
          );
        }
        const id = randomUUID();
        const invitedBy = [...leaders, changedBy.id];
        // The person has no name until a platform tells it.
        await client.query(
          `insert into person
             (id, organization_id, name, email, role, signs_in, is_invited, invited_by)
           values ($1, $2, $3, $3, $4, true, true, $5)`,
          [id, organizationId, email, role, invitedBy],
        );
        return { id, name: email, email, role, signIn: true, isInvited: true, invitedBy };
      }),

    change: (storeId, personId, changes, changedBy) =>
      inOrganization(storeId, changedBy, async (all, client, leaders) => {
        const person = all.find(({ id }) => id === personId.toLowerCase());
        if (!person) return undefined;
        const { email } = person;
        const { role = person.role, signIn = person.signIn } = changes;
        const isRaised = !hasRole(person.role, role) || (signIn && !person.signIn);
        const next = { ...person, role, signIn };
        // An invited address can have a typing error, and then no owner could come.
        const isSafeOwner = (each: PersonRow) => each.role === "owner" && !each.isInvited;
        if (!all.some((each) => isSafeOwner(each === person ? next : each))) {
          throw new PeopleConflictError("The store must keep one owner who was not invited");
        }
        if (signIn && !person.signIn) {
          if (email === null) {
            throw new PeopleConflictError("This person has no verified email address");
          }
          // Else the server cannot know which one of them signs in.
          if (all.some((each) => each.signIn && isSameAddress(each.email, email))) {
            throw new PeopleConflictError("A different person signs in with this email address");
          }
        }
        if (role === "viewer" && !signIn) next.raisedBy = null;
        else if (isRaised && person.id !== changedBy.id) {
          const before = [...(person.raisedBy ?? []), ...leaders];
          // Two people can give a role to each other.
          const others = new Set(before.filter((id) => id !== person.id && id !== changedBy.id));
          if (others.size >= MAX_INVITERS) {
            throw new PeopleConflictError(
              `More than ${MAX_INVITERS} people would lead to the access of this person. First make this person a viewer without a sign-in, or ask an owner without so many people`,
            );
          }
          next.raisedBy = [...others, changedBy.id];
        }
        await client.query(
          "update person set role = $2, signs_in = $3, raised_by = $4 where id = $1",
          [person.id, role, signIn, next.raisedBy],
        );
        return toPerson(next);
      }),

    remove: (storeId, personId, changedBy) =>
      inOrganization(storeId, changedBy, async (all, client) => {
        const person = all.find(({ id }) => id === personId.toLowerCase());
        if (!person) return false;
        // The person can open the app again, and would then become an editor.
        if (!person.isInvited) {
          throw new PeopleConflictError(
            "This person comes from your e-commerce platform. Remove the person there, or change the role",
          );
        }
        await client.query("delete from person where id = $1", [person.id]);
        return true;
      }),
  };
}
