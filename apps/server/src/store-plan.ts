// Gives one store the maximums of a plan, or removes them. They stop nothing. See docs/self-hosting.md.
//   node apps/server/src/store-plan.ts set <store ID> <name> <products> <searches each month>
//   node apps/server/src/store-plan.ts remove <store ID>
// The exit code is 0 after the change, 1 when the server has no store with this ID, and 2 for a wrong
// command or a database without an answer.
import { type Plan, setPlan } from "@primrow/core";
import { changeStore, fail } from "./operator.ts";

/** The largest number of the database. */
const MAX = 2 ** 31 - 1;
/** The name is in a sentence of the app and in the table of the operator. */
const NAME = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} ._+-]{0,38}[\p{L}\p{M}\p{N}+])?$/u;

function readNumber(text: string): number {
  const number = /^\d+$/.test(text) ? Number(text) : 0;
  if (number < 1 || number > MAX) {
    fail(`Write each maximum as a number from 1 to ${MAX}, without a comma or a point`, 2);
  }
  return number;
}

function readPlan(command: string | undefined, values: string[]): Plan | undefined {
  const [name = "", products = "", searches = ""] = values;
  if (command === "remove" && values.length === 0) return undefined;
  if (command !== "set" || values.length !== 3) {
    fail('Use "set" with a store ID, a name, the products and the searches, or "remove"', 2);
  }
  if (!NAME.test(name))
    fail("Use a name of 40 characters at most: letters, numbers, spaces, and . _ + -", 2);
  return { name, maxProducts: readNumber(products), maxSearches: readNumber(searches) };
}

const [command, id, ...values] = process.argv.slice(2);
const plan = readPlan(command, values);
if (!id) fail("Write the ID of one store", 2);

await changeStore(id, (database, store) => setPlan(database, store, plan));
console.log(
  plan
    ? `The store ${id} has the plan ${plan.name}, for ${plan.maxProducts} products and ${plan.maxSearches} searches each month. Its search does not stop above it.`
    : `The store ${id} has no plan, and thus no maximum.`,
);
