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
  response.end(JSON.stringify({ time }));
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
async function check(main: string[] | undefined, own: string[]) {
  const folder = mkdtempSync(join(tmpdir(), "primrow-lockfile-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe" });
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(folder, "bunfig.toml"), "[install]\nminimumReleaseAge = 86400\n");
  if (main) writeFileSync(join(folder, "bun.lock"), lockfile(main));
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "start");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(folder, "bun.lock"), lockfile(own));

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
])("refuses %s, also when main has it", async (_, entry) => {
  const { status, output } = await check([entry], [entry]);
  expect(status).toBe(1);
  expect(output).toContain("a@");
});

it("refuses a version whose age it cannot find", async () => {
  expect((await check([], [npm("unknown@1.0.0")])).status).toBe(1);
  expect((await check([], [npm("a@9.9.9")])).status).toBe(1);
});
