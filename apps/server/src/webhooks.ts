import { Resolver } from "node:dns/promises";
import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { isAccepted, type Outcome, type WebhookMessage, type Webhooks } from "@primrow/core";
import { arePublic, isPublicAddress } from "./public-address.ts";

const MAX_URL_LENGTH = 2000;
/** The database gives a message to a different server some seconds after this. */
const MAX_WAIT_S = 10;
/** Many, because a receiver without an answer keeps its place for the full wait. */
const MAX_AT_ONCE = 100;
/** Each new connection needs processor time that the searches also need. */
const MAX_NEW_AT_ONCE = 20;
/** The start of a usual answer comes in one or two parts. */
const MAX_PARTS = 100;
const LOOK_FOR_MESSAGES_MS = 1000;

const NOT_PUBLIC = "The address is not public";

/** Gives the reason when the server cannot send a message to this address. */
export function refuseWebhookUrl(text: string, toPrivate: boolean): string | undefined {
  if (text.length > MAX_URL_LENGTH) return `The address has more than ${MAX_URL_LENGTH} characters`;
  const url = URL.parse(text);
  if (!url || !(url.protocol === "https:" || (toPrivate && url.protocol === "http:"))) {
    return "Write an address that starts with https://";
  }
  if (url.username || url.password) return "The address must not contain a name or a password";
  // The class URL gives all ways to write an address in numbers the same form.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return !toPrivate && isIP(host) && !isPublicAddress(host) ? NOT_PUBLIC : undefined;
}

class PrivateAddressError extends Error {}

/**
 * The connection goes to the address that this function examined. With a separate examination, the
 * name server could give a private address to the connection after it.
 */
const lookUpPublic: LookupFunction = async (hostname, options, callback) => {
  // The usual function of Node keeps one of a few threads until a slow name server answers. The
  // connections to the database and to the search engine need the same threads.
  const resolver = new Resolver({ timeout: 2000, tries: 2 });
  const [four, six] = await Promise.allSettled([
    resolver.resolve4(hostname),
    resolver.resolve6(hostname),
  ]);
  const addresses = [
    ...(four.status === "fulfilled" ? four.value : []).map((address) => ({ address, family: 4 })),
    ...(six.status === "fulfilled" ? six.value : []).map((address) => ({ address, family: 6 })),
  ];
  const [first] = addresses;
  // The merchant sees the reason, and must not learn which names the private network has. Thus a
  // name without an address gives the same one.
  if (!first || !arePublic(addresses.map(({ address }) => address))) {
    callback(new PrivateAddressError(NOT_PUBLIC), "");
  } else if (options.all) callback(null, addresses);
  else callback(null, first.address, first.family);
};

function send(message: WebhookMessage, toPrivate: boolean, signal: AbortSignal): Promise<Outcome> {
  const error = refuseWebhookUrl(message.url, toPrivate);
  if (error) return Promise.resolve({ error });
  let headers: Record<string, string>;
  try {
    headers = message.sign(new Date());
  } catch {
    return Promise.resolve({ error: "The server has a new ENCRYPTION_KEY. Make a new webhook" });
  }
  const timeout = AbortSignal.timeout(MAX_WAIT_S * 1000);
  const request = message.url.startsWith("https:") ? requestHttps : requestHttp;
  return new Promise((resolve) => {
    let parts = 0;
    const sent = request(message.url, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(message.body),
        "user-agent": "Primrow",
      },
      // Each message examines the address again.
      agent: false,
      signal: AbortSignal.any([signal, timeout]),
      ...(!toPrivate && { lookup: lookUpPublic }),
    });
    sent
      .on("socket", (socket) =>
        // Node ignores an answer such as 100, and an empty line, and waits for more without a limit.
        socket.on("data", () => {
          if (++parts <= MAX_PARTS) return;
          resolve({ error: "No last status in the answer" });
          sent.destroy();
        }),
      )
      .on("response", (response) => {
        resolve({ status: response.statusCode ?? 0 });
        // Nobody reads the answer, and it can be very large.
        response.destroy();
      })
      .on("error", (error: Error & { code?: string }) => {
        if (timeout.aborted) resolve({ error: `No answer after ${MAX_WAIT_S} seconds` });
        else if (error instanceof PrivateAddressError) resolve({ error: NOT_PUBLIC });
        else resolve({ error: `No connection (${error.code ?? error.name})` });
      })
      // Such as after an answer 101, which gives no error.
      .on("close", () => resolve({ error: "No answer" }))
      .end(message.body);
  });
}

interface WebhookJobs {
  webhooks: Pick<Webhooks, "take" | "finish">;
  /** Also sends to the private network of the server, and without https. */
  toPrivate: boolean;
  signal: AbortSignal;
  log: (message: string) => void;
}

/** Sends the messages until the signal. More than one server can do this at the same time. */
export async function runWebhooks({ webhooks, toPrivate, signal, log }: WebhookJobs) {
  const active = new Set<Promise<void>>();
  let isLogged = false;
  /** One line tells it, until the database gives an answer again. */
  function logFailure({ code, name }: Error & { code?: string }) {
    if (!isLogged && !signal.aborted) log(`The webhooks have no database: ${code ?? name}`);
    isLogged = true;
  }

  async function deliver(message: WebhookMessage) {
    const outcome = await send(message, toPrivate, signal);
    // The message stays, and the next server sends it.
    if (signal.aborted && !isAccepted(outcome)) return;
    await webhooks.finish(message, outcome).catch(logFailure);
  }

  while (!signal.aborted) {
    try {
      const free = Math.min(MAX_AT_ONCE - active.size, MAX_NEW_AT_ONCE);
      const messages = free > 0 ? await webhooks.take(free) : [];
      for (const message of messages) {
        const done = deliver(message).finally(() => active.delete(done));
        active.add(done);
      }
      isLogged = false;
    } catch (error) {
      logFailure(error as Error);
    }
    await sleep(LOOK_FOR_MESSAGES_MS, undefined, { signal }).catch(() => {});
  }
  await Promise.all(active);
}
