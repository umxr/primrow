// The owner makes the server for stores with one command, and gives it the Shopify app of each merchant with
// a second one. All parts of AWS are false here, so these tests use no AWS account.
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
  let message: string | undefined;
  let refuse = "";
  let targets: string[] = [];
  let settings = "";

  const aws = createServer(async (request, response) => {
    const body = JSON.parse(Buffer.concat(await request.toArray()).toString());
    const target = String(request.headers["x-amz-target"]).replace("AmazonSSM.", "");
    targets.push(target);
    if (target === refuse) return response.writeHead(400).end("{}");
    if (target === "GetParameters" && body.WithDecryption === true) {
      const known = body.Names[0] === PLACE && message !== undefined;
      return response.end(
        JSON.stringify({
          InvalidParameters: known ? [] : body.Names,
          Parameters: known ? [{ Name: PLACE, Type: "SecureString", Value: message }] : [],
        }),
      );
    }
    if (target === "DeleteParameter" && body.Name === PLACE) {
      message = undefined;
      return response.end("{}");
    }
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
    program(
      "server-bin",
      "docker",
      `echo "$*" >>"${calls}"
case "$*" in
  *"compose ps"*"{{.Health}}"*server) echo "$HEALTH" ;;
  *"compose up"*) if [ -n "$BAD_APP" ] && grep -q "$BAD_APP" .env; then exit 1; fi ;;
esac`,
    );
    program("server-bin", "sleep", "");
    const curl = execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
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
    message = undefined;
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
    message = APP;
    expect(await take({ HEALTH })).toEqual({ status: 0, text: "" });
    expect(message).toBe(APP);
    expect(read(envFile)).toBe(settings);
  });

  it("takes the first app, makes the key, starts again and deletes the message", async () => {
    message = APP;
    const { status, text } = await take();
    expect(status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(APP);
    expect(Buffer.from(setting("ENCRYPTION_KEY") ?? "", "base64")).toHaveLength(32);
    expect(read(envFile)).toContain(settings);
    expect(starts()).toBe(1);
    expect(message).toBeUndefined();
    expect(text).toContain("a1a1");
    // Other people can read the log and the words of a command.
    expect(text).not.toMatch(SECRETS);
    expect(read(words)).toContain("GetParameters");
    expect(read(words) + read(calls)).not.toMatch(SECRETS);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
  });

  it("keeps the key and the other apps for the next merchant", async () => {
    message = APP;
    await take();
    const key = setting("ENCRYPTION_KEY");
    message = OTHER;
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")).toBe(`${APP},${OTHER}`);
    expect(setting("ENCRYPTION_KEY")).toBe(key);
  });

  it("replaces only the secret of an app that it knows", async () => {
    writeFileSync(envFile, `${settings}SHOPIFY_APPS=${APP},${OTHER}\nENCRYPTION_KEY=key\n`);
    const next = `${"a1".repeat(16)}:shpss_${"e5".repeat(16)}`;
    message = next;
    expect((await take()).status).toBe(0);
    expect(setting("SHOPIFY_APPS")?.split(",").sort()).toEqual([next, OTHER].sort());
  });

  // A person added a second line by hand, and the last one counts.
  it("uses the last line of a setting", async () => {
    writeFileSync(
      envFile,
      `${settings}SHOPIFY_APPS=\nENCRYPTION_KEY=old\nSHOPIFY_APPS=${OTHER}\nENCRYPTION_KEY=new`,
    );
    message = APP;
    await take();
    expect(setting("SHOPIFY_APPS")).toBe(`${OTHER},${APP}`);
    expect(setting("ENCRYPTION_KEY")).toBe("new");
  });

  it("does not start again when AWS did not delete the message at first", async () => {
    message = APP;
    refuse = "DeleteParameter";
    expect((await take()).status).toBe(1);
    const before = read(envFile);
    refuse = "";
    expect((await take()).status).toBe(0);
    expect(message).toBeUndefined();
    expect(read(envFile)).toBe(before);
    expect(starts()).toBe(1);
  });

  it("goes back when Primrow does not start with the app, and tries it one time", async () => {
    const before = `${settings}SHOPIFY_APPS=${OTHER}\nENCRYPTION_KEY=key\n`;
    writeFileSync(envFile, before);
    message = APP;
    const { status, text } = await take({ BAD_APP: "a1a1" });
    expect(status).toBe(1);
    expect(text).not.toMatch(SECRETS);
    expect(read(envFile)).toBe(before);
    expect(starts()).toBe(2);
    // The owner sees that the message is still there, so it must not go away.
    expect(message).toBe(APP);
    expect(await take({ BAD_APP: "a1a1" })).toEqual({ status: 0, text: "" });
    expect(starts()).toBe(2);
  });

  it.each(["none", "a:b\nPUBLIC_URL=https://example.org", "a:$(reboot)", `${APP},${OTHER}`, "a1"])(
    "refuses the text %j, which is not one app",
    async (text) => {
      message = text;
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
    message = APP;
    const PATH = ["full-disk", "server-bin"].map((name) => join(place, name)).join(":");
    expect((await take({ PATH: `${PATH}:${process.env.PATH}` })).status).toBe(1);
    expect(read(envFile)).toBe(settings);
    expect(starts()).toBe(0);
  });

  it("changes nothing after an update that did not end", async () => {
    writeFileSync(join(folder, ".git/primrow-update"), "commit\n");
    message = APP;
    expect((await take()).status).toBe(0);
    expect(read(envFile)).toBe(settings);
    expect(message).toBe(APP);
  });

  it("reports an error when AWS does not answer", async () => {
    refuse = "GetParameters";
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
  *put-parameter*) tee "${sent}" >"${last}" ;;
  *get-parameters*) if [ -e "${sent}" ] && [ -n "$DEAF" ]; then echo 1; else rm -f "${sent}"; echo 0; fi ;;
  *delete-parameter*) rm -f "${sent}" ;;
  *get-static-ip*) echo 192.0.2.7 ;;
  *list-objects-v2*) [ -n "$NO_COPY" ] && echo None || echo 2099-01-01-000000.dump ;;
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

  // Each of these would stop a server that has merchants.
  it.each([
    ["a different address", '{"dns_record":{"value":{"old.example.com":"192.0.2.7"}}}'],
    [
      "the mail service",
      '{"dns_record":{"value":{"app.example.com":"192.0.2.7"}},"mail_records":{"value":{"_dmarc.mail.example.com TXT":"v"}}}',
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
        /ssm put-parameter .*--name \/primrow-store\/app --type SecureString .*--value file:\/\/\/dev\/stdin/,
      );
    });

    it("takes the secret back when the server does not take it", async () => {
      const { status, text } = await add(undefined, { DEAF: "yes" });
      expect({ status, text }).toEqual({
        status: 1,
        text: expect.stringContaining("/var/log/primrow.log"),
      });
      expect(existsSync(sent)).toBe(false);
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
