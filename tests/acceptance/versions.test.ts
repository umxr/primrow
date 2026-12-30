// A package that is not in the manifest gets no new versions, and nothing else tells it.
import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}/${path}`, "utf8");
const json = (path: string) => JSON.parse(read(path));

const versions: Record<string, string> = json(".release-please-manifest.json");
const workspace = globSync("{apps,packages,examples}/*/package.json", { cwd: ROOT }).map(dirname);
const all = [".", "extensions", ...workspace].sort();

it("has a version for Primrow, for the Shopify extensions and for each package", () => {
  expect(workspace.length).toBeGreaterThan(0);
  expect(Object.keys(versions).sort()).toEqual(all);
  expect(Object.keys(json("release-please-config.json").packages).sort()).toEqual(all);
});

it.each(all)("has the same version in the manifest and in %s", (path) => {
  const own =
    path === "extensions"
      ? read("extensions/version.txt").trim()
      : json(`${path}/package.json`).version;
  expect(own).toBe(versions[path]);
});

// release-please can lose a tag and still report success. The next versions are then wrong.
it("reports each version that has no tag", () => {
  const folder = mkdtempSync(join(tmpdir(), "primrow-tags-"));
  const write = (path: string, value: object) =>
    writeFileSync(join(folder, path), JSON.stringify(value));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder });
  const check = () => {
    const run = spawnSync(`${ROOT}/scripts/check-tags.sh`, { cwd: folder, encoding: "utf8" });
    return { status: run.status, missing: run.stdout.match(/\S*v\d+\.\d+\.\d+/g) ?? [] };
  };

  mkdirSync(join(folder, "packages/sdk"), { recursive: true });
  write("packages/sdk/package.json", { name: "@primrow/sdk" });
  write("release-please-config.json", { packages: { extensions: { component: "extensions" } } });
  write(".release-please-manifest.json", {
    ".": "0.2.0",
    extensions: "0.1.0",
    "packages/new": "0.0.0",
    "packages/sdk": "0.1.1",
  });
  git("init", "-q");
  git("remote", "add", "origin", folder);
  const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  git(...author, "commit", "-q", "--allow-empty", "-m", "chore: release main");
  for (const tag of ["v0.1.0", "sdk-v0.1.10", "extensions-v0.1.0"]) git("tag", tag);
  expect(check()).toEqual({ status: 1, missing: ["v0.2.0", "sdk-v0.1.1"] });

  git("tag", "v0.2.0");
  git("tag", "sdk-v0.1.1");
  expect(check()).toEqual({ status: 0, missing: [] });
});
