// A package that is not in the manifest gets no new versions, and nothing else tells it.
import { globSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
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
