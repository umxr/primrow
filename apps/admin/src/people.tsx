import { type FormEvent, useRef, useState } from "react";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { focusOn } from "./focus.ts";
import type { ApiKey } from "./keys.tsx";
import type { CallServer } from "./server.ts";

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
  isOwner: boolean;
  hasSignIn: boolean;
  isBusy: boolean;
  onSave: (person: Person, changes: Changes) => Promise<boolean>;
  onRemove: (person: Person) => void;
  onUndo: () => void;
}

function PersonRow({ person, isOwner, hasSignIn, isBusy, onSave, onRemove, onUndo }: RowProps) {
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

  return (
    <tr>
      <th scope="row">
        {name} {person.isYou && <span className="tag">You</span>}
        {person.isInvited && <span className="tag">Invited</span>}
        {email !== name && <div className="detail">{email ?? "No verified email address"}</div>}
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

interface PeopleProps {
  callServer: CallServer;
  people: Person[];
  isOwner: boolean;
  /** The server has a sign-in outside of Shopify. */
  hasSignIn: boolean;
  /** Reads the people again. */
  onChange: () => Promise<void>;
  /** Reads the API keys again, and also shows them in their list. */
  readKeys: () => Promise<ApiKey[]>;
}

export function People(props: PeopleProps) {
  const { callServer, people, isOwner, hasSignIn, onChange, readKeys } = props;
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  /** Gives false when the server refused the work. */
  async function run(work: () => Promise<string>) {
    setIsBusy(true);
    setError(undefined);
    setMessage(undefined);
    let done: string | undefined;
    try {
      done = await work();
      setMessage(done);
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

  /**
   * The keys of a person continue after the person leaves, because a website can use them. Ask only
   * after the change, because the person can make a key until then.
   */
  async function tellKeysOf({ id }: Person) {
    try {
      const made = (await readKeys()).filter(({ madeBy }) => madeBy?.id === id);
      if (made.length === 0) return "";
      const names = made.map(({ name, type }) => `“${name}” (${type})`).join(", ");
      return ` The API keys that this person made still operate until an owner deletes them below: ${names}. Before you delete a key, make sure that no website or program uses it.`;
    } catch {
      return " Primrow cannot tell now if this person made API keys that still operate. Load this page again, and look at the list below.";
    }
  }

  const save = (person: Person, changes: Changes) =>
    run(async () => {
      await callServer("PUT", `/v1/people/${person.id}`, changes);
      return `Saved: ${person.name}.${changes.signIn === false ? await tellKeysOf(person) : ""}`;
    });
  const remove = (person: Person) =>
    run(async () => {
      await callServer("DELETE", `/v1/people/${person.id}`);
      return `${person.name} has no access now.${await tellKeysOf(person)}`;
    });
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const isDone = await run(async () => {
      const data = Object.fromEntries(new FormData(form));
      const { email } = await callServer<Person>("POST", "/v1/people", data);
      return `${email} can now sign in at ${location.origin}. Tell this person, because Primrow sends no invitation.`;
    });
    if (isDone) form.reset();
  }

  return (
    <section aria-labelledby="people">
      <h2 id="people" ref={heading} tabIndex={-1}>
        People
      </h2>
      <p className="detail">
        A viewer reads all. An editor also changes the filters and the rules. An owner also changes
        the people and the API keys.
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
      <p role="status">{message}</p>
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
                {...{ person, isOwner, hasSignIn, isBusy }}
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
