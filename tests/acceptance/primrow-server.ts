import { type ChildProcess, spawn } from "node:child_process";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const app = { id: "app-id", secret: "app-secret" };
export type App = typeof app;

/** The payload of the webhook for an uninstall is the shop, and has other names than the other webhooks. */
export const uninstallOf = (shop: string) => ({ id: 1, domain: shop, myshopify_domain: shop });

/** What Shopify and the admin page of one app send. */
interface AppRequests {
  /**
   * The admin page does this when a merchant opens the app. The first time installs it. The user is
   * the ID of a person in the Shopify admin, and "1" owns the account.
   */
  openApp(shop: string, user?: string): Promise<Response>;
  /** Sends a request to the API as the admin page of this merchant does. */
  asMerchant(shop: string, path: string, init?: RequestInit, user?: string): Promise<Response>;
  /** Shopify ends the tokens of the app, and then sends the webhook. */
  uninstall(shop: string): Promise<Response>;
  /** Shopify ends the tokens of the app, but its webhook gets lost. */
  endTokens(shop: string): Promise<void>;
  /**
   * Sends a webhook as Shopify does. The signature is only of the payload, so `shop`, `topic` and the
   * time are what the sender tells.
   */
  sendWebhook(shop: string, topic: string, payload: object, triggeredAt?: Date): Promise<Response>;
}

export interface PrimrowServer extends AppRequests {
  /** The process, to measure its memory. */
  readonly pid: number | undefined;
  /** All text that the server wrote. */
  readonly log: string;
  /** The settings are only for this start. */
  start(settings?: Record<string, string>): Promise<void>;
  /** Stops the server as a crash does. */
  crash(): Promise<void>;
  /** Asks the server to stop, as a new release does, and gives its exit code. */
  stop(): Promise<number | null>;
  /** The same for a different app, which `SHOPIFY_APPS` must also have. */
  of(app: App): AppRequests;
  readImport(shop: string): Promise<Response>;
  /** The token that App Bridge gives to the admin page. */
  idToken(shop: string, user?: string): string;
  /**
   * Sends the headers and the first byte of the body, and gives a function that sends the other
   * bytes and gives the status. The request comes from a user in the Shopify admin, from a server
   * with a key, or from a client with other headers.
   */
  hold(
    path: string,
    method: string,
    body: object,
    from: { shop: string; user: string } | { key: string } | { headers: Record<string, string> },
  ): Promise<() => Promise<number>>;
  /**
   * Runs the command that shows the state of each store, as the operator of the server does. It is a
   * different process, so it also operates while the server is stopped.
   */
  listStores(options?: string[], input?: string): Promise<CommandResult>;
  /** Runs the command that stops Primrow for one store, or starts it again. */
  switchStore(...options: string[]): Promise<CommandResult>;
  /** Runs the command that gives a store the maximums of a plan, or removes them. */
  changePlan(...options: string[]): Promise<CommandResult>;
  url: string;
}

export interface CommandResult {
  code: number | null;
  output: string;
  errors: string;
}

/** Without an address, this examines the port on all addresses, as the server uses it. */
async function isFree(port: number, address?: string) {
  const probe = createServer().listen(port, address);
  try {
    await once(probe, "listening");
  } catch {
    return false;
  }
  probe.close();
  await once(probe, "close");
  return true;
}

/**
 * By default, the system and Docker give a port above 32767 to a program that asks for a free one.
 * A different program can thus take such a port before the server listens, so this one is lower.
 */
export async function findPort(): Promise<number> {
  for (let tries = 0; tries < 20; tries++) {
    const port = randomInt(20_000, 30_000);
    // macOS lets a server listen on all addresses next to a program on 127.0.0.1.
    if ((await isFree(port)) && (await isFree(port, "127.0.0.1"))) return port;
  }
  throw new Error("The test found no free port.");
}

export async function createPrimrowServer(
  databaseUrl: string,
  shopifyUrl: string,
  /** The default address has no search engine. */
  engineUrl = "http://127.0.0.1:1",
  /** Some settings contain the address of the server. */
  settings: Record<string, string> | ((url: string) => Record<string, string>) = {},
): Promise<PrimrowServer> {
  const port = await findPort();
  const url = `http://127.0.0.1:${port}`;
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const env = {
    PATH: process.env.PATH,
    PORT: String(port),
    DATABASE_URL: databaseUrl,
    OPENSEARCH_URL: engineUrl,
    SHOPIFY_APPS: `${app.id}:${app.secret}`,
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    FAKE_SHOPIFY_URL: shopifyUrl,
    ...(typeof settings === "function" ? settings(url) : settings),
  };
  let server: ChildProcess | undefined;
  let log = "";

  async function end(signal: "SIGKILL" | "SIGTERM") {
    if (!server || server.exitCode !== null || server.signalCode !== null) return null;
    server.kill(signal);
    const [code] = await once(server, "exit");
    return code as number | null;
  }

  /** A command of the operator. */
  async function run(name: string, options: string[], input = ""): Promise<CommandResult> {
    const path = file(`../../apps/server/src/${name}`);
    const command = spawn(process.execPath, [path, ...options], { env });
    const result: CommandResult = { code: null, output: "", errors: "" };
    command.stdout.on("data", (chunk) => {
      result.output += chunk;
    });
    command.stderr.on("data", (chunk) => {
      result.errors += chunk;
    });
    command.stdin.on("error", () => {}); // A command that stops early does not read it.
    command.stdin.end(input);
    [result.code] = await once(command, "close");
    return result;
  }

  function idToken(shop: string, user = "1", { id, secret } = app) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: `https://${shop}/admin`,
      dest: `https://${shop}`,
      aud: id,
      sub: user,
      nbf: now - 5,
      iat: now - 5,
      exp: now + 60,
    };
    const content = [{ typ: "JWT", alg: "HS256" }, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    return `${content}.${createHmac("sha256", secret).update(content).digest("base64url")}`;
  }

  function sendWebhook(
    { secret }: App,
    shop: string,
    topic: string,
    payload: object,
    triggeredAt = new Date(),
  ) {
    const body = JSON.stringify(payload);
    return fetch(`${url}/shopify/webhooks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-shopify-topic": topic,
        "x-shopify-shop-domain": shop,
        "x-shopify-webhook-id": randomBytes(8).toString("hex"),
        "x-shopify-triggered-at": triggeredAt.toISOString(),
        "x-shopify-hmac-sha256": createHmac("sha256", secret).update(body).digest("base64"),
      },
      body,
    });
  }

  async function endTokens({ id }: App, shop: string) {
    const response = await fetch(`${shopifyUrl}/test/uninstall`, {
      method: "POST",
      headers: { "x-test-shop": shop },
      body: id,
    });
    if (!response.ok) throw new Error(`The false Shopify has no shop ${shop}`);
  }

  const of = (one: App): AppRequests => ({
    openApp: (shop, user) =>
      fetch(`${url}/shopify/session`, {
        method: "POST",
        headers: { authorization: `Bearer ${idToken(shop, user, one)}` },
      }),
    asMerchant: (shop, path, init = {}, user) =>
      fetch(`${url}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${idToken(shop, user, one)}`,
        },
      }),
    async uninstall(shop) {
      await endTokens(one, shop);
      return sendWebhook(one, shop, "app/uninstalled", uninstallOf(shop));
    },
    endTokens: (shop) => endTokens(one, shop),
    sendWebhook: (...message) => sendWebhook(one, ...message),
  });

  return {
    ...of(app),
    of,
    url,
    idToken: (shop, user) => idToken(shop, user),
    get pid() {
      return server?.pid;
    },
    get log() {
      return log;
    },
    async start(settings = {}) {
      const started = spawn(
        process.execPath,
        ["--import", file("./shopify-fake.ts"), file("../../apps/server/src/main.ts")],
        { env: { ...env, ...settings } },
      );
      server = started;
      for (const stream of [started.stdout, started.stderr]) {
        stream.on("data", (chunk) => {
          log += chunk;
        });
      }
      for (let tries = 0; ; tries++) {
        const isReady = await fetch(`${url}/healthz`).then(
          ({ ok }) => ok,
          () => false,
        );
        if (isReady) return;
        if (started.exitCode !== null || tries === 100) {
          throw new Error(`The server failed: ${log}`);
        }
        await sleep(100);
      }
    },
    crash: async () => void (await end("SIGKILL")),
    stop: () => end("SIGTERM"),
    async hold(path, method, body, from) {
      const text = JSON.stringify(body);
      const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
      const identity =
        "headers" in from
          ? from.headers
          : bearer("key" in from ? from.key : idToken(from.shop, from.user));
      const held = request(url + path, {
        method,
        headers: {
          ...identity,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
        },
      });
      const answer = once(held, "response") as Promise<[IncomingMessage]>;
      held.write(text.slice(0, 1));
      // The server must complete its first check of the person or the key.
      await sleep(300);
      return async () => {
        held.end(text.slice(1));
        const [response] = await answer;
        response.resume();
        return response.statusCode ?? 0;
      };
    },
    readImport: (shop) =>
      fetch(`${url}/shopify/import`, { headers: { authorization: `Bearer ${idToken(shop)}` } }),
    listStores: (options = [], input = "") => run("stores.ts", options, input),
    switchStore: (...options) => run("switch-store.ts", options),
    changePlan: (...options) => run("store-plan.ts", options),
  };
}
