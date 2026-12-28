// The rules for a commit that need no judgment. A hook also stops an agent that did not read the rules.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

const HOOKS = fileURLToPath(new URL("../../.githooks", import.meta.url));
const TEST = "tests/acceptance/api.test.ts";
const CODE = "apps/server/src/main.ts";
const ALL_CODE = [
  CODE,
  "packages/a.ts",
  "extensions/a.ts",
  "examples/a.ts",
  "infra/a.tf",
  "scripts/a.sh",
];
const PSTACK = ".claude/skills/pstack/README.md";

let folder: string;
const git = (...args: string[]) => {
  // A hook of Git can run these tests, and its variables name a different repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  const settings = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  return promisify(execFile)("git", [...settings, ...args], { cwd: folder, env });
};
async function write(...paths: string[]) {
  for (const path of paths) {
    await mkdir(join(folder, dirname(path)), { recursive: true });
    await writeFile(join(folder, path), `${Math.random()}`);
  }
  await git("add", "--all");
}
const commit = () => git("commit", "--message", "test");

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "primrow-hooks-"));
  await git("init", "--initial-branch=main");
  await git("config", "core.hooksPath", HOOKS);
  await git("commit", "--allow-empty", "--message", "first");
});
afterEach(() => rm(folder, { recursive: true }));

it.each(ALL_CODE)("refuses a test of the definition of done together with %s", async (code) => {
  await write(TEST, code);
  await expect(commit()).rejects.toThrow("Commit the files in tests/acceptance/ first");
  await git("rm", "--cached", code);
  await commit();
  await git("add", "--all");
  await commit();
});

it("refuses a change of pstack, but accepts a new version from the script", async () => {
  await write(PSTACK);
  await expect(commit()).rejects.toThrow("scripts/update-pstack.sh");
  await write(".claude/pstack-version");
  await commit();
});

it("accepts a merge that has tests and code", async () => {
  await git("switch", "--create", "other");
  await write(TEST);
  await commit();
  await write(CODE);
  await commit();
  await git("switch", "main");
  await write("README.md");
  await commit();
  await git("merge", "--no-commit", "other");
  await commit();
});

// GitHub puts the tests and the code of a pull request in one commit. To take it back is often urgent.
it("accepts a revert and a copy of a commit that has tests and code", async () => {
  await git("switch", "--create", "other");
  await write(TEST);
  await commit();
  await write(CODE);
  await commit();
  await git("switch", "main");
  await git("merge", "--squash", "other");
  await commit();

  await git("revert", "--no-commit", "HEAD");
  await commit();

  await write(CODE);
  await commit();
  await expect(git("cherry-pick", "HEAD~2")).rejects.toThrow("conflict");
  await write(CODE);
  await git("-c", "core.editor=true", "cherry-pick", "--continue");
});
