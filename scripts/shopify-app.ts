// Writes the configuration of the Shopify app of one merchant, from the one of the development app. Use
// it in the root folder. See docs/shopify.md.
//   node scripts/shopify-app.ts <name> <client ID> <address>   Write a new file
//   node scripts/shopify-app.ts <name>                         Bring the new permissions and webhooks
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const SOURCE = "shopify.app.toml";
const USE = "Use: node scripts/shopify-app.ts <name> <client ID> <https address of the server>";

function stop(reason: string): never {
  console.error(`${reason}\n${USE}`);
  process.exit(1);
}

/** Each of these keys is one time in the file, at the start of a line. */
const lineOf = (key: string) => new RegExp(`^${key} = (.*)$`, "m");
const read = (text: string, key: string) =>
  lineOf(key).exec(text)?.[1] ?? stop(`The file has no ${key}`);

function originOf(address: string): string {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (url?.protocol !== "https:" || url.href !== `${url.origin}/`) {
    stop("The address must start with https:// and have no path");
  }
  return url.origin;
}

const [name = "", id, address, ...rest] = process.argv.slice(2);
if (!/^[a-z\d][a-z\d-]*$/.test(name)) stop("The name can have small letters, numbers and hyphens");
if (rest.length > 0) stop("There are too many values");
const file = `shopify.app.${name}.toml`;
const old = existsSync(file) ? readFileSync(file, "utf8") : undefined;

if (id === undefined && !old) stop(`${file} does not exist, so the client ID is necessary`);
// The secret of the app is next to its ID in the Dev Dashboard, so this does not repeat the value.
if (id !== undefined && !/^[\da-f]{32}$/.test(id)) stop("This is not a client ID");
if (id !== undefined && address === undefined) stop("The address of the server is necessary");
if (id !== undefined && old && read(old, "client_id") !== JSON.stringify(id)) {
  stop(`${file} is for a different app`);
}

const values = {
  client_id: id === undefined ? read(old ?? "", "client_id") : JSON.stringify(id),
  name: old ? read(old, "name") : '"Primrow"',
  application_url:
    address === undefined ? read(old ?? "", "application_url") : JSON.stringify(originOf(address)),
  // `shopify app dev` must not change the address of an app that a merchant uses.
  automatically_update_urls_on_dev: "false",
};
let text = readFileSync(SOURCE, "utf8").replace(
  /^(#.*\n)+/,
  "# scripts/shopify-app.ts writes this file. You can change only the name of the app here.\n",
);
for (const [key, value] of Object.entries(values)) {
  read(text, key);
  text = text.replace(lineOf(key), () => `${key} = ${value}`);
}
writeFileSync(file, text);
console.log(`${file} is ready. Next: shopify app deploy --config ${name}`);
