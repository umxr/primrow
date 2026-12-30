import type { Person } from "./people.tsx";

/** A person, or a server of the merchant with a key. */
export interface Author {
  type: "person" | "key";
  id: string;
}

type Named = { id: string; name: string };

/**
 * A text for the middle of a sentence. The people or the keys are absent when the page does not have
 * them.
 */
export function nameOfAuthor(
  { type, id }: Author,
  people: Person[] | undefined,
  keys: Named[] | undefined,
) {
  if (type === "person") {
    if (!people) return "a person";
    return people.find((person) => person.id === id)?.name ?? "a person without access now";
  }
  if (!keys) return "a key";
  const key = keys.find((key) => key.id === id);
  return key ? `the key “${key.name}”` : "a deleted key";
}
