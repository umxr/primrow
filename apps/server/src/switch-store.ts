// Stops Primrow for one store, or starts it again. See docs/self-hosting.md.
//   node apps/server/src/switch-store.ts stop <store ID>
//   node apps/server/src/switch-store.ts start <store ID>
// The exit code is 0 after the change, 1 when the server has no store with this ID, and 2 for a wrong
// command or a database without an answer.
import { setStopped } from "@primrow/core";
import { changeStore, fail } from "./operator.ts";

const [command, id, ...rest] = process.argv.slice(2);
if ((command !== "stop" && command !== "start") || !id || rest.length > 0) {
  fail('Use "stop" or "start", and the ID of one store', 2);
}

await changeStore(id, (database, store) => setStopped(database, store, command === "stop"));
console.log(
  command === "stop"
    ? `Primrow is stopped for the store ${id}. In some seconds, its theme shows its own products.`
    : `Primrow is started for the store ${id}. Its shoppers see the products of Primrow in some seconds.`,
);
