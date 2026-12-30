// The packages that developers install from npm. A name or a version on npm cannot change later.
import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = join(ROOT, "scripts/pack-npm.sh");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const newFolder = () => mkdtempSync(join(tmpdir(), "primrow-npm-"));
const packages = globSync("packages/*/package.json", { cwd: ROOT }).map(dirname);

it.each(packages)("has the name of its folder in the scope @primrow: %s", (path) => {
  expect(read(join(ROOT, path, "package.json")).name).toBe(`@primrow/${basename(path)}`);
});

it("packs the SDK so that a developer can use it", async () => {
  const out = newFolder();
  const { version } = read(join(ROOT, "packages/sdk/package.json"));
  execFileSync(SCRIPT, [`sdk-v${version}`, out]);
  execFileSync("tar", ["-xzf", join(out, `primrow-sdk-${version}.tgz`), "-C", out]);

  const packed = read(join(out, "package/package.json"));
  expect(packed).toMatchObject({ name: "@primrow/sdk", version });
  // npm compares it with the repository that publishes.
  expect(packed.repository.url).toBe("git+https://github.com/umxr/primrow.git");
  expect(packed.dependencies).toBeUndefined();
  const { types, default: code } = packed.exports["."];
  expect(readFileSync(join(out, "package", types), "utf8")).toContain("createPrimrow");
  const sdk = await import(pathToFileURL(join(out, "package", code)).href);
  expect(sdk.createPrimrow).toBeTypeOf("function");
});

it.each([
  ["a version of Primrow", "v0.1.0", {}],
  ["a different version", "sdk-v0.1.1", {}],
  ["a version before a release", "sdk-v0.1.0-beta.1", {}],
  ["a folder outside of the packages", "../apps/sdk-v0.1.0", {}],
  ["an unknown package", "new-v0.1.0", {}],
  ["a private package", "sdk-v0.1.0", { private: true }],
  ["a different scope", "sdk-v0.1.0", { name: "@umxr/sdk" }],
])("does not pack %s", (_, tag, change) => {
  const root = newFolder();
  const out = join(root, "out");
  mkdirSync(join(root, "packages/sdk"), { recursive: true });
  const own = { name: "@primrow/sdk", version: "0.1.0", ...change };
  writeFileSync(join(root, "packages/sdk/package.json"), JSON.stringify(own));
  const { status, stderr } = spawnSync(SCRIPT, [tag, out], { cwd: root, encoding: "utf8" });
  expect(status).toBe(1);
  expect(stderr).toContain(tag);
  expect(globSync("**/*.tgz", { cwd: root })).toEqual([]);
});
