// A bad version of a package is usually found on its first day. `bun install --frozen-lockfile`
// does not examine the age or the address of a package, so CI does it before a merge.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../scripts/check-lockfile.ts", import.meta.url));
const HASH = "sha512-imSwulOeDQodRy/olQmVEo2PiY6ntjkZ9eiGdw6lMYylh==";
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const asked: string[] = [];
const registry = createServer((request, response) => {
  asked.push(decodeURIComponent(request.url ?? ""));
  const time = { "1.0.0": ago(1000), "1.0.1": ago(25), "1.0.2": ago(1) };
  response.statusCode = request.url === "/unknown" ? 404 : 200;
  const version = { dist: { integrity: HASH } };
  const versions = { "1.0.0": version, "1.0.1": version, "1.0.2": version };
  response.end(JSON.stringify({ time, versions }));
});
beforeAll(() => new Promise<void>((done) => void registry.listen(0, "127.0.0.1", done)));
afterAll(() => void registry.close());

const npm = (spec: string) => `["${spec}", "", { "os": ["linux", ], }, "${HASH}"]`;
const lockfile = (entries: string[]) => `{
  "lockfileVersion": 3,
  "packages": {
${entries.map((entry, index) => `    "package-${index}": ${entry},\n`).join("\n")}  }
}
`;

/** Runs the check in a clone. `main` has the first lock file, and the working folder the second. */
async function check(main: string[] | undefined, own: string[], start = "") {
  const folder = mkdtempSync(join(tmpdir(), "primrow-lockfile-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe" });
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(folder, "bunfig.toml"), "[install]\nminimumReleaseAge = 86400\n");
  if (main) writeFileSync(join(folder, "bun.lock"), lockfile(main));
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "start");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(folder, "bun.lock"), lockfile(own).replace("{", `{ ${start}`));

  asked.length = 0;
  const { port } = registry.address() as AddressInfo;
  const env = { ...process.env, npm_config_registry: `http://127.0.0.1:${port}/` };
  const child = spawn("bun", [SCRIPT], { cwd: folder, env });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (output += part));
  const status = await new Promise((done) => child.on("close", done));
  return { status, output, asked: [...asked] };
}

it("accepts new versions that are one day old, and our own packages", async () => {
  const own = [
    npm("old@1.0.0"),
    npm("@scope/new@1.0.1"),
    '["@primrow/core@workspace:packages/core"]',
  ];
  const result = await check([npm("old@1.0.0")], own);
  expect(result).toMatchObject({ status: 0, asked: ["/@scope/new"] });
});

it("refuses a version that is one hour old", async () => {
  const { status, output } = await check([npm("a@1.0.0")], [npm("a@1.0.2")]);
  expect(status).toBe(1);
  expect(output).toContain("a@1.0.2");
});

it("examines all versions when main has no lock file", async () => {
  const { status, output } = await check(undefined, [npm("a@1.0.0"), npm("b@1.0.2")]);
  expect(status).toBe(1);
  expect(output).toContain("b@1.0.2");
  expect(output).not.toContain("a@1.0.0");
});

it.each([
  ["a file at an address", `["a@https://example.com/a.tgz", {}, "${HASH}"]`],
  ["a Git repository", '["a@github:someone/a#abc123", {}, "someone-a-abc123"]'],
  ["a different registry", `["a@1.0.0", "https://example.com/a/-/a-1.0.0.tgz", {}, "${HASH}"]`],
  ["a package without a hash", '["a@1.0.0", "", {}, ""]'],
  ["a Git repository that looks like a version", `["a@github:someone/a", "", {}, "${HASH}"]`],
  [
    "an address that looks like our own package",
    '["a@http://localhost/a.tgz?x=@workspace:", {}, ""]',
  ],
])("refuses %s, also when main has it", async (_, entry) => {
  const { status, output } = await check([entry], [entry]);
  expect(status).toBe(1);
  expect(output).toContain("a@");
});

it.each(["unknown@1.0.0", "a@9.9.9"])("refuses a version without an age: %s", async (spec) => {
  const { status, output } = await check([], [npm(spec)]);
  expect(status).toBe(1);
  expect(output).toContain(spec);
});

it("refuses a different hash for a version that main has", async () => {
  const other = `["a@1.0.0", "", {}, "sha512-${"A".repeat(86)}=="]`;
  const { status, output } = await check([npm("a@1.0.0")], [other]);
  expect(status).toBe(1);
  expect(output).toContain("a@1.0.0");
});

// Bun reads the first object with this name, and JSON.parse the last one.
it.each(['"packages"', '"p\\u0061ckages"'])(
  "refuses a second list of packages: %s",
  async (name) => {
    const hidden = `["a@https://example.com/a.tgz", {}, "${HASH}"]`;
    const { status, output } = await check([], [npm("a@1.0.0")], `${name}: { "a": ${hidden} },`);
    expect(status).toBe(1);
    expect(output).toContain("bun.lock");
  },
);
