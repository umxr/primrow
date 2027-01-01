// Gives one store the maximums of a plan, or removes them. A store above them, or without them, keeps its
// search. See docs/self-hosting.md.
//   node apps/server/src/store-plan.ts set <store ID> <name> <products> <searches each month>
//   node apps/server/src/store-plan.ts remove <store ID>
// The exit code is 0 after the change, 1 when the server has no store with this ID, and 2 for a wrong
// command or a database without an answer.
import { type Plan, setPlan } from "@primrow/core";
import { changeStore, fail } from "./operator.ts";
import { isPlanName, MAX_OF_PLAN, readMaximum } from "./plan-limits.ts";

function readNumber(text: string): number {
  return (
    readMaximum(text) ??
    fail(`Write each maximum as a number from 1 to ${MAX_OF_PLAN}, without a comma or a point`, 2)
  );
}

function readPlan(command: string | undefined, values: string[]): Plan | undefined {
  const [name = "", products = "", searches = ""] = values;
  if (command === "remove" && values.length === 0) return undefined;
  if (command !== "set" || values.length !== 3) {
    fail('Use "set" with a store ID, a name, the products and the searches, or "remove"', 2);
  }
  if (!isPlanName(name))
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
