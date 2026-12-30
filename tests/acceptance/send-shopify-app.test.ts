// GitHub sends a version of the theme blocks, the pixel and the permissions to one Shopify app. The
// merchants get it only when the owner releases it. A false `shopify` command records what it gets.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ID = "0123456789abcdef0123456789abcdef";
/** From an older version of Primrow, so its permissions are old. */
const CONFIG = `client_id = "${ID}"
name = "Search for Shop One"
application_url = "https://search.example.org"
automatically_update_urls_on_dev = false

[access_scopes]
scopes = "read_products"
`;

function send(version: string, env: Record<string, string> = {}, exitCode = 0) {
  const folder = mkdtempSync(join(tmpdir(), "primrow-send-"));
  cpSync(join(ROOT, "scripts"), join(folder, "scripts"), { recursive: true });
  cpSync(join(ROOT, "shopify.app.toml"), join(folder, "shopify.app.toml"));
  const command = join(folder, "shopify");
  writeFileSync(
    command,
    `#!/bin/sh\nprintf '%s\\n' "$@" >"${folder}/received"\necho "a text of Shopify"\nexit ${exitCode}\n`,
  );
  chmodSync(command, 0o755);
  const { status, stdout, stderr } = spawnSync("scripts/send-shopify-app.sh", [version], {
    cwd: folder,
    encoding: "utf8",
    env: {
      PATH: `${folder}:${process.env.PATH}`,
      SHOPIFY_APP_CONFIG: CONFIG,
      GITHUB_RUN_NUMBER: "7",
      GITHUB_RUN_ATTEMPT: "2",
      ...env,
    },
  });
  const read = (file: string) =>
    existsSync(join(folder, file)) ? readFileSync(join(folder, file), "utf8") : undefined;
  return { status, text: stdout + stderr, read, received: read("received")?.trim().split("\n") };
}

it("makes a version that merchants do not get, and that names its code", () => {
  const { status, text, received } = send("v0.2.0");
  expect(status, text).toBe(0);
  expect(received).toContain("--no-release");
  expect(received).toContain("--no-input");
  // These would let a mistake remove a part of the app, and its data on the stores.
  expect(received).not.toContain("--allow-deletes");
  expect(received).not.toContain("--allow-updates");
  // Shopify refuses a name that it knows, and a person can send the same version again.
  expect(received?.[(received?.indexOf("--version") ?? 0) + 1]).toBe("v0.2.0-7.2");
  expect(received).toContain("https://github.com/umxr/primrow/tree/v0.2.0");
  expect(text).toContain("a text of Shopify");
});

it("keeps the app of the merchant, and brings the permissions of the version", () => {
  const { received, read } = send("v0.2.0");
  const file = `shopify.app.${received?.[(received?.indexOf("--config") ?? 0) + 1]}.toml`;
  const config = read(file);
  expect(config).toContain(`client_id = "${ID}"`);
  expect(config).toContain('name = "Search for Shop One"');
  expect(config).toContain('application_url = "https://search.example.org"');
  const [scopes = "none"] = /^scopes = .*$/m.exec(read("shopify.app.toml") ?? "") ?? [];
  expect(scopes).toContain("read_markets");
  expect(config).toContain(scopes);
});

it("hides the name and the address of the app in the public log of GitHub", () => {
  const { text } = send("v0.2.0", { GITHUB_ACTIONS: "true" });
  const lines = text.split("\n");
  const hidden = lines.filter((line) => line.startsWith("::add-mask::"));
  expect(hidden).toEqual([
    "::add-mask::Search for Shop One",
    "::add-mask::search.example.org",
    `::add-mask::${ID}`,
  ]);
  // GitHub hides only what comes after these lines.
  expect(lines.slice(0, 3)).toEqual(hidden);
  expect(send("v0.2.0").text).not.toContain("Shop One");
});

it.each([
  ["the tag of a package", "extensions-v0.2.0", {}],
  ["a branch", "main", {}],
  ["more text after the version", "v0.2.0;id", {}],
  ["no configuration", "v0.2.0", { SHOPIFY_APP_CONFIG: "" }],
  ["a configuration without an app", "v0.2.0", { SHOPIFY_APP_CONFIG: 'name = "Shop"' }],
])("sends nothing with %s", (_, version, env) => {
  const { status, received } = send(version, env);
  expect(status).toBe(1);
  expect(received).toBeUndefined();
});

it("fails when Shopify refuses the version", () => {
  expect(send("v0.2.0", {}, 1).status).toBe(1);
});

// Without it, Shopify CLI stops in a run without a person. With a new one, Shopify makes a new
// extension and deletes the old one from the stores.
it.each([
  ["storefront", "2fc592ed-4679-c16f-9432-33804def04d88165575c"],
  ["pixel", "8d6062a3-4b2a-f077-42c7-33311ceea49b6cef2e24"],
])("does not change the identity of the extension: %s", (folder, uid) => {
  const file = readFileSync(join(ROOT, "extensions", folder, "shopify.extension.toml"), "utf8");
  expect(/^uid = "(.*)"$/m.exec(file)?.[1]).toBe(uid);
});

it("knows the identity of each extension", () => {
  expect(globSync("extensions/*/shopify.extension.toml", { cwd: ROOT })).toHaveLength(2);
});
