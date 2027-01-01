import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { execute, Refusal } from "./shopify-graphql.ts";

/** The plan of one shop, with the names and the nulls of Shopify. */
export interface FalseSubscription {
  cancelAtEndOfCycle: boolean;
  trialEndsAt: string | null;
  currentBillingCycle: { endTime: string } | null;
  items: { handle: string | null }[];
  pendingUpdate: { items: { handle: string | null }[] } | null;
}

export interface FalsePartners {
  url: string;
  id: string;
  token: string;
  /** By the ID of the shop. A shop without one has no plan. */
  subscriptions: Map<string, FalseSubscription>;
  /** Each request with the correct token, with its time in milliseconds. */
  requests: { appId: unknown; shopId: unknown; at: number }[];
  /** Answers in place of the API. */
  fault?: ((response: ServerResponse) => unknown) | undefined;
  close(): Promise<void>;
}

/** Each false app has one number, and its handle is its client ID. */
export const appGid = (clientId: string) =>
  `gid://shopify/App/${createHash("sha256").update(clientId).digest().readUInt32BE()}`;

/** A server that answers as the Partner API does, only for the question about a plan. */
export async function startFalsePartners(): Promise<FalsePartners> {
  const server = createServer(async (request, response) => {
    const reply = (status: number, body: object) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    let text = "";
    for await (const chunk of request) text += chunk;
    const isKnown = request.headers["x-shopify-access-token"] === partners.token;
    if (!isKnown) return reply(401, { errors: "Invalid API key or access token" });
    if (request.url !== `/${partners.id}/api/2027-01/graphql.json`) return reply(404, {});
    const { query, variables } = JSON.parse(text);
    partners.requests.push({ ...variables, at: performance.now() });
    if (partners.fault) return partners.fault(response);
    try {
      const data = await execute(query, variables, {
        activeSubscription: ({ shopId }: { shopId: string }) =>
          partners.subscriptions.get(shopId) ?? null,
      });
      reply(200, { data });
    } catch (error) {
      const code = error instanceof Refusal ? error.code : "GRAPHQL_PARSE_FAILED";
      reply(200, { errors: [{ message: String(error), extensions: { code } }] });
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");

  const partners: FalsePartners = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    id: "4321",
    token: "prtapi_hidden-partner-token",
    subscriptions: new Map(),
    requests: [],
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, "close").catch(() => {});
    },
  };
  return partners;
}
