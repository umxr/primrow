// `bun install --frozen-lockfile` installs each package that bun.lock names. It examines neither the
// age of a version nor its address, so a pull request could bring a package that we do not want.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

type Entry = [spec: string, address: unknown, about: unknown, hash: unknown];
type Version = { dist?: { integrity?: string } };
type Answer = { time?: Record<string, string>; versions?: Record<string, Version> };

const VERSION = /^(@[^/@]+\/)?[^/@]+@\d+\.\d+\.\d+[\w.+-]*$/;
const OWN_PACKAGE = /^(@[^/@]+\/)?[^/@]+@workspace:[\w./-]+$/;

/** The packages of a lock file. It is JSON with commas after the last items. */
function packagesIn(lockfile: string): Entry[] {
  // For a name that occurs two times, Bun reads the first object and JSON.parse the last one. A
  // backslash can hide such a name, and Bun writes none.
  if (lockfile.split(/"packages"\s*:/).length !== 2 || lockfile.includes("\\")) {
    throw new Error("bun.lock must have one list of packages and no backslash");
  }
  const { packages } = JSON.parse(lockfile.replace(/,(?=\s*[}\]])/g, ""));
  return (Object.values(packages) as Entry[]).filter(([spec]) => !OWN_PACKAGE.test(spec));
}

/** The lock file of `main`, or nothing when `main` has none. The caller gets `origin/main` first. */
function lockfileOfMain(): string | undefined {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 1e8 });
  if (!git("ls-tree", "--name-only", "origin/main", "bun.lock")) return;
  return git("show", "origin/main:bun.lock");
}

const minimumAge = Number(
  /^minimumReleaseAge = (\d+)$/m.exec(readFileSync("bunfig.toml", "utf8"))?.[1],
);
if (!minimumAge) throw new Error("bunfig.toml has no minimumReleaseAge");
const registry = process.env.npm_config_registry ?? "https://registry.npmjs.org/";

/** The fault of a version that is too new, or that the registry does not know with this hash. */
async function registryFault([spec, , , hash]: Entry): Promise<string | undefined> {
  const at = spec.lastIndexOf("@");
  const version = spec.slice(at + 1);
  const response = await fetch(new URL(spec.slice(0, at).replace("/", "%2f"), registry));
  if (!response.ok) return `${spec}: the registry answers with ${response.status}`;
  const { time, versions } = (await response.json()) as Answer;
  if (versions?.[version]?.dist?.integrity !== hash)
    return `${spec}: the registry has a different hash`;
  const age = (Date.now() - Date.parse(time?.[version] ?? "")) / 1000;
  // A comparison with NaN is false, so a version without a date is a fault.
  if (!(age >= minimumAge))
    return `${spec}: it is newer than ${minimumAge} seconds, or has no date`;
}

const entries = packagesIn(readFileSync("bun.lock", "utf8"));
const faults = entries
  .filter(([spec, address, , hash]) => {
    return !VERSION.test(spec) || address !== "" || !String(hash).startsWith("sha512-");
  })
  .map(([spec]) => `${spec}: it does not come from the npm registry with a hash`);

if (faults.length === 0) {
  const key = ([spec, , , hash]: Entry) => `${spec} ${hash}`;
  const known = new Set(packagesIn(lockfileOfMain() ?? '{"packages":{}}').map(key));
  const added = [...new Map(entries.map((entry) => [key(entry), entry]))]
    .filter(([name]) => !known.has(name))
    .map(([, entry]) => entry);
  // In groups, because the first lock file has hundreds of packages.
  for (let start = 0; start < added.length; start += 20) {
    const results = await Promise.all(added.slice(start, start + 20).map(registryFault));
    faults.push(...results.filter((fault) => fault !== undefined));
  }
  console.log(`${entries.length} packages, ${added.length} new versions`);
}
if (faults.length > 0) {
  console.error(`bun.lock has packages that we do not accept:\n${faults.join("\n")}`);
  process.exit(1);
}
