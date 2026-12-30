// The release of the store server from GitHub Actions, with a false AWS and a false Docker. GitHub writes the
// commit that the owner approved into AWS, and the server gets it from there. It uses no AWS account.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const hasFlock = spawnSync("flock", ["--version"]).status === 0;
const path = (file: string) => fileURLToPath(new URL(`../../${file}`, import.meta.url));
const REQUEST = "/primrow-store/request";
const RESULT = "/primrow-store/result";
const seconds = () => Math.floor(Date.now() / 1000);

const place = mkdtempSync(join(tmpdir(), "primrow-store-release-"));
afterAll(() => rmSync(place, { recursive: true, force: true }));

function program(folder: string, name: string, lines: string) {
  mkdirSync(join(place, folder), { recursive: true });
  writeFileSync(join(place, folder, name), `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
}

function run(file: string, args: string[], cwd: string, env: Record<string, string>) {
  return new Promise<{ status: number; text: string }>((resolve) => {
    execFile(file, args, { cwd, env: { ...process.env, ...env } }, (error, stdout, stderr) =>
      resolve({ status: error ? Number(error.code) : 0, text: `${stdout}${stderr}`.trim() }),
    );
  });
}

describe("the server", () => {
  const origin = join(place, "origin");
  const clone = join(place, "server");
  const bin = join(place, "server-bin");
  const calls = join(place, "docker-calls");
  const parameters = new Map<string, string>();
  // What the server tells AWS, in its order.
  let told: string[] = [];
  let refuse = "";
  const requests: { target: string; authorization: string }[] = [];

  const aws = createServer(async (request, response) => {
    const body = JSON.parse(Buffer.concat(await request.toArray()).toString());
    const target = String(request.headers["x-amz-target"]);
    requests.push({ target, authorization: String(request.headers.authorization) });
    if (target === refuse) return response.writeHead(400).end("{}");
    if (target === "AmazonSSM.GetParameter") {
      const Value = parameters.get(body.Name);
      return response.end(
        JSON.stringify({ Parameter: { Name: body.Name, Type: "String", Value } }),
      );
    }
    if (target === "AmazonSSM.PutParameter" && body.Overwrite === true) {
      parameters.set(body.Name, body.Value);
      told.push(body.Value);
      return response.end("{}");
    }
    response.writeHead(400).end("{}");
  });

  const git = (folder: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", folder, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
      { encoding: "utf8" },
    ).trim();
  function publish(name: string) {
    writeFileSync(join(origin, "version"), name);
    git(origin, "add", "--all");
    git(origin, "commit", "--quiet", "--message", name);
    return git(origin, "rev-parse", "HEAD");
  }
  const version = () => git(clone, "rev-parse", "HEAD");
  const builds = () => readFileSync(calls, "utf8").split("compose build").length - 1;
  const ask = (commit: string, time = seconds()) => {
    const request = `${commit} ${time}`;
    parameters.set(REQUEST, request);
    return request;
  };
  const release = (env: Record<string, string> = {}) =>
    run(
      "sh",
      [
        "-c",
        'if [ -n "$LIMIT" ]; then trap "" XFSZ; ulimit -f "$LIMIT"; fi; if [ -n "$LOG" ]; then exec >>"$LOG" 2>&1; fi; exec scripts/server.sh release',
      ],
      clone,
      {
        PATH: `${bin}:${process.env.PATH}`,
        PRIMROW_COPIES: join(place, "copies"),
        CLOCK: "1200",
        ...env,
      },
    );

  let first = "";
  let second = "";
  let settings = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => aws.listen(0, "127.0.0.1", resolve));
    settings = [
      "COPIES_KEY=AKIATEST:secret",
      `RELEASES_URL=http://127.0.0.1:${(aws.address() as AddressInfo).port}/`,
      "RELEASES_NAME=primrow-store",
      "",
    ].join("\n");
    const stop = `pid=$PPID
while ps -o args= -p $pid | grep -q "server.sh release"; do script=$pid; pid=$(ps -o ppid= -p $pid); done
kill -TERM $script`;
    // The database has no second copy of the data, and each other command succeeds.
    program(
      "server-bin",
      "docker",
      `echo "$*" >>"${calls}"
case "$*" in
  *"count(*)"*) echo 0 ;;
  *"compose ps"*)
    if [ -n "$SIGNAL" ]; then ${stop}; fi ;;
  # The new version does not start.
  *"compose up"*) [ -z "$BAD_START" ] || ! grep -q "compose build" "${calls}" || exit 1 ;;
  *"compose build"*)
    [ -z "$DURING_BUILD" ] || sh -c "$DURING_BUILD" 9>&-
    [ -z "$BAD_BUILD" ] || { echo private-words; exit 1; } ;;
esac`,
    );
    program(
      "server-bin",
      "date",
      `if [ "$*" = "-u +%H%M" ]; then echo "$CLOCK"; else exec /bin/date "$@"; fi`,
    );
    program("server-bin", "sleep", "");
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    program(
      "server-bin",
      "git",
      `if [ "$1" = fetch ] && [ -n "$SIGNAL_CHECKS" ]; then ${stop}; fi; exec "${realGit}" "$@"`,
    );
  });
  afterAll(() => aws.close());

  beforeEach(() => {
    for (const folder of [origin, clone]) rmSync(folder, { recursive: true, force: true });
    mkdirSync(join(origin, "scripts"), { recursive: true });
    copyFileSync(path("scripts/server.sh"), join(origin, "scripts/server.sh"));
    writeFileSync(join(origin, ".gitignore"), ".env\n");
    git(origin, "init", "--quiet", "--initial-branch", "main");
    first = publish("first");
    git(place, "clone", "--quiet", origin, clone);
    git(clone, "checkout", "--quiet", "--detach");
    second = publish("second");
    writeFileSync(join(clone, ".env"), settings);
    writeFileSync(calls, "");
    parameters.clear();
    parameters.set(REQUEST, "none");
    told = [];
    refuse = "";
    requests.length = 0;
  });

  it("does nothing and is silent without a request", async () => {
    expect(await release()).toEqual({ status: 0, text: "" });
    expect(version()).toBe(first);
    expect(told).toEqual([]);
  });

  it("does not ask AWS when the server has no settings for it", async () => {
    writeFileSync(join(clone, ".env"), "");
    expect(await release()).toEqual({ status: 0, text: "" });
    expect(requests).toEqual([]);
  });

  it("updates to the approved commit, and not to a newer one", async () => {
    publish("third");
    const request = ask(second);
    expect((await release()).status).toBe(0);
    expect(version()).toBe(second);
    expect(told).toEqual([
      expect.stringMatching(new RegExp(`^${request} started`)),
      expect.stringMatching(new RegExp(`^${request} done`)),
    ]);
    // AWS refuses a request when a header is not in the signature.
    for (const { authorization } of requests) {
      expect(authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIATEST\//);
      expect(authorization).toMatch(/SignedHeaders=[^,]*x-amz-target/);
    }
  });

  it("does each request one time", async () => {
    ask(second);
    await release();
    told = [];
    expect(await release()).toEqual({ status: 0, text: "" });
    expect(told).toEqual([]);
    expect(builds()).toBe(1);
  });

  it("keeps its version when the new one is bad, and does not try it again", async () => {
    const request = ask(second);
    expect((await release({ BAD_BUILD: "yes" })).status).toBe(1);
    expect(version()).toBe(first);
    expect(told[1]).toMatch(new RegExp(`^${request} failed`));
    expect(await release()).toEqual({ status: 0, text: "" });
    expect(builds()).toBe(1);
  });

  it("has no false error in its log after a bad version", async () => {
    ask(second);
    const { text } = await release({ BAD_BUILD: "yes" });
    expect(text).toContain("Docker cannot build it.");
    expect(text).not.toContain("AWS does not know the result");
  });

  it("tries a failed version again after a new approval", async () => {
    ask(second, seconds() - 60);
    await release({ BAD_BUILD: "yes" });
    ask(second);
    expect((await release()).status).toBe(0);
    expect(version()).toBe(second);
  });

  // All people can read the log of GitHub.
  it("tells GitHub nothing from its own log", async () => {
    ask(second);
    await release({ BAD_BUILD: "yes" });
    expect(told.join("\n")).not.toContain("private-words");
  });

  it("has a good result when it already has the version", async () => {
    const request = ask(first);
    expect((await release()).status).toBe(0);
    expect(told.at(-1)).toMatch(new RegExp(`^${request} done`));
    expect(builds()).toBe(0);
  });

  const refused = async (env: Record<string, string> = {}) => {
    const before = version();
    expect((await release(env)).status).toBe(1);
    expect(version()).toBe(before);
    expect(builds()).toBe(0);
    expect(told).toEqual([expect.stringContaining(`${parameters.get(REQUEST)} failed`)]);
    told = [];
    expect(await release()).toEqual({ status: 0, text: "" });
  };

  // The server was away. The workflow already told the owner that the release failed.
  it("refuses an approval that is old", async () => {
    ask(second, seconds() - 11 * 60);
    await refused();
  });

  it("refuses an approval from the future, because its clock is then wrong", async () => {
    ask(second, seconds() + 5 * 60);
    await refused();
  });

  it("accepts an approval that waited for some minutes", async () => {
    ask(second, seconds() - 9 * 60);
    expect((await release()).status).toBe(0);
    expect(version()).toBe(second);
  });

  // macOS has no flock. A copy or an update by hand has the lock, and can change what the checks saw.
  it.skipIf(!hasFlock)(
    "does nothing while a different command runs, and examines all after it",
    async () => {
      const lock = spawn("flock", [join(clone, ".git/primrow-lock"), "cat"], {
        stdio: ["pipe", "ignore", "ignore"],
      });
      const free = () =>
        spawnSync("flock", ["--nonblock", join(clone, ".git/primrow-lock"), "true"]).status === 0;
      while (free()) await new Promise((resolve) => setTimeout(resolve, 20));
      ask(second);
      expect(await release()).toEqual({ status: 0, text: "" });
      expect(told).toEqual([]);

      // The update by hand gets a newer version, and then ends.
      const third = publish("third");
      git(clone, "fetch", "--quiet", "origin");
      git(clone, "checkout", "--quiet", "--detach", third);
      lock.stdin.end();
      await new Promise((resolve) => lock.on("exit", resolve));
      await refused();
      expect(version()).toBe(third);
    },
  );

  it.skipIf(!hasFlock)("keeps the lock during the update", async () => {
    ask(second);
    const lock = join(clone, ".git/primrow-lock");
    await release({
      DURING_BUILD: `flock --nonblock "${lock}" true && echo free >"${place}/lock" || echo taken >"${place}/lock"`,
    });
    expect(readFileSync(join(place, "lock"), "utf8").trim()).toBe("taken");
  });

  // An older version writes wrong data into a newer database.
  it("refuses an older version", async () => {
    git(clone, "fetch", "--quiet", "origin");
    git(clone, "checkout", "--quiet", "--detach", second);
    ask(first);
    await refused();
  });

  it("refuses a commit that is not in main", async () => {
    git(origin, "checkout", "--quiet", "-b", "other");
    ask(publish("not examined"));
    await refused();
  });

  it("refuses a commit that does not exist", async () => {
    ask("1".repeat(40));
    await refused();
  });

  it.each(["0300", "0400", "0429"])("refuses at %s, because Ubuntu can restart", async (CLOCK) => {
    ask(second);
    await refused({ CLOCK });
  });

  it.each(["0259", "0430", "0000"])("updates at %s", async (CLOCK) => {
    ask(second);
    expect((await release({ CLOCK })).status).toBe(0);
  });

  it("does not select the data after an update that did not end", async () => {
    const state = join(clone, ".git/primrow-update");
    writeFileSync(state, `${first}\n`);
    ask(second);
    await refused();
    expect(readFileSync(state, "utf8")).toBe(`${first}\n`);
  });

  it.each(["main", "v0.3.0 1", `${"a".repeat(40)}; reboot`, ""])(
    "ignores the text %j, which is no request",
    async (text) => {
      parameters.set(REQUEST, text);
      expect((await release()).status).toBe(0);
      expect(version()).toBe(first);
    },
  );

  // AWS possibly has the text although its answer was lost, and GitHub then reported the end of the release.
  it.each([
    ["the start", "1200", () => second],
    ["the refusal", "0400", () => second],
  ])("does not try again when it cannot tell AWS %s", async (_, CLOCK, commit) => {
    ask(commit());
    refuse = "AmazonSSM.PutParameter";
    expect((await release({ CLOCK })).status).toBe(1);
    refuse = "";
    expect(await release()).toEqual({ status: 0, text: "" });
    expect(version()).toBe(first);
    expect(builds()).toBe(0);
  });

  // Bash then sometimes gives the exit code 0.
  it("does not report a success when a signal stops the update", async () => {
    const request = ask(second);
    await release({ SIGNAL: "yes" });
    expect(told.at(-1)).toMatch(new RegExp(`^${request} failed: The update stopped in the middle`));
  });

  it.skipIf(!existsSync("/dev/full"))(
    "tells GitHub the failure when the disk of the log is full",
    async () => {
      const request = ask(second);
      await release({ LOG: "/dev/full" });
      expect(told.at(-1)).toMatch(new RegExp(`^${request} failed`));
    },
  );

  it("tells GitHub the failure when the disk of the log becomes full during the build", async () => {
    const request = ask(second);
    const LOG = join(place, "log");
    writeFileSync(LOG, "");
    // The shell limits the size of each file, so only the log becomes full.
    const DURING_BUILD = `head -c 2000000 /dev/zero >>"${LOG}"`;
    await release({ LOG, DURING_BUILD, BAD_START: "yes", LIMIT: "2000" });
    expect(told).toEqual([
      expect.stringMatching(new RegExp(`^${request} started`)),
      expect.stringMatching(new RegExp(`^${request} failed`)),
    ]);
  });

  it("tells GitHub the failure when a signal stops the checks before the update", async () => {
    const request = ask(second);
    await release({ SIGNAL_CHECKS: "yes" });
    expect(told).toEqual([expect.stringMatching(new RegExp(`^${request} failed`))]);
    expect(await release()).toEqual({ status: 0, text: "" });
    expect(version()).toBe(first);
    expect(builds()).toBe(0);
  });

  it("reports an error when AWS does not answer", async () => {
    refuse = "AmazonSSM.GetParameter";
    expect((await release()).status).toBe(1);
  });
});

describe("GitHub Actions", () => {
  const COMMIT = "3aeffec000000000000000000000000000000001";
  const bin = join(place, "github-bin");
  const request = join(place, "request");

  // The server answers with `answers`, one for each question. {} is the request.
  async function release(answers: string[], commit = COMMIT) {
    rmSync(request, { force: true });
    writeFileSync(join(place, "answers"), `${answers.join("\n")}\n`);
    program(
      "github-bin",
      "aws",
      `case "$*" in
  *put-parameter*"--name ${REQUEST}"*"--overwrite"*)
    while [ "$1" != --value ]; do shift; done
    echo "$2" >"${request}" ;;
  *get-parameter*"--name ${RESULT}"*)
    line="$(head -n 1 "${place}/answers")"
    if [ "$(wc -l <"${place}/answers")" -gt 1 ]; then
      tail -n +2 "${place}/answers" >"${place}/rest"; mv "${place}/rest" "${place}/answers"
    fi
    if [ "$line" = error ]; then echo "AccessDenied" >&2; exit 254; fi
    echo "$line" | sed "s/{}/$(cat "${request}")/" ;;
  *) echo "unknown: $*" >&2; exit 1 ;;
esac`,
    );
    // Each wait is one minute long, but needs no time.
    writeFileSync(join(place, "minutes"), "0");
    program(
      "github-bin",
      "sleep",
      `m="$(cat "${place}/minutes")"; echo $((m + 1)) >"${place}/minutes"`,
    );
    program(
      "github-bin",
      "date",
      `if [ "$*" = +%s ]; then echo $((1700000000 + 60 * $(cat "${place}/minutes"))); else exec /bin/date "$@"; fi`,
    );
    return run(path("infra/store/release.sh"), [commit], place, {
      PATH: `${bin}:${process.env.PATH}`,
    });
  }

  it("asks for the commit, and waits until the server has it", async () => {
    const old = `${COMMIT} 1600000000 failed An older release`;
    const { status, text } = await release([
      "none",
      old,
      "{} started",
      "{} started",
      "{} done It operates.",
    ]);
    expect(readFileSync(request, "utf8").trim()).toBe(`${COMMIT} 1700000000`);
    expect({ status, text }).toEqual({ status: 0, text: expect.stringContaining("It operates.") });
    expect(text).not.toContain("An older release");
  });

  it("fails with the reason of the server", async () => {
    const { status, text } = await release(["{} started", "{} failed It keeps its version."]);
    expect({ status, text }).toEqual({
      status: 1,
      text: expect.stringContaining("It keeps its version."),
    });
  });

  // The server possibly does the request already.
  it("continues to wait when AWS does not answer for a moment", async () => {
    const { status } = await release(["error", "{} started", "error", "{} done"]);
    expect(status).toBe(0);
  });

  it.each([
    ["never", ["error"]],
    ["only at first", ["none", "error"]],
  ])("does not tell that nothing starts when AWS answered %s", async (_, answers) => {
    const { status, text } = await release(answers);
    expect({ status, text }).toEqual({
      status: 1,
      text: expect.stringContaining("Look at the server"),
    });
    expect(text).not.toContain("did not start");
  });

  it("fails when the server does not see the request", async () => {
    const { status, text } = await release(["none"]);
    expect({ status, text }).toEqual({ status: 1, text: expect.stringContaining("did not start") });
    // The server refuses a request after 10 minutes. It then has 3 minutes for a slow AWS and a clock that is
    // some seconds wrong, so nothing starts after this text.
    expect(Number(readFileSync(join(place, "minutes"), "utf8"))).toBeGreaterThanOrEqual(13);
  });

  it("fails when the update has no end", async () => {
    const { status, text } = await release(["{} started"]);
    expect({ status, text }).toEqual({ status: 1, text: expect.stringContaining("did not end") });
    // The access to AWS ends after one hour.
    expect(Number(readFileSync(join(place, "minutes"), "utf8"))).toBeLessThan(60);
  });

  it("refuses a name that can change", async () => {
    expect((await release(["none"], "v0.3.0")).status).toBe(1);
    expect(existsSync(request)).toBe(false);
  });
});

describe("the workflow", () => {
  const workflow = () => readFileSync(path(".github/workflows/release-store.yaml"), "utf8");

  it("starts only by hand", () => {
    const start = workflow().slice(
      workflow().indexOf("\non:"),
      workflow().indexOf("\npermissions:"),
    );
    expect(start.match(/^ {2}\w+:/gm)).toEqual(["  workflow_dispatch:"]);
  });

  it("asks for the examined commit of a version in main", () => {
    const [examine = "", release = ""] = workflow().split("\n  release:\n");
    expect(examine).toMatch(/ref: refs\/tags\/\$\{\{ inputs\.version \}\}/);
    expect(examine).toContain("run: git merge-base --is-ancestor HEAD origin/main");
    expect(release).toMatch(/COMMIT: \$\{\{ needs\.examine\.outputs\.commit \}\}/);
    expect(release).toContain('./infra/store/release.sh "$COMMIT"');
  });

  it("gets access to AWS only in the environment that waits for the owner", () => {
    const [, ...jobs] = workflow().split(/^ {2}(?=\w+:$)/m);
    const withAccess = jobs.filter((job) => job.includes("id-token: write"));
    expect(withAccess).toHaveLength(1);
    expect(withAccess[0]).toMatch(/environment:\s+(name: )?store\b/);
  });
});
