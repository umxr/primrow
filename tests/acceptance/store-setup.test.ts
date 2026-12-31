// The owner makes the server for stores with one command, and gives it the Shopify app of each merchant with
// a second one. All parts of AWS are false here, so these tests use no AWS account.
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const source = (file: string) => fileURLToPath(new URL(`../../${file}`, import.meta.url));
const PLACE = "/primrow-store/app";
const APP = `${"a1".repeat(16)}:shpss_${"b2".repeat(16)}`;
const OTHER = `${"c3".repeat(16)}:shpss_${"d4".repeat(16)}`;
const SECRETS = /shpss_|b2b2|d4d4/;

const place = mkdtempSync(join(tmpdir(), "primrow-store-setup-"));
afterAll(() => rmSync(place, { recursive: true, force: true }));

function program(folder: string, name: string, lines: string) {
  mkdirSync(join(place, folder), { recursive: true });
  writeFileSync(join(place, folder, name), `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
}
const git = (folder: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
    { encoding: "utf8" },
  ).trim();
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");

function run(file: string, args: string[], cwd: string, env: Record<string, string>, typed = "") {
  return new Promise<{ status: number | null; text: string }>((resolve) => {
    const child = spawn(file, args, { cwd, env: { ...process.env, ...env } });
    let text = "";
    child.stdout.on("data", (part) => (text += part));
    child.stderr.on("data", (part) => (text += part));
    // A command that stops early does not read what the person types.
    child.stdin.on("error", () => {});
    child.stdin.end(typed);
    child.on("close", (status) => resolve({ status, text: text.trim() }));
  });
}

describe("the server", () => {
  const folder = join(place, "server");
  const calls = join(place, "docker-calls");
  const words = join(place, "curl-words");
  const envFile = join(folder, ".env");
  // Each message has its own name. The server must delete only the ones that it took.
  const messages = new Map<string, string>();
  let names = 0;
  const send = (app: string) => {
    names += 1;
    const name = `${PLACE}/${names.toString(16).padStart(16, "0")}`;
    messages.set(name, app);
    return name;
  };
  let during = () => {};
  // Each second answer ends in the middle of the first secret.
  let isUnstable = false;
  let isCut = false;
  let refuse = "";
  let targets: string[] = [];
  let settings = "";

  const aws = createServer(async (request, response) => {
    if (request.url === "/during") {
      during();
      return response.end();
    }
    const body = JSON.parse(Buffer.concat(await request.toArray()).toString());
    const target = String(request.headers["x-amz-target"]).replace("AmazonSSM.", "");
    targets.push(target);
    if (target === refuse) return response.writeHead(400).end("{}");
    if (target === "GetParametersByPath" && body.WithDecryption === true && body.Path === PLACE) {
      const answer = JSON.stringify({
        Parameters: [...messages].map(([Name, Value]) => ({
          ARN: `arn:aws:ssm:eu-west-2:123456789012:parameter${Name}`,
          DataType: "text",
          LastModifiedDate: 1798700000.123,
          Name,
          Type: "SecureString",
          Value,
          Version: 1,
        })),
      });
      isCut = isUnstable && !isCut;
      if (!isCut) return response.end(answer);
      response.writeHead(200, { "content-length": answer.length });
      return response.write(answer.slice(0, answer.indexOf("shpss_") + 9), () =>
        response.socket?.end(),
      );
    }
    if (target === "DeleteParameter" && messages.delete(body.Name)) return response.end("{}");
    response.writeHead(400).end("{}");
  });

  const take = (env: Record<string, string> = {}) =>
    run("scripts/server.sh", ["app"], folder, {
      PATH: `${join(place, "server-bin")}:${process.env.PATH}`,
      HEALTH: "healthy",
      ...env,
    });
  const setting = (name: string) =>
    read(envFile)
      .split("\n")
      .findLast((line) => line.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  const filesWithSecrets = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
      (file) => statSync(join(folder, file)).isFile() && SECRETS.test(read(join(folder, file))),
    );
  const starts = () => read(calls).split("compose up").length - 1;

  beforeAll(async () => {
    await new Promise<void>((resolve) => aws.listen(0, "127.0.0.1", resolve));
    settings = [
      "PRIMROW_DOMAIN=app.example.com",
      "COPIES_KEY=AKIATEST:secret",
      `RELEASES_URL=http://127.0.0.1:${(aws.address() as AddressInfo).port}/`,
      "RELEASES_NAME=primrow-store",
      "",
    ].join("\n");
    const curl = execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
    program(
      "server-bin",
      "docker",
      `echo "$*" >>"${calls}"
case "$*" in
  *"compose ps"*"{{.Health}}"*server) echo "$HEALTH" ;;
  *"compose up"*)
    cat >/dev/null
    if [ -n "$NO_DOCKER" ]; then exit 1; fi
    if [ -n "$DURING" ]; then "${curl}" --silent "$(sed -n s/^RELEASES_URL=//p .env)during"; fi
    if [ -n "$POWER_CUT" ]; then kill -KILL "$PPID"; fi
    if [ -n "$BAD_APP" ] && grep -q "$BAD_APP" .env; then exit 1; fi ;;
esac`,
    );
    program(
      "server-bin",
      "sync",
      `echo "sync $* ($(ls .git/primrow-app | xargs))" >>"${words}"; [ -z "$BAD_DISK" ]`,
    );
    // After a stop of the computer, nobody deletes a temporary file with a secret.
    program("server-bin", "mktemp", "exit 1");
    program("server-bin", "sleep", "");
    program("server-bin", "curl", `echo "$*" >>"${words}"\nexec "${curl}" "$@"`);
  });
  afterAll(() => aws.close());

  beforeEach(() => {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(join(folder, "scripts"), { recursive: true });
    copyFileSync(source("scripts/server.sh"), join(folder, "scripts/server.sh"));
    git(folder, "init", "--quiet");
    writeFileSync(envFile, settings, { mode: 0o600 });
    for (const file of [calls, words]) writeFileSync(file, "");
    messages.clear();
    during = () => {};
    isUnstable = false;
    isCut = false;
    refuse = "";
    targets = [];
  });

  it("changes nothing and is silent when no app waits", async () => {
    expect(await take()).toEqual({ status: 0, text: "" });
    expect(read(envFile)).toBe(settings);
    expect(starts()).toBe(0);
  });

  it("does not ask AWS when the server has no settings for it", async () => {
    writeFileSync(envFile, "");
    expect(await take()).toEqual({ status: 0, text: "" });
    expect(targets).toEqual([]);
  });

  // The first start of a new server still runs, and two starts at the same time disturb each other.
  it.each(["", "starting", "unhealthy"])("waits while Primrow is %j", async (HEALTH) => {
    send(APP);
    expect(await take({ HEALTH })).toEqual({ status: 0, text: "" });
    expect(messages.size).toBe(1);
    expect(read(envFile)).toBe(settings);
  });

  it("takes the first app, makes the key, starts again and deletes the message", async () => {
    send(APP);
    const { status, text } = await take();
    expect(status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
    expect(Buffer.from(setting("ENCRYPTION_KEY") ?? "", "base64")).toHaveLength(32);
    expect(read(envFile)).toContain(settings);
    expect(starts()).toBe(1);
    expect(messages.size).toBe(0);
    expect(text).toContain("a1a1");
    // Other people can read the log and the words of a command.
    expect(text).not.toMatch(SECRETS);
    expect(read(words)).toContain("GetParametersByPath");
    expect(filesWithSecrets()).toEqual([".env"]);
    expect(read(words) + read(calls)).not.toMatch(SECRETS);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
  });

  it("keeps the key and the other apps for the next merchant", async () => {
    send(APP);
    await take();
    const key = setting("ENCRYPTION_KEY");
    send(OTHER);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(`${APP},${OTHER}`);
    expect(setting("ENCRYPTION_KEY")).toBe(key);
  });

  it("replaces only the secret of an app that it knows", async () => {
    writeFileSync(envFile, `${settings}SHOPIFY_APPS=${APP},${OTHER}\nENCRYPTION_KEY=key\n`);
    const next = `${"a1".repeat(16)}:shpss_${"e5".repeat(16)}`;
    send(next);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")?.split(",").sort()).toEqual([next, OTHER].sort());
  });

  // A person added a second line by hand, and the last one counts.
  it("uses the last line of a setting", async () => {
    writeFileSync(
      envFile,
      `${settings}SHOPIFY_APPS=\nENCRYPTION_KEY=old\nSHOPIFY_APPS=${OTHER}\nENCRYPTION_KEY=new`,
    );
    send(APP);
    await take();
    expect(setting("SHOPIFY_APPS")).toBe(`${OTHER},${APP}`);
    expect(setting("ENCRYPTION_KEY")).toBe("new");
  });

  it("does not start again when AWS did not delete the message at first", async () => {
    send(APP);
    refuse = "DeleteParameter";
    expect((await take()).status).toBe(1);
    const before = read(envFile);
    refuse = "";
    expect((await take()).status).toBe(0);
    expect(messages.size).toBe(0);
    expect(read(envFile)).toBe(before);
    expect(starts()).toBe(1);
  });

  it("goes back when Primrow does not start with the app, and tries it one time", async () => {
    const before = `${settings}SHOPIFY_APPS=${OTHER}\nENCRYPTION_KEY=key\n`;
    writeFileSync(envFile, before);
    send(APP);
    const { status, text } = await take({ BAD_APP: "a1a1" });
    expect(status).toBe(1);
    expect(text).not.toMatch(SECRETS);
    expect(read(envFile)).toBe(before);
    expect(starts()).toBe(2);
    // The owner sees that the message is still there, so it must not go away.
    expect(messages.size).toBe(1);
    expect(await take({ BAD_APP: "a1a1" })).toEqual({ status: 0, text: "" });
    expect(starts()).toBe(2);
  });

  it.each(["none", "a:b\nPUBLIC_URL=https://example.org", "a:$(reboot)", `${APP},${OTHER}`, "a1"])(
    "refuses the text %j, which is not one app",
    async (text) => {
      send(text);
      expect((await take()).status).toBe(1);
      expect(read(envFile)).toBe(settings);
      expect(starts()).toBe(0);
    },
  );

  // Half of the settings would be without the password of the database.
  it("keeps all settings when the disk becomes full", async () => {
    const grep = execFileSync("sh", ["-c", "command -v grep"], { encoding: "utf8" }).trim();
    program(
      "full-disk",
      "grep",
      `case "$*" in *SHOPIFY_APPS*) echo PRIMROW_DOMAIN=half; exit 2 ;; esac\nexec "${grep}" "$@"`,
    );
    send(APP);
    const PATH = ["full-disk", "server-bin"].map((name) => join(place, name)).join(":");
    expect((await take({ PATH: `${PATH}:${process.env.PATH}` })).status).toBe(1);
    expect(read(envFile)).toBe(settings);
    expect(starts()).toBe(0);
  });

  it("takes the app later when the disk was full for the safety copy", async () => {
    program("half-disk", "cp", `for file do :; done; echo PRIMROW_DOMAIN=half >"$file"; exit 1`);
    send(APP);
    const PATH = ["half-disk", "server-bin"].map((name) => join(place, name)).join(":");
    expect((await take({ PATH: `${PATH}:${process.env.PATH}` })).status).toBe(1);
    expect(read(envFile)).toBe(settings);
    expect(filesWithSecrets()).toEqual([]);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
    expect(starts()).toBe(1);
  });

  // Without this, a power cut can leave the name of the safety copy, but not its content. It can also bring
  // the mark of an open change back, after the person read a success.
  it("writes each step to the disk before the next one", async () => {
    send(APP);
    expect((await take()).status).toBe(0);
    const steps = read(words).match(/sync .*|DeleteParameter/g) ?? [];
    expect(steps).toEqual([
      expect.stringMatching(/primrow-app\/new .*primrow-app\/old \(new old\)$/),
      expect.stringMatching(/primrow-app \(\)$/),
      "DeleteParameter",
    ]);
  });

  it("changes nothing when the disk does not accept the safety copy", async () => {
    send(APP);
    expect((await take({ BAD_DISK: "yes" })).status).toBe(1);
    expect(read(envFile)).toBe(settings);
    expect(starts()).toBe(0);
    expect(messages.size).toBe(1);
  });

  it("does not use an empty safety copy", async () => {
    mkdirSync(join(folder, ".git/primrow-app"));
    for (const name of ["old", "start"]) {
      writeFileSync(join(folder, ".git/primrow-app", name), "");
    }
    expect((await take({ HEALTH: "" })).status).toBe(0);
    expect(read(envFile)).toBe(settings);
    expect(starts()).toBe(1);
  });

  it("does not refuse an app when the answer of AWS is cut", async () => {
    send(APP);
    isUnstable = true;
    const { status, text } = await take();
    expect(status).toBe(0);
    expect(text).not.toMatch(SECRETS);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
    expect(messages.size).toBe(0);
  });

  it("does not use half of a safety copy after a stop", async () => {
    program(
      "cut-copy",
      "cp",
      `for file do :; done
echo PRIMROW_DOMAIN=half >"$file"
kill -KILL $(ps -o ppid= -p "$PPID") "$PPID"`,
    );
    send(APP);
    const PATH = ["cut-copy", "server-bin"].map((name) => join(place, name)).join(":");
    expect((await take({ PATH: `${PATH}:${process.env.PATH}` })).status).toBeNull();
    await take({ HEALTH: "" });
    expect(read(envFile)).toBe(settings);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
  });

  it("changes nothing after an update that did not end", async () => {
    writeFileSync(join(folder, ".git/primrow-update"), "commit\n");
    send(APP);
    expect((await take()).status).toBe(0);
    expect(read(envFile)).toBe(settings);
    expect(messages.size).toBe(1);
  });

  // The restart of Ubuntu, for example. Docker Compose removed the old container, and made no new one.
  it("brings Primrow back after a stop in the middle of the start", async () => {
    const before = `${settings}SHOPIFY_APPS=${OTHER}\nENCRYPTION_KEY=key\n`;
    writeFileSync(envFile, before);
    const name = send(APP);
    expect((await take({ POWER_CUT: "yes" })).status).toBeNull();
    expect(starts()).toBe(1);
    // No container is healthy then.
    const { status, text } = await take({ HEALTH: "" });
    expect(status).toBe(0);
    expect(text).toContain("old settings");
    expect(starts()).toBe(2);
    expect(read(envFile)).toBe(before);
    // Primrow does not have the app, so the person who waits for it must not read a success.
    expect(await take()).toEqual({ status: 0, text: "" });
    expect(messages.has(name)).toBe(true);
    expect(filesWithSecrets()).toEqual([".env"]);
    // The person sends the app again.
    send(APP);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(`${OTHER},${APP}`);
  });

  it("brings Primrow back when the way back also stops", async () => {
    send(APP);
    await take({ POWER_CUT: "yes" });
    await take({ POWER_CUT: "yes", HEALTH: "" });
    expect((await take({ HEALTH: "" })).status).toBe(0);
    expect(starts()).toBe(3);
    expect(read(envFile)).toBe(settings);
  });

  // Docker restarts at the same time, for example.
  it("tries the old settings again each minute until Primrow starts", async () => {
    const before = `${settings}SHOPIFY_APPS=${OTHER}\nENCRYPTION_KEY=key\n`;
    writeFileSync(envFile, before);
    send(APP);
    expect((await take({ NO_DOCKER: "yes" })).status).toBe(1);
    expect(read(envFile)).toBe(before);
    for (const minute of [1, 2]) {
      const { status, text } = await take({ NO_DOCKER: "yes", HEALTH: "" });
      expect({ minute, status, text }).toEqual({
        minute,
        status: 1,
        text: expect.stringContaining("next minute"),
      });
    }
    expect((await take({ HEALTH: "" })).status).toBe(0);
    expect(starts()).toBe(5);
    expect(read(envFile)).toBe(before);
    expect(await take()).toEqual({ status: 0, text: "" });
    expect(starts()).toBe(5);
  });

  it("does not use a safety copy that a person made", async () => {
    writeFileSync(join(folder, ".env.old"), "PRIMROW_DOMAIN=old.example.com\n");
    expect(await take()).toEqual({ status: 0, text: "" });
    send(APP);
    expect((await take()).status).toBe(0);
    expect(read(envFile)).toContain(settings);
    expect(read(join(folder, ".env.old"))).toBe("PRIMROW_DOMAIN=old.example.com\n");
  });

  it("deletes the files of an attempt that stopped before the change", async () => {
    mkdirSync(join(folder, ".git/primrow-app"));
    writeFileSync(join(folder, ".git/primrow-app/new"), `SHOPIFY_APPS=${APP}\n`);
    expect((await take()).status).toBe(0);
    expect(filesWithSecrets()).toEqual([]);
    expect(read(envFile)).toBe(settings);
    expect(starts()).toBe(0);
  });

  it("uses the newest secret when two messages for one app wait", async () => {
    messages.set(`${PLACE}/1798700060-01`, APP);
    messages.set(`${PLACE}/1798700000-ff`, `${"a1".repeat(16)}:shpss_${"e5".repeat(16)}`);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
  });

  it("does not use a message that a different command took before", async () => {
    program("late", "flock", `curl --silent "$(sed -n s/^RELEASES_URL=//p .env)during" >/dev/null`);
    send(APP);
    during = () => messages.clear();
    const PATH = ["late", "server-bin"].map((name) => join(place, name)).join(":");
    expect(await take({ PATH: `${PATH}:${process.env.PATH}` })).toEqual({ status: 0, text: "" });
    expect(starts()).toBe(0);
  });

  // The first secret was wrong. The person stopped the command, and sent the correct one.
  it("does not lose a message that comes during the start", async () => {
    const wrong = `${"a1".repeat(16)}:shpss_${"e5".repeat(16)}`;
    const first = send(wrong);
    during = () => {
      messages.delete(first);
      send(APP);
      during = () => {};
    };
    expect((await take({ DURING: "yes" })).status).toBe(0);
    expect(messages.size).toBe(1);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
    expect(messages.size).toBe(0);
  });

  it("takes the apps of two people at the same time", async () => {
    send(APP);
    send(OTHER);
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(`${APP},${OTHER}`);
    expect(messages.size).toBe(0);
  });

  it("takes a good app also when a bad one waits", async () => {
    send(APP);
    send(OTHER);
    await take({ BAD_APP: "a1a1" });
    await take({ BAD_APP: "a1a1" });
    await take({ BAD_APP: "a1a1" });
    expect(setting("SHOPIFY_APPS")).toBe(OTHER);
    expect([...messages.values()]).toEqual([APP]);
    expect(starts()).toBe(3);
  });

  it("waits while a different command changes the server", async () => {
    program("busy", "flock", "exit 1");
    send(APP);
    const PATH = ["busy", "server-bin"].map((name) => join(place, name)).join(":");
    expect(await take({ PATH: `${PATH}:${process.env.PATH}` })).toEqual({ status: 0, text: "" });
    expect(starts()).toBe(0);
    expect(messages.size).toBe(1);
  });

  it("reports an error when AWS does not answer", async () => {
    refuse = "GetParametersByPath";
    expect((await take()).status).toBe(1);
  });
});

describe("the computer of the owner", () => {
  const origin = join(place, "origin");
  const clone = join(place, "clone");
  const calls = join(place, "owner-calls");
  const sent = join(place, "sent");
  const last = join(place, "last-sent");
  const minutes = join(place, "minutes");
  const state = join(place, "state");
  let commit = "";

  beforeAll(() => {
    program(
      "owner-bin",
      "aws",
      `echo "aws $*" >>"${calls}"
case "$*" in
  *get-caller-identity*) [ -z "$NO_SIGN_IN" ] || exit 255; echo 123456789012 ;;
  *put-parameter*) if [ -n "$NO_PUT" ]; then exit 254; fi; tee "${sent}" >"${last}" ;;
  *get-parameters*) if [ -e "${sent}" ] && [ -n "$DEAF" ]; then echo 1; else rm -f "${sent}"; echo 0; fi ;;
  *delete-parameter*)
    if [ -n "$OFFLINE" ]; then echo "Could not connect" >&2; exit 255; fi
    if [ ! -e "${sent}" ]; then echo "An error occurred (ParameterNotFound)" >&2; exit 254; fi
    rm -f "${sent}" ;;
  *get-instance*primrow-store-server*) echo 2026-12-30T15:23:37.123000+01:00 ;;
  *get-static-ip*) echo 192.0.2.7 ;;
  # The bucket also keeps the copies of an earlier server.
  *list-objects-v2*"--start-after 2026-12-30-142337 "*) [ -n "$NO_COPY" ] && echo None || echo 2026-12-31-030000.dump ;;
  *list-objects-v2*) echo 2026-12-01-030000.dump ;;
  *) echo "unknown: $*" >&2; exit 1 ;;
esac`,
    );
    program(
      "owner-bin",
      "terragrunt",
      `echo "terragrunt $* commit=$(git rev-parse HEAD) $PRIMROW_AWS_ACCOUNT $PRIMROW_STORE_DOMAIN $PRIMROW_DNS_ZONE $PRIMROW_ALERT_EMAIL mail=$PRIMROW_MAIL_DOMAIN" >>"${calls}"
case "$*" in
  "output -json") cat "${state}" ;;
  "output -raw copies") echo bucket ;;
  apply) read -r answer; [ "$answer" = yes ] || exit 1; touch "${place}/made" ;;
  *) echo "unknown: $*" >&2; exit 1 ;;
esac`,
    );
    // The server answers some minutes after the plan.
    program(
      "owner-bin",
      "curl",
      `echo "curl $*" >>"${calls}"
code=000
if [ -e "${place}/made" ] && [ "$(cat "${minutes}")" -ge "\${SLOW:-3}" ]; then
  case "$*" in *readyz*) code=200 ;; *webhooks*) code=\${APP_CODE:-401} ;; esac
fi
printf %s "$code"
[ "$code" != 000 ]`,
    );
    program("owner-bin", "sleep", `echo $(($(cat "${minutes}") + 1)) >"${minutes}"`);
  });

  beforeEach(() => {
    for (const file of [origin, clone, sent, join(place, "made")]) {
      rmSync(file, { recursive: true, force: true });
    }
    mkdirSync(join(origin, "infra/store"), { recursive: true });
    for (const name of ["make.sh", "add-app.sh"]) {
      copyFileSync(source(`infra/store/${name}`), join(origin, "infra/store", name));
    }
    git(origin, "init", "--quiet", "--initial-branch", "main");
    git(origin, "add", "--all");
    git(origin, "commit", "--quiet", "--message", "first");
    commit = git(origin, "rev-parse", "HEAD");
    git(place, "clone", "--quiet", origin, clone);
    writeFileSync(calls, "");
    writeFileSync(minutes, "0");
    writeFileSync(state, "{}");
  });

  const start = (name: string, args: string[], typed: string, env: Record<string, string> = {}) =>
    run(
      join(clone, "infra/store", name),
      args,
      place,
      {
        PATH: `${join(place, "owner-bin")}:${process.env.PATH}`,
        AWS_PROFILE: "test",
        // The settings of an earlier terminal must not count.
        PRIMROW_DNS_ZONE: "wrong.example",
        ...env,
      },
      typed,
    );
  const make = (typed = "yes\n\n", env = {}, args = ["app.example.com", "owner@example.com"]) =>
    start("make.sh", args, typed, env);
  const applies = () => read(calls).split("terragrunt apply").length - 1;
  const [id = "", secret = ""] = APP.split(":");

  it("makes the server with one answer, and waits until it operates", async () => {
    const { status, text } = await make();
    expect({ status, text }).toEqual({ status: 0, text: expect.stringContaining("192.0.2.7") });
    expect(applies()).toBe(1);
    expect(read(calls)).toContain(
      `terragrunt apply commit=${commit} 123456789012 app.example.com example.com owner@example.com mail=`,
    );
    // Without it, the computer can remember for some minutes that the name did not exist.
    const questions = read(calls)
      .split("\n")
      .filter((line) => line.startsWith("curl "));
    expect(questions).not.toEqual([]);
    for (const question of questions) {
      expect(question).toContain("--resolve app.example.com:443:192.0.2.7 ");
    }
    expect(text).toContain("add-app.sh app.example.com");
  });

  it("gives the first app to the server in the same command", async () => {
    const { status, text } = await make(`yes\n${id}\n${secret}\n`);
    expect({ status, text }).toEqual({ status: 0, text: expect.stringContaining(id) });
    expect(read(calls)).toContain("put-parameter");
  });

  it("changes nothing without the answer yes", async () => {
    const { status } = await make("no\n");
    expect(status).not.toBe(0);
    expect(read(calls)).not.toContain("readyz");
  });

  it("makes no second server, and changes nothing, when it already operates", async () => {
    await make();
    writeFileSync(
      state,
      '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}},"mail_records":{"value":{}}}',
    );
    writeFileSync(calls, "");
    expect((await make("\n")).status).toBe(0);
    expect(applies()).toBe(0);
  });

  it("can continue after an attempt that stopped", async () => {
    writeFileSync(
      state,
      '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}},"mail_records":{"value":{}}}',
    );
    expect((await make()).status).toBe(0);
    expect(applies()).toBe(1);
  });

  it("does not say that it makes a server that exists", async () => {
    writeFileSync(state, '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}}}');
    expect((await make()).text).not.toContain("makes the server");
  });

  // Each of these would stop a server that has merchants.
  it.each([
    ["a different address", '{"dns_record":{"value":{"old.example.com":"192.0.2.7"}}}'],
    [
      "the mail service",
      '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}},"mail_records":{"value":{"_dmarc.mail.example.com TXT":"v"}}}',
    ],
    [
      "the DNS records",
      '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}},"dns_zone":{"value":"app.example.com"}}',
    ],
  ])("does not take %s away from a server", async (_, json) => {
    writeFileSync(state, json);
    expect((await make()).status).toBe(1);
    expect(applies()).toBe(0);
  });

  it("keeps the mail service when the owner gives its domain", async () => {
    writeFileSync(state, '{"mail_records":{"value":{"_dmarc.mail.example.com TXT":"v"}}}');
    expect((await make("yes\n\n", { PRIMROW_MAIL_DOMAIN: "mail.example.com" })).status).toBe(0);
    expect(read(calls)).toMatch(/terragrunt apply .* mail=mail\.example\.com/);
  });

  it("does not replace the domain of the emails", async () => {
    writeFileSync(state, '{"mail_records":{"value":{"_dmarc.mail.example.com TXT":"v"}}}');
    const { status, text } = await make("yes\n\n", { PRIMROW_MAIL_DOMAIN: "post.example.com" });
    expect({ status, text }).toEqual({
      status: 1,
      text: expect.stringContaining("mail.example.com"),
    });
    expect(applies()).toBe(0);
  });

  it("shows the DNS record that a person must make without a Route 53 zone", async () => {
    const { status, text } = await make("yes\n\n", {}, [
      "app.example.com",
      "owner@example.com",
      "",
    ]);
    expect(status).toBe(0);
    expect(text).toMatch(/DNS record.*app\.example\.com A 192\.0\.2\.7/);
    expect(text).not.toContain("do not have to do anything");
  });

  it("refuses a file that changes the plan and that Git does not know", async () => {
    mkdirSync(join(clone, "infra/modules/store"), { recursive: true });
    writeFileSync(join(clone, "infra/modules/store/size_override.tf"), "");
    expect((await make()).status).toBe(1);
    expect(applies()).toBe(0);
  });

  it("refuses files that are not on GitHub", async () => {
    // A person removed the protection to delete an old server, and forgot to bring it back.
    writeFileSync(
      join(clone, "infra/store/make.sh"),
      `${read(join(clone, "infra/store/make.sh"))}\n`,
    );
    expect((await make()).status).toBe(1);
    git(clone, "commit", "--quiet", "--all", "--message", "only here");
    expect((await make()).status).toBe(1);
    expect(applies()).toBe(0);
  });

  it.each([
    ["no address", []],
    ["no email address", ["app.example.com"]],
    ["a wrong address", ["https://app.example.com", "owner@example.com"]],
    ["a wrong email address", ["app.example.com", "owner"]],
  ])("refuses %s", async (_, args) => {
    expect((await make("yes\n\n", {}, args)).status).not.toBe(0);
    expect(read(calls)).toBe("");
  });

  it.each([{ NO_SIGN_IN: "yes" }, { AWS_PROFILE: "" }])("stops with %j", async (env) => {
    const { status, text } = await make("yes\n\n", env);
    expect({ status, text }).toEqual({ status: 1, text: expect.stringContaining("AWS_PROFILE") });
    expect(applies()).toBe(0);
  });

  it("tells where to look when the server does not answer", async () => {
    const { status, text } = await make("yes\n\n", { SLOW: "999999" });
    expect({ status, text }).toEqual({
      status: 1,
      text: expect.stringContaining("/var/log/primrow.log"),
    });
  });

  it("tells it when no copy of the data arrives", async () => {
    const { status, text } = await make("yes\n\n", { NO_COPY: "yes" });
    expect({ status, text }).toEqual({ status: 1, text: expect.stringContaining("copy") });
    // The second start must not hide it.
    writeFileSync(state, '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}}}');
    const second = await make("\n", { NO_COPY: "yes" });
    expect(second).toEqual({ status: 1, text: expect.stringContaining("copy") });
  });

  describe("for the app of a merchant", () => {
    const add = (typed = `${id}\n${secret}\n`, env = {}, args = ["app.example.com"]) =>
      start("add-app.sh", args, typed, env);
    beforeEach(() => {
      writeFileSync(join(place, "made"), "");
      writeFileSync(minutes, "3");
    });

    it("sends the app, and waits until the server has it", async () => {
      const { status, text } = await add();
      expect({ status, text }).toEqual({ status: 0, text: expect.stringContaining("192.0.2.7") });
      expect(text + read(calls)).not.toMatch(SECRETS);
      expect(existsSync(sent)).toBe(false);
    });

    it("encrypts the app on its way", async () => {
      await add();
      expect(read(last)).toBe(APP);
      expect(read(calls)).toMatch(
        /ssm put-parameter .*--name \/primrow-store\/app\/\d{10}-[0-9a-f]{16} --type SecureString .*--value file:\/\/\/dev\/stdin/,
      );
    });

    it("gives each message its own name", async () => {
      await add();
      await add();
      const sentNames = read(calls).match(/put-parameter .*?--name \S+/g);
      expect(new Set(sentNames).size).toBe(2);
    });

    it("shows how to delete the secret when it possibly stays in AWS", async () => {
      const { status, text } = await add(undefined, { DEAF: "yes", OFFLINE: "yes" });
      expect(status).toBe(1);
      const [, name] = read(calls).match(/put-parameter .*?--name (\S+)/) ?? [];
      expect(text).toContain(`aws ssm delete-parameter --region eu-west-2 --name ${name}`);
      expect(text).not.toMatch(SECRETS);
    });

    it("takes the secret back when the server does not take it", async () => {
      const { status, text } = await add(undefined, { DEAF: "yes" });
      expect({ status, text }).toEqual({
        status: 1,
        text: expect.stringContaining("/var/log/primrow.log"),
      });
      expect(existsSync(sent)).toBe(false);
      expect(text).not.toContain("delete-parameter");
    });

    it("does not speak of a secret in AWS when AWS refused it", async () => {
      const { status, text } = await add(undefined, { NO_PUT: "yes" });
      expect(status).not.toBe(0);
      expect(text).not.toContain("delete-parameter");
    });

    it("tells it when the server then has no app", async () => {
      expect((await add(undefined, { APP_CODE: "404" })).status).toBe(1);
    });

    it.each([
      ["a wrong client ID", `my-app\n${secret}\n`],
      ["the two values in the wrong order", `${secret}\n${id}\n`],
      ["no secret", `${id}\n\n`],
      ["a secret with more than its value", `${id}\n${secret}, and more\n`],
    ])("refuses %s before it sends something", async (_, typed) => {
      const { status, text } = await add(typed);
      expect(status).toBe(1);
      expect(text).not.toMatch(SECRETS);
      expect(read(calls)).not.toContain("put-parameter");
    });

    it("stops when no server answers at the address", async () => {
      writeFileSync(minutes, "0");
      expect((await add()).status).toBe(1);
      expect(read(calls)).not.toContain("put-parameter");
    });
  });
});
