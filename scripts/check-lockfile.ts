// `bun install --frozen-lockfile` installs each package that bun.lock names. It examines neither the
// age of a version nor its address, so a pull request could bring a package that we do not want.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

type Entry = [spec: string, ...rest: unknown[]];

/** The packages of a lock file. It is JSON with commas after the last items. */
function packagesIn(lockfile: string): Entry[] {
  const { packages } = JSON.parse(lockfile.replace(/,(?=\s*[}\]])/g, ""));
  return (Object.values(packages) as Entry[]).filter(([spec]) => !spec.includes("@workspace:"));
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

/** The fault of a version that is too new, or whose age the registry does not tell. */
async function ageFault(spec: string): Promise<string | undefined> {
  const at = spec.lastIndexOf("@");
  const response = await fetch(new URL(spec.slice(0, at).replace("/", "%2f"), registry));
  if (!response.ok) return `${spec}: the registry answers with ${response.status}`;
  const { time } = (await response.json()) as { time?: Record<string, string> };
  const age = (Date.now() - Date.parse(time?.[spec.slice(at + 1)] ?? "")) / 1000;
  // A comparison with NaN is false, so a version without a date is a fault.
  if (!(age >= minimumAge))
    return `${spec}: it is newer than ${minimumAge} seconds, or has no date`;
}

const entries = packagesIn(readFileSync("bun.lock", "utf8"));
const faults = entries
  .filter(([spec, address, , hash]) => {
    const isVersion = /^(@[^/@]+\/)?[^/@]+@\d+\.\d+\.\d+[\w.+-]*$/.test(spec);
    return !isVersion || address !== "" || !String(hash).startsWith("sha512-");
  })
  .map(([spec]) => `${spec}: it does not come from the npm registry with a hash`);

if (faults.length === 0) {
  const known = new Set(packagesIn(lockfileOfMain() ?? '{"packages":{}}').map(([spec]) => spec));
  const added = [...new Set(entries.map(([spec]) => spec))].filter((spec) => !known.has(spec));
  // In groups, because the first lock file has hundreds of packages.
  for (let start = 0; start < added.length; start += 20) {
    const results = await Promise.all(added.slice(start, start + 20).map(ageFault));
    faults.push(...results.filter((fault) => fault !== undefined));
  }
  console.log(`${entries.length} packages, ${added.length} new versions`);
}
if (faults.length > 0) {
  console.error(`bun.lock has packages that we do not accept:\n${faults.join("\n")}`);
  process.exit(1);
}
