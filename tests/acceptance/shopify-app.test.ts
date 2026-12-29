// UMA-375: one command writes the configuration of the Shopify app of one merchant.
import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ID = "0123456789abcdef0123456789abcdef";
const FILE = "shopify.app.shop-one.toml";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "primrow-app-"));
  await cp(join(root, "shopify.app.toml"), join(folder, "shopify.app.toml"));
});
afterEach(() => rm(folder, { recursive: true }));

const run = (command: string, options: string[], cwd: string) =>
  new Promise<{ code: number; text: string }>((resolve) => {
    execFile(command, options, { cwd }, (error, out, errors) =>
      resolve({ code: error ? Number(error.code) : 0, text: out + errors }),
    );
  });
const make = (...options: string[]) =>
  run(process.execPath, [join(root, "scripts/shopify-app.ts"), ...options], folder);
const read = (file = FILE) => readFile(join(folder, file), "utf8");
/** All sections that Shopify must know, without the build section. */
const sections = (text: string) =>
  text.slice(text.indexOf("[access_scopes]"), text.indexOf("[build]"));

it("writes the configuration with the same permissions and webhooks", async () => {
  const { code, text } = await make("shop-one", ID, "https://search.example.org/");
  expect(code, text).toBe(0);
  expect(text).toContain("shop-one");

  const [app, development] = [await read(), await read("shopify.app.toml")];
  expect(app).toMatch(new RegExp(`^client_id = "${ID}"$`, "m"));
  expect(app).toMatch(/^application_url = "https:\/\/search\.example\.org"$/m);
  expect(app).toMatch(/^name = "Primrow"$/m);
  expect(app).toMatch(/^embedded = true$/m);
  // A test on a computer must not change the address of a live app.
  expect(app).toMatch(/^automatically_update_urls_on_dev = false$/m);
  expect(sections(app)).toBe(sections(development));
  expect(sections(app)).toContain("shop/redact");
  // Shopify refuses an app with theme blocks that does not tell which servers it uses.
  expect(app).toContain('[network_access]\nallowed_sources = [ "https://search.example.org" ]\n');
  const [, developmentId = "none"] = /^client_id = "(.*)"$/m.exec(development) ?? [];
  expect(app).not.toContain(developmentId);
});

it("brings the new permissions and webhooks of a new version, and keeps the values", async () => {
  await make("shop-one", ID, "https://search.example.org");
  await writeFile(join(folder, FILE), (await read()).replace('"Primrow"', '"Search for Shop One"'));
  // An app from before this version does not have the section.
  await writeFile(join(folder, FILE), (await read()).replace(/\[network_access\]\n.*\n/, ""));
  const development = await read("shopify.app.toml");
  await writeFile(
    join(folder, "shopify.app.toml"),
    development
      .replace("read_products,", "read_products,read_new_things,")
      .replace('"products/create",', '"products/create", "new_things/create",'),
  );
  // Both forms of the command update a file that is there.
  for (const values of [[], [ID, "https://search.example.org"]]) {
    const { code, text } = await make("shop-one", ...values);
    expect(code, text).toBe(0);
    const app = await read();
    expect(app).toContain("read_new_things");
    expect(app).toContain("new_things/create");
    expect(app).toContain(`client_id = "${ID}"`);
    expect(app).toContain('name = "Search for Shop One"');
    expect(app).toContain('application_url = "https://search.example.org"');
    expect(app).toContain("automatically_update_urls_on_dev = false");
    expect(app.match(/allowed_sources = \[ "https:\/\/search\.example\.org" \]/g)).toHaveLength(1);
  }
});

it("changes the address in each place", async () => {
  await make("shop-one", ID, "https://old.example.org");
  await make("shop-one", ID, "https://new.example.org:8443");
  const app = await read();
  expect(app).not.toContain("old.example.org");
  expect(app.match(/https:\/\/new\.example\.org:8443"/g)).toHaveLength(2);
});

it("keeps an app for tests on a computer, and other forms of TOML", async () => {
  await make("shop-one", ID, "https://search.example.org");
  const changed = (await read())
    .replace(
      /^automatically_update_urls_on_dev = false$/m,
      "automatically_update_urls_on_dev = true",
    )
    .replace(/^name = .*$/m, 'name="My tests"');
  await writeFile(join(folder, FILE), changed);
  expect((await make("shop-one")).code).toBe(0);
  const app = await read();
  expect(app).toMatch(/^automatically_update_urls_on_dev = true$/m);
  expect(app).toMatch(/^name = "My tests"$/m);
});

it.each([
  ["client ID", /^client_id = .*$/m, 'client_id = "x"'],
  ["address", /^application_url = .*$/m, 'application_url = "http://search.example.org"'],
  ["name", /^name = .*$/m, "name ="],
  ["name of only spaces", /^name = .*$/m, "name =  "],
])("refuses an update of a file with a wrong %s", async (_, line, wrong) => {
  await make("shop-one", ID, "https://search.example.org");
  const before = (await read()).replace(line, wrong);
  await writeFile(join(folder, FILE), before);
  expect((await make("shop-one")).code).not.toBe(0);
  expect(await read()).toBe(before);
});

it("does not give the file of one merchant to the app of another", async () => {
  await make("shop-one", ID, "https://search.example.org");
  const before = await read();
  const other = await make("shop-one", ID.replace("0", "f"), "https://search.example.org");
  expect(other.code).not.toBe(0);
  expect(other.text).toContain("different app");
  expect(await read()).toBe(before);
});

it.each([
  ["no name", []],
  ["a name that is a path", ["../shop", ID, "https://search.example.org"]],
  ["a new name without an ID", ["shop-one"]],
  ["a secret in the place of the ID", ["shop-one", `shpss_${ID}`, "https://search.example.org"]],
  ["an address without encryption", ["shop-one", ID, "http://search.example.org"]],
  ["an address with a path", ["shop-one", ID, "https://search.example.org/app"]],
  ["an address with a query", ["shop-one", ID, "https://search.example.org/?a=1"]],
  ["an address with a hash", ["shop-one", ID, "https://search.example.org/#a"]],
  ["a number address", ["shop-one", ID, "https://192.0.2.1"]],
  ["a long number address", ["shop-one", ID, "https://[2001:db8::1]"]],
  ["the address of this computer", ["shop-one", ID, "https://localhost"]],
  ["a name of this computer", ["shop-one", ID, "https://search.localhost"]],
  ["an address for many servers", ["shop-one", ID, "https://*.example.org"]],
  ["the address of a shop", ["shop-one", ID, "https://shop-one.myshopify.com"]],
  ["no address", ["shop-one", ID]],
  ["a name with other characters", ["My Shop", ID, "https://search.example.org"]],
  ["an ID that is too short", ["shop-one", ID.slice(1), "https://search.example.org"]],
])("refuses %s, and writes nothing", async (_, options) => {
  const { code, text } = await make(...options);
  expect(code).not.toBe(0);
  expect(text).toContain("Use: node scripts/shopify-app.ts");
  expect(text, "a secret does not come back").not.toContain("shpss_");
  expect(await readdir(folder)).toEqual(["shopify.app.toml"]);
});

it("tells where to run the command", async () => {
  await rm(join(folder, "shopify.app.toml"));
  const { code, text } = await make("shop-one", ID, "https://search.example.org");
  expect(code).not.toBe(0);
  expect(text).toContain("root folder");
  expect(text).not.toContain("node:fs");
});

it("does not let Git publish the name of a merchant", async () => {
  expect((await run("git", ["check-ignore", FILE], root)).text.trim()).toBe(FILE);
  // Without --no-index, Git says no for each file that it already has.
  const own = await run("git", ["check-ignore", "--no-index", "shopify.app.toml"], root);
  expect(own.code).toBe(1);
});
