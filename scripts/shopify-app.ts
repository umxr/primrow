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
const lineOf = (key: string) => new RegExp(`^${key}[ \\t]*=[ \\t]*(\\S.*)$`, "m");
const read = (text: string, key: string) =>
  lineOf(key).exec(text)?.[1] ?? stop(`The file has no ${key}`);
const readText = (text: string, key: string) =>
  /^"([^"\\]*)"/.exec(read(text, key))?.[1] ?? stop(`The ${key} in the file is not a text`);

function originOf(address: string): string {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (url?.protocol !== "https:" || url.href !== `${url.origin}/`) {
    stop("The address must start with https:// and have no path");
  }
  // Shopify refuses these addresses in `allowed_sources`.
  const isDomain = /^[a-z\d.-]+\.[a-z][a-z\d-]*$/.test(url.hostname);
  if (!isDomain || /\.(localhost|myshopify\.com)$/.test(url.hostname)) {
    stop("The address must have the domain name of your server");
  }
  return url.origin;
}

const [name = "", id, address, ...rest] = process.argv.slice(2);
if (!/^[a-z\d][a-z\d-]*$/.test(name)) stop("The name can have small letters, numbers and hyphens");
if (rest.length > 0) stop("There are too many values");
const file = `shopify.app.${name}.toml`;
const old = existsSync(file) ? readFileSync(file, "utf8") : undefined;

if (!existsSync(SOURCE)) stop("Use this command in the root folder of Primrow");
if (id === undefined && !old) stop(`${file} does not exist, so the client ID is necessary`);
if (id !== undefined && address === undefined) stop("The address of the server is necessary");
const clientId = id ?? readText(old ?? "", "client_id");
// The secret of the app is next to its ID in the Dev Dashboard, so this does not repeat the value.
if (!/^[\da-f]{32}$/.test(clientId)) stop("This is not a client ID");
if (old && readText(old, "client_id") !== clientId) stop(`${file} is for a different app`);
const origin = JSON.stringify(originOf(address ?? readText(old ?? "", "application_url")));

const values = {
  client_id: JSON.stringify(clientId),
  name: old ? read(old, "name") : '"Primrow"',
  application_url: origin,
  // `shopify app dev` must not change the address of an app that a merchant uses.
  automatically_update_urls_on_dev: old ? read(old, "automatically_update_urls_on_dev") : "false",
};
let text = readFileSync(SOURCE, "utf8").replace(
  /^(#.*\n)+/,
  `# scripts/shopify-app.ts writes this file. It keeps your values of only these keys:
# name, automatically_update_urls_on_dev
`,
);
for (const [key, value] of Object.entries(values)) {
  read(text, key);
  text = text.replace(lineOf(key), () => `${key} = ${value}`);
}
// The theme blocks send the searches to this address. Shopify refuses an app that does not tell it:
// https://shopify.dev/docs/apps/build/security/storefront/declare-network-access
text = text.replace(
  /^\[access_scopes\]$/m,
  () => `[network_access]\nallowed_sources = [ ${origin} ]\n\n[access_scopes]`,
);
writeFileSync(file, text);
console.log(`${file} is ready. Next: shopify app deploy --config ${name}`);
