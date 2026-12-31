// `bun run --filter @primrow/sdk types` writes the types of the API into the package.
import { readFile, writeFile } from "node:fs/promises";
import openapiTypes, { astToString } from "openapi-typescript";
import { createApp } from "../../../apps/server/src/app.ts";

export const FILE = new URL("../src/schema.ts", import.meta.url);

/** The server describes its routes without a database, because no request needs one here. */
export async function createTypes(): Promise<string> {
  const app = createApp({ checks: {}, api: {} as never });
  const description = await (await app.request("/openapi.json")).text();
  const types = astToString(await openapiTypes(description, { alphabetize: true }));
  return `// The command "bun run --filter @primrow/sdk types" made this file from /openapi.json.\n\n${types}`;
}

export const readTypes = () => readFile(FILE, "utf8");

if (import.meta.main) await writeFile(FILE, await createTypes());
