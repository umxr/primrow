import type { ApiKey } from "./keys.tsx";
import type { Person } from "./people.tsx";

/** A person, or a server of the merchant with a key. */
export interface Author {
  type: "person" | "key";
  id: string;
}

type Named = { id: string; name: string };

/** A text for the middle of a sentence. The people are absent when the page does not have them. */
export function nameOfAuthor(
  { type, id }: Author,
  people: Person[] | undefined,
  keys: Named[] | undefined,
) {
  if (type === "person") {
    if (!people) return "a person";
    return people.find((person) => person.id === id)?.name ?? "a person without access now";
  }
  const key = keys?.find((key) => key.id === id);
  return key ? `the key “${key.name}”` : "a deleted key";
}

/** Also tells the person for a key that a key made. Undefined when the server does not know the maker. */
export function makerOf(
  { madeBy, personId }: ApiKey,
  people: Person[] | undefined,
  keys: Named[],
): string | undefined {
  if (!madeBy) return undefined;
  const maker = nameOfAuthor(madeBy, people, keys);
  if (madeBy.type === "person" || !personId) return maker;
  return `${maker} of ${nameOfAuthor({ type: "person", id: personId }, people, keys)}`;
}
