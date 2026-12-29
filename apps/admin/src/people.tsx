import { type Dispatch, type FormEvent, type SetStateAction, useRef, useState } from "react";
import { nameOfAuthor } from "./authors.ts";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { focusOn } from "./focus.ts";
import type { ApiKey } from "./keys.tsx";
import type { CallServer } from "./server.ts";
import { addressOf, type Webhook } from "./webhooks.tsx";

const ROLES = ["owner", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export interface Person {
  id: string;
  name: string;
  /** Only a verified address. */
  email?: string;
  role: Role;
  signIn: boolean;
  isInvited: boolean;
  isYou: boolean;
  /** The last one invited this person, the one before invited that one, and so on. */
  invitedBy?: string[];
  /** The people who led to a higher role or to the sign-in of this person. */
  raisedBy?: string[];
}

const roleOptions = ROLES.map((role) => (
  <option key={role} value={role}>
    {role}
  </option>
));

/** Only what the owner changed. A different owner can change the other value at the same time. */
type Changes = Partial<Pick<Person, "role" | "signIn">>;

/** Without the values that are equal to those of the person. */
const onlyNew = (person: Person, { role = person.role, signIn = person.signIn }: Changes) => ({
  ...(role !== person.role && { role }),
  ...(signIn !== person.signIn && { signIn }),
});

interface RowProps {
  person: Person;
  people: Person[];
  isOwner: boolean;
  hasSignIn: boolean;
  isBusy: boolean;
  onSave: (person: Person, changes: Changes) => Promise<boolean>;
  onRemove: (person: Person) => void;
  onUndo: () => void;
}

function PersonRow(props: RowProps) {
  const { person, people, isOwner, hasSignIn, isBusy, onSave, onRemove, onUndo } = props;
  const [changes, setChanges] = useState<Changes>({});
  const [known, setKnown] = useState(person);
  // A new list can have the same value as a change. A later list must not bring the change back.
  if (known !== person) {
    setKnown(person);
    setChanges(onlyNew(person, changes));
  }
  /** The second click removes the person. */
  const [isSelected, setIsSelected] = useState(false);
  const roleField = useRef<HTMLSelectElement>(null);
  // A different owner can take the role away before this person saves.
  const { name, email, role, signIn } = { ...person, ...(isOwner && changes) };
  const change = (next: Changes) => setChanges(onlyNew(person, { ...changes, ...next }));
  const isChanged = Object.keys(changes).length > 0;
  /** The person who sent the invitation, and the one who gave a higher role or the sign-in last. */
  const givers = [
    ["invited by", person.invitedBy?.at(-1)],
    ["access from", person.raisedBy?.at(-1)],
  ] as const;
  const isGone = (id?: string) => id !== undefined && !people.some((each) => each.id === id);
  /** Two people can give access to each other, and hide the one before them. */
  const hasHiddenGiver =
    [...(person.invitedBy ?? []), ...(person.raisedBy ?? [])].some(isGone) &&
    !givers.some(([, id]) => isGone(id));

  return (
    <tr>
      <th scope="row">
        {name} {person.isYou && <span className="tag">You</span>}
        {person.isInvited && <span className="tag">Invited</span>}
        {email !== name && <div className="detail">{email ?? "No verified email address"}</div>}
        {givers.map(
          ([what, id]) =>
            id && (
              <div className="detail" key={what}>
                {what} {nameOfAuthor({ type: "person", id }, people, undefined)}
              </div>
            ),
        )}
        {hasHiddenGiver && <div className="detail">also from a person without access now</div>}
      </th>
      <td>
        {isOwner ? (
          <select
            ref={roleField}
            aria-label={`Role of ${name}`}
            disabled={isBusy}
            value={role}
            onChange={(event) => change({ role: event.target.value as Role })}
          >
            {roleOptions}
          </select>
        ) : (
          role
        )}
      </td>
      {hasSignIn && (
        <td>
          {isOwner && email && !person.isInvited ? (
            <input
              type="checkbox"
              aria-label={`${name} can sign in without Shopify`}
              disabled={isBusy}
              checked={signIn}
              onChange={(event) => change({ signIn: event.target.checked })}
            />
          ) : signIn ? (
            "Yes"
          ) : (
            "No"
          )}
        </td>
      )}
      {isOwner && (
        <td className="actions">
          {isChanged && (
            <>
              <button
                type="button"
                className="main"
                aria-label={`Save ${name}`}
                disabled={isBusy}
                onClick={async () => {
                  if (await onSave(person, changes)) setChanges({});
                }}
              >
                Save
              </button>
              <button
                type="button"
                aria-label={`Undo ${name}`}
                disabled={isBusy}
                onClick={() => {
                  setChanges({});
                  onUndo();
                  // This button goes away.
                  roleField.current?.focus();
                }}
              >
                Undo
              </button>
            </>
          )}
          {person.isInvited && !isChanged && (
            <button
              type="button"
              aria-label={`${isSelected ? "Confirm: remove" : "Remove"} ${name}`}
              disabled={isBusy}
              onKeyDown={ignoreHeldKey}
              onClick={(event) => {
                if (!isSelected) setIsSelected(true);
                else if (isDecision(event)) onRemove(person);
              }}
              onBlur={() => setIsSelected(false)}
            >
              {isSelected ? "Confirm: remove" : "Remove"}
            </button>
          )}
        </td>
      )}
    </tr>
  );
}

/** A person who has less access now. The page then tells what this person leaves. */
interface LimitedPerson {
  personId: string;
  /** The new role. Absent when the person must have no access. */
  role?: Role;
  /** The page could not read the keys after the change. */
  hasUnknownKeys: boolean;
  hasUnknownWebhooks: boolean;
}

/** What the page tells after a change. */
export interface Message {
  text: string;
  /** Absent after an invitation. */
  personId?: string;
  limited?: LimitedPerson;
}

/** True for a key that the person made, and for a key or a person whose access comes from the person. */
const comesFrom = (
  id: string,
  one: Pick<ApiKey, "madeBy" | "invitedBy"> & Pick<Person, "raisedBy">,
) => one.madeBy?.id === id || [...(one.invitedBy ?? []), ...(one.raisedBy ?? [])].includes(id);

/** For example: “Shop” (public), “Server” (secret) */
const listOf = (all: [name: string, detail: string][]) =>
  all.map(([name, detail]) => `“${name}” (${detail})`).join(", ");

/** The keys of a person continue after the change, because a website can use them. */
function textOfKeys({ personId, role, hasUnknownKeys }: LimitedPerson, keys: ApiKey[]) {
  if (hasUnknownKeys) {
    return " Primrow cannot tell now if this person made API keys that still operate. Load this page again, and look at the list below.";
  }
  // A public key can only search, and each person can do this.
  const left = keys.filter((key) => comesFrom(personId, key) && (!role || key.type === "secret"));
  if (left.length === 0) return "";
  const names = listOf(left.map(({ name, type }) => [name, type]));
  const made = "that come from this person, or from people who got access from this person,";
  const operate = "still operate until an owner deletes them below";
  return `${
    role
      ? ` The secret keys ${made} can do more than the role ${role} permits. They ${operate}`
      : ` The API keys ${made} ${operate}`
  }: ${names}. Before you delete a key, make sure that no website or program uses it.`;
}

/** The people who got access from a person keep it, because they can work for the merchant. */
function textOfOthers({ personId }: LimitedPerson, people: Person[]) {
  const left = people.filter(
    (person) => comesFrom(personId, person) && (person.signIn || !person.isInvited),
  );
  if (left.length === 0) return "";
  const names = listOf(left.map(({ name, role }) => [name, role]));
  return ` These people have an invitation, a higher role or the sign-in from this person, directly or through a different person, and still have access: ${names}. Examine if each of them still needs it.`;
}

/** The webhooks of a person also continue. */
function textOfWebhooks(
  { personId, hasUnknownWebhooks }: LimitedPerson,
  { webhooks, isOwner }: Lists,
) {
  // After an owner gave up the role, the page cannot show the webhooks.
  if (!isOwner) return "";
  if (hasUnknownWebhooks) {
    return " Primrow cannot tell now if this person made webhooks that still send messages. Load this page again, and look at the list below.";
  }
  const left = webhooks.filter(({ ledBy }) => ledBy?.includes(personId));
  if (left.length === 0) return "";
  const names = left.map((webhook) => `“${addressOf(webhook)}”`).join(", ");
  return ` The webhooks that come from this person, or from people who got access from this person, continue to send messages until an owner deletes them below: ${names}. Before you delete a webhook, make sure that no program of yours needs its messages.`;
}

interface Lists {
  people: Person[];
  keys: ApiKey[];
  webhooks: Webhook[];
  isOwner: boolean;
}
/** Empty when nothing is left. */
function textsOfLeft({ limited }: Message, lists: Lists) {
  if (!limited) return [];
  return [
    textOfOthers(limited, lists.people),
    textOfKeys(limited, lists.keys),
    textOfWebhooks(limited, lists),
  ].filter(Boolean);
}

interface PeopleProps extends Lists {
  callServer: CallServer;
  /** The server has a sign-in outside of Shopify. */
  hasSignIn: boolean;
  /** Reads the people again. */
  onChange: () => Promise<void>;
  /** Reads the API keys again. */
  readKeys: () => Promise<void>;
  readWebhooks: () => Promise<void>;
  /** The newest one is first. Without names of keys and people, because the lists can change later. */
  messages: Message[];
  setMessages: Dispatch<SetStateAction<Message[]>>;
}

export function People(props: PeopleProps) {
  const { callServer, people, isOwner, hasSignIn, onChange } = props;
  const { readKeys, readWebhooks } = props;
  const { messages, setMessages } = props;
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const isOpen = (message: Message) => textsOfLeft(message, props).length > 0;
  const visible = messages.filter((message, index) => index === 0 || isOpen(message));

  /** Gives false when the server refused the work. */
  async function run(work: () => Promise<Message>) {
    setIsBusy(true);
    setError(undefined);
    setMessages((all) => all.filter(isOpen));
    let done: Message | undefined;
    try {
      done = await work();
      const newest = done;
      const isSamePerson = ({ personId }: Message) => personId && personId === newest.personId;
      setMessages((all) => [newest, ...all.filter((each) => !isSamePerson(each))]);
      // The button with the focus goes away.
      heading.current?.focus();
    } catch (error) {
      setError((error as Error).message);
    }
    // Also after a refusal, because a different owner can have changed the people.
    await onChange().catch(() => {
      if (done) setError("The list below is old. Load this page again.");
    });
    setIsBusy(false);
    return done !== undefined;
  }

  /** Call this only after the change, because the person can make a key or a webhook until then. */
  async function limit({ id }: Person, role?: Role): Promise<LimitedPerson> {
    const [ofKeys, ofWebhooks] = await Promise.allSettled([readKeys(), readWebhooks()]);
    return {
      personId: id,
      ...(role && { role }),
      hasUnknownKeys: ofKeys.status === "rejected",
      hasUnknownWebhooks: ofWebhooks.status === "rejected",
    };
  }

  const save = (person: Person, changes: Changes) =>
    run(async () => {
      // From the answer, because a different owner can have changed the role.
      const { role } = await callServer<Person>("PUT", `/v1/people/${person.id}`, changes);
      const saved = { text: `Saved: ${person.name}.`, personId: person.id };
      if (changes.signIn === false) return { ...saved, limited: await limit(person) };
      const before = messages.find(({ personId }) => personId === person.id)?.limited;
      if (role === "owner" || !(changes.role || before)) return saved;
      // The role is only one of the steps when the person leaves. Then all keys are important.
      const isLeaving = before && !before.role && !changes.signIn;
      return { ...saved, limited: await limit(person, isLeaving ? undefined : role) };
    });
  const remove = (person: Person) =>
    run(async () => {
      await callServer("DELETE", `/v1/people/${person.id}`);
      return {
        text: `${person.name} has no access now.`,
        personId: person.id,
        limited: await limit(person),
      };
    });
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    await run(async () => {
      const data = Object.fromEntries(new FormData(form));
      const { email } = await callServer<Person>("POST", "/v1/people", data);
      // Not later, because the owner can write the next address while the page reads the list again.
      form.reset();
      return {
        text: `${email} can now sign in at ${location.origin}. Tell this person, because Primrow sends no invitation.`,
      };
    });
  }

  return (
    <section aria-labelledby="people">
      <h2 id="people" ref={heading} tabIndex={-1}>
        People
      </h2>
      <p className="detail">
        A viewer reads all. An editor also changes the filters and the rules. An owner also changes
        the people, the API keys and the webhooks.
      </p>
      {isOwner && hasSignIn && (
        <p className="detail">
          Shopify does not tell Primrow when a person leaves your company. Then also remove the
          sign-in without Shopify here.
        </p>
      )}
      {error && (
        // The focus also brings the error into view when the row is far down.
        <p role="alert" tabIndex={-1} ref={focusOn}>
          {error}
        </p>
      )}
      <p role="status">
        {visible.map((message) => (
          <span className="message" key={message.personId ?? "invitation"}>
            {message.text}
            {textsOfLeft(message, props).map((text) => (
              <span className="part" key={text}>
                {text}
              </span>
            ))}
          </span>
        ))}
        {visible.some((each) => isOpen(each) || (each.limited && !each.limited.role)) && (
          <span className="message">
            {" "}
            Examine also the role and the sign-in of each other person in the list.
          </span>
        )}
      </p>
      {messages.some(isOpen) && (
        <button
          type="button"
          onClick={() => {
            setMessages([]);
            // This button goes away.
            heading.current?.focus();
          }}
        >
          Close the message
        </button>
      )}
      <div className="wide">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Role</th>
              {hasSignIn && <th scope="col">Sign-in without Shopify</th>}
              {isOwner && <td />}
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <PersonRow
                key={person.id}
                {...{ person, people, isOwner, hasSignIn, isBusy }}
                onSave={save}
                onRemove={remove}
                onUndo={() => setError(undefined)}
              />
            ))}
          </tbody>
        </table>
      </div>
      {isOwner && hasSignIn && (
        <form onSubmit={invite}>
          <label>
            Email <input name="email" type="email" required maxLength={254} />
          </label>
          <label>
            Role{" "}
            <select name="role" defaultValue="editor">
              {roleOptions}
            </select>
          </label>
          <button type="submit" disabled={isBusy}>
            Invite
          </button>
        </form>
      )}
    </section>
  );
}
