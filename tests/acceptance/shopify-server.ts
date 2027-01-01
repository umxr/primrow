import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { appGid } from "./partner-server.ts";
import { type Entity, execute, executeBulk, Refusal } from "./shopify-graphql.ts";
import { gid, listMembers, type TestCollection, type TestStore, toRoot } from "./shopify-store.ts";

/** A person who can sign in to the Shopify admin of a store. */
export interface StaffMember {
  first_name: string;
  last_name: string;
  email: string;
  email_verified: boolean;
  account_owner: boolean;
}

/** What Shopify keeps for one app of a store. */
interface AppOfShop {
  /** The metafields of the installation of the app, such as "primrow.connection". */
  appMetafields: Record<string, string>;
  /** While it is false, the app has no permission to change products and collections. */
  canWrite: boolean;
  /**
   * The permission for a pixel and for the events of the shoppers. Shopify gives the two together, but
   * a text is the only one that the app has.
   */
  canReadEvents: boolean | string;
  /** The settings are JSON, as the pixel in the storefront gets them. */
  pixel?: { id: string; settings: string } | undefined;
  pixelWrites: number;
  refusesPixel: boolean;
  /** Shopify takes a permission away only after this promise. */
  beforeRevoke?: (() => Promise<void>) | undefined;
}

/**
 * One store on the false Shopify, with the faults that a test wants. Almost all tests have one app, so
 * the store also has the parts of this app.
 */
export interface FalseShop extends AppOfShop {
  /** Such as "gid://shopify/Shop/1". */
  id: string;
  store: TestStore;
  /** By user ID. The user "1" owns the account. */
  staff: Record<string, StaffMember>;
  /** While it is true, Shopify does not tell who a person is. */
  hidesStaff: boolean;
  /** The owner of an app must ask Shopify for access to bulk operations. */
  hasBulkAccess: boolean;
  /** Error codes for the next requests that ask for the progress of a bulk operation. */
  refusals: string[];
  /** The number of the next queries that Shopify refuses because the app sent too many. */
  throttled: number;
  /** The time in milliseconds before each answer to a query. */
  latency: number;
  /** The time in milliseconds before Shopify gives new tokens for a refresh token. */
  refreshMs: number;
  /** The number of the requests with a refresh token. */
  refreshes: number;
  /** While it is true, no bulk operation completes. Its file has the data from its start. */
  isHeld: boolean;
  /** The number of the next bulk operations that fail. */
  failures: number;
  /** The next download that sends this part of its file stops, with a closed or a silent connection. */
  fault?: { after: number; type: "close" | "silence" } | undefined;
  /** While it is true, Shopify gives everything but the fixed prices. */
  refusesPrices: boolean;
  /** The size of each page of fixed prices that the app asked for. */
  pricePages: number[];
  /** The ID of the collection for each page of its products that the app asked for. */
  collectionPages: number[];
  /** The number of the requests that read or changed them. */
  metafieldReads: number;
  metafieldWrites: number;
  refusesMetafields: boolean;
  /** The number of moves in each request that changes the order of a collection. */
  reorders: number[];
  /**
   * Runs at each page of the products of a collection. A change is then only in the next page. The
   * answer waits for its promise.
   */
  onCollectionPage?: (() => unknown) | undefined;
  /** The time in milliseconds that Shopify needs for the moves of one request. */
  reorderMs: number;
  /** The number of the next changes of a collection that Shopify does without an answer. */
  lostAnswers: number;
  /** Each app that is not the first one of the store, by its client ID. */
  otherApps: Record<string, AppOfShop>;
  operations: Operation[];
  downloads: { operation: Operation; start: number; headers: IncomingMessage["headers"] }[];
}

interface Operation {
  id: string;
  query: string;
  status: "CREATED" | "RUNNING" | "COMPLETED" | "FAILED";
  file: string;
  signature: string;
  roots: number;
  objects: number;
}

export interface FalseShopify {
  url: string;
  /** All tokens and signatures that the false Shopify gave. */
  secrets: string[];
  /** Each query that the false Shopify refused because it is wrong. */
  mistakes: string[];
  addShop(domain: string, store: TestStore): FalseShop;
  close(): Promise<void>;
}

const LINES_BETWEEN_PAUSES = 1000;
/** The real Shopify needed less than 4 seconds for two moves. */
const REORDER_MS = 50;
const EVENT_SCOPES = ["write_pixels", "read_customer_events"];
const OPTIONAL_SCOPES = ["write_products", ...EVENT_SCOPES];

export async function startFalseShopify(): Promise<FalseShopify> {
  const folder = await mkdtemp(join(tmpdir(), "primrow-shopify-"));
  const shops = new Map<string, FalseShop>();
  const secrets: string[] = [];
  const mistakes: string[] = [];
  /** The app of each access token. */
  const owners = new Map<string, string>();
  /** Each access token and refresh token that operates, with its app and its shop. */
  const alive = new Map<string, string>();
  const firstApps = new Map<FalseShop, string>();
  function appOf(shop: FalseShop, clientId?: string): AppOfShop {
    if (!clientId) return shop;
    if (!firstApps.has(shop)) firstApps.set(shop, clientId);
    if (firstApps.get(shop) === clientId) return shop;
    shop.otherApps[clientId] ??= {
      ...{ appMetafields: {}, canWrite: false, canReadEvents: false },
      ...{ pixelWrites: 0, refusesPixel: false },
    };
    return shop.otherApps[clientId];
  }
  const secret = (prefix: string) => {
    const value = prefix + randomBytes(16).toString("hex");
    secrets.push(value);
    return value;
  };

  /** Writes the file of the operation. A large store needs some time, as on the real Shopify. */
  async function run(shop: FalseShop, operation: Operation, lines: Iterable<Entity>) {
    const isFailure = shop.failures > 0;
    if (isFailure) shop.failures--;
    async function* write() {
      let text = "";
      for (const line of lines) {
        if (!line.__parentId) operation.roots++;
        operation.objects++;
        text += `${JSON.stringify(line)}\n`;
        if (operation.objects % LINES_BETWEEN_PAUSES === 0) {
          yield text;
          text = "";
        }
        // A failed operation has a file with only a part of the data.
        if (isFailure && operation.objects === 2) break;
      }
      yield text;
    }
    await pipeline(write, createWriteStream(operation.file));
    while (shop.isHeld) await sleep(20);
    operation.status = isFailure ? "FAILED" : "COMPLETED";
  }

  function toOperation(operation: Operation): Entity {
    const { id, status, objects, roots, signature } = operation;
    const link = `${url}/bulk/${id.split("/").at(-1)}?signature=${signature}`;
    return {
      __typename: "BulkOperation",
      id,
      type: "QUERY",
      status,
      errorCode: status === "FAILED" ? "INTERNAL_SERVER_ERROR" : null,
      query: operation.query,
      // GraphQL gives a large number as a text.
      objectCount: String(objects),
      rootObjectCount: String(roots),
      url: status === "COMPLETED" && objects > 0 ? link : null,
      partialDataUrl: status === "FAILED" ? link : null,
    };
  }

  /** The changes of the order of a collection, by their ID. */
  const jobs = new Map<string, { shop: FalseShop; collection: number; isDone: boolean }>();

  /** The mutations of a collection. Each one changes the time of the collection. */
  function toCollectionChanges(shop: FalseShop, app: AppOfShop): Entity {
    const refuse = (message: string) => ({
      job: null,
      collection: null,
      userErrors: [{ field: ["id"], message }],
    });
    function find(id: unknown) {
      if (!app.canWrite) throw new Refusal("Access denied", "ACCESS_DENIED");
      return shop.store.collections.find((each) => gid("Collection", each.id) === id);
    }
    function change(id: number, changes: Partial<TestCollection>) {
      const { store } = shop;
      const collections = store.collections.map((each) =>
        each.id === id ? { ...each, ...changes, updatedAt: new Date() } : each,
      );
      shop.store = { ...store, collections };
    }
    return {
      job: ({ id }: Record<string, unknown>) => {
        const job = jobs.get(String(id));
        return job ? { id, done: job.isDone } : null;
      },
      collectionUpdate: ({ input }: Record<string, unknown>) => {
        const { id, sortOrder } = input as { id: string; sortOrder: string };
        if (!sortOrder) throw new Refusal("Expected sortOrder to not be null", "INVALID_VARIABLE");
        const collection = find(id);
        if (!collection) return refuse("Collection does not exist");
        // As the real Shopify, the change to the manual order keeps the order that shoppers see.
        const members = listMembers(shop.store, collection).map((product) => product.id);
        change(collection.id, {
          sortOrder,
          ...(sortOrder === "MANUAL" && { productIds: members }),
        });
        return { collection: { id, sortOrder }, userErrors: [] };
      },
      collectionReorderProducts: ({ id, moves }: Record<string, unknown>) => {
        const collection = find(id);
        if (!collection) return refuse("Collection does not exist");
        if ((collection.sortOrder ?? "MANUAL") !== "MANUAL") {
          return refuse("Can't reorder products unless collection is manually sorted");
        }
        const all = moves as { id: string; newPosition: unknown }[];
        const isWrong = all.some(({ newPosition }) => !/^\d+$/.test(String(newPosition)));
        if (isWrong || all.length === 0 || all.length > 250) {
          throw new Refusal("Use 1 to 250 moves, with a position from 0", "INVALID");
        }
        const isRunning = [...jobs.values()].some(
          (job) => job.shop === shop && job.collection === collection.id && !job.isDone,
        );
        if (isRunning) {
          throw new Refusal("A job for this collection is not complete", "INVALID");
        }
        shop.reorders.push(all.length);
        const job = { shop, collection: collection.id, isDone: false };
        const jobId = gid("Job", randomBytes(6).readUIntBE(0, 6));
        jobs.set(jobId, job);
        setTimeout(() => {
          const present = find(id)?.productIds ?? [];
          const productIds = [...present];
          for (const { id: productId, newPosition } of all) {
            const from = productIds.findIndex((each) => gid("Product", each) === productId);
            if (from < 0) continue;
            productIds.splice(Number(newPosition), 0, ...productIds.splice(from, 1));
          }
          change(collection.id, { productIds });
          job.isDone = true;
        }, shop.reorderMs);
        return { job: { id: jobId, done: false }, userErrors: [] };
      },
    };
  }

  /** An app has not more than one pixel in a shop. */
  function toPixelChanges(app: AppOfShop): Entity {
    const refuse = (code: string) => ({ userErrors: [{ code, message: "The test wants this" }] });
    function find(id?: unknown) {
      if (!app.canReadEvents) throw new Refusal("Access denied", "ACCESS_DENIED");
      if (!app.pixel || (id && id !== app.pixel.id)) {
        throw new Refusal("No web pixel was found for this app", "RESOURCE_NOT_FOUND");
      }
      return app.pixel;
    }
    function write(id: string, { webPixel }: Record<string, unknown>) {
      app.pixelWrites++;
      const settings = JSON.parse((webPixel as { settings: string }).settings);
      const isWrong = !settings.url || !settings.key || Object.keys(settings).length !== 2;
      if (app.refusesPixel || isWrong) return refuse("INVALID_SETTINGS");
      app.pixel = { id, settings: JSON.stringify(settings) };
      return { userErrors: [] };
    }
    return {
      webPixel: () => find(),
      webPixelCreate: (input: Record<string, unknown>) => {
        if (app.canReadEvents !== true) throw new Refusal("Access denied", "ACCESS_DENIED");
        return app.pixel ? refuse("TAKEN") : write(gid("WebPixel", app.pixelWrites + 1), input);
      },
      webPixelUpdate: (input: Record<string, unknown>) => write(find(input.id).id, input),
      webPixelDelete: ({ id }: Record<string, unknown>) => {
        find(id);
        if (app.refusesPixel) return refuse("UNABLE_TO_DELETE");
        app.pixel = undefined;
        return { userErrors: [] };
      },
      appRevokeAccessScopes: ({ scopes }: Record<string, unknown>) => {
        const isOptional = (scope: string) => OPTIONAL_SCOPES.includes(scope);
        if (!(scopes as string[]).every(isOptional)) return refuse("CANNOT_REVOKE_REQUIRED_SCOPES");
        if ((scopes as string[]).includes("write_products")) app.canWrite = false;
        if (EVENT_SCOPES.some((scope) => (scopes as string[]).includes(scope))) {
          app.canReadEvents = false;
        }
        return { userErrors: [] };
      },
    };
  }

  const scopesOf = ({ canWrite, canReadEvents }: AppOfShop) => [
    ...["read_products", "read_locales", "read_markets", "read_translations", "read_publications"],
    ...(canWrite ? ["write_products"] : []),
    ...EVENT_SCOPES.filter((scope) => canReadEvents === true || canReadEvents === scope),
  ];

  function toOperations(shop: FalseShop, app: AppOfShop, clientId = ""): Entity {
    const find = ({ id }: Record<string, unknown>) => {
      const refusal = shop.refusals.shift();
      if (refusal) throw new Refusal("The test wants this", refusal);
      const operation = shop.operations.find((candidate) => candidate.id === id);
      return operation ? toOperation(operation) : null;
    };
    const INSTALLATION = gid("AppInstallation", 1);
    return {
      currentAppInstallation: () => ({
        id: INSTALLATION,
        app: { id: appGid(clientId), handle: clientId },
        accessScopes: scopesOf(app).map((handle) => ({ handle })),
        metafield: ({ namespace, key }: Record<string, unknown>) => {
          shop.metafieldReads++;
          const value = app.appMetafields[`${namespace}.${key}`];
          return value === undefined ? null : { value };
        },
      }),
      metafieldsSet: ({ metafields }: Record<string, unknown>) => {
        shop.metafieldWrites++;
        for (const { ownerId, namespace, key, type, value } of metafields as Entity[]) {
          if (shop.refusesMetafields || ownerId !== INSTALLATION || type !== "json") {
            return { userErrors: [{ code: "INVALID", message: "Wrong metafield" }] };
          }
          // Shopify writes the JSON again.
          app.appMetafields[`${namespace}.${key}`] = JSON.stringify(JSON.parse(`${value}`));
        }
        return { userErrors: [] };
      },
      bulkOperation: find,
      node: find,
      bulkOperationRunQuery: ({ query, groupObjects }: Record<string, unknown>) => {
        if (!shop.hasBulkAccess) throw new Refusal("Access denied", "ACCESS_DENIED");
        const lines = executeBulk(String(query), groupObjects === true, toRoot(shop.store));
        const number = randomBytes(6).readUIntBE(0, 6);
        const operation: Operation = {
          id: gid("BulkOperation", number),
          query: String(query),
          status: "RUNNING",
          file: join(folder, `${number}.jsonl`),
          signature: secret("signature-"),
          roots: 0,
          objects: 0,
        };
        shop.operations.push(operation);
        run(shop, operation, lines).catch((error) => {
          mistakes.push(String(error));
          operation.status = "FAILED";
        });
        return {
          bulkOperation: { ...toOperation(operation), status: "CREATED", url: null },
          userErrors: [],
        };
      },
    };
  }

  async function download(request: IncomingMessage, response: ServerResponse, path: URL) {
    for (const shop of shops.values()) {
      const operation = shop.operations.find(({ id }) => id.endsWith(path.pathname.slice(5)));
      if (!operation) continue;
      if (path.searchParams.get("signature") !== operation.signature) break;
      const { size } = await stat(operation.file);
      const start = Number(/^bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1] ?? 0);
      shop.downloads.push({ operation, start, headers: request.headers });
      if (start >= size) {
        response.writeHead(416, { "content-range": `bytes */${size}` }).end();
        return;
      }
      response.writeHead(request.headers.range ? 206 : 200, {
        "content-type": "application/jsonl",
        "content-length": size - start,
        ...(request.headers.range && { "content-range": `bytes ${start}-${size - 1}/${size}` }),
      });
      const { fault } = shop;
      const end = fault ? Math.floor(size * fault.after) : size;
      if (!fault || end <= start) {
        await pipeline(createReadStream(operation.file, { start }), response);
        return;
      }
      shop.fault = undefined;
      const part = createReadStream(operation.file, { start, end: end - 1 });
      await pipeline(part, response, {
        end: false,
      });
      if (fault.type === "close") response.destroy();
      return;
    }
    response.writeHead(403).end();
  }

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const path = new URL(request.url ?? "", "http://shopify");
    if (path.pathname.startsWith("/bulk/")) return download(request, response, path);
    let text = "";
    for await (const chunk of request) text += chunk;
    const reply = (status: number, body: object) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

    const domain = String(request.headers["x-test-shop"]);
    const shop = shops.get(domain);
    if (!shop) return reply(404, { errors: "Not Found" });
    // Only the tests use this address.
    if (path.pathname === "/test/uninstall") {
      for (const [token, owner] of alive) {
        if (owner === `${text} ${domain}`) alive.delete(token);
      }
      return reply(200, {});
    }
    if (path.pathname === "/admin/oauth/access_token") {
      const wanted = new URLSearchParams(text);
      if (wanted.get("requested_token_type")?.endsWith(":online-access-token")) {
        if (shop.hidesStaff) return reply(503, {});
        const claims = Buffer.from(wanted.get("subject_token")?.split(".")[1] ?? "", "base64url");
        const id = String(JSON.parse(claims.toString()).sub);
        const scope = "read_products";
        return reply(200, {
          access_token: secret("shpat_"),
          scope,
          expires_in: 86_399,
          associated_user_scope: scope,
          associated_user: { id: Number(id), locale: "en", collaborator: false, ...shop.staff[id] },
        });
      }
      const clientId = wanted.get("client_id") ?? undefined;
      const old = wanted.get("refresh_token");
      if (old && !alive.has(old)) return reply(401, { error: "invalid_grant" });
      if (old) {
        shop.refreshes++;
        if (shop.refreshMs > 0) await sleep(shop.refreshMs, undefined, { ref: false });
      }
      const [accessToken, refreshToken] = [secret("shpat_"), secret("shprt_")];
      if (clientId) owners.set(accessToken, clientId);
      for (const token of [accessToken, refreshToken]) alive.set(token, `${clientId} ${domain}`);
      return reply(200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        scope: scopesOf(appOf(shop, clientId)).join(","),
        expires_in: 3600,
        refresh_token_expires_in: 7_776_000,
      });
    }
    const token = String(request.headers["x-shopify-access-token"]);
    if (!alive.has(token)) {
      return reply(401, { errors: "Invalid API key or access token" });
    }
    const app = appOf(shop, owners.get(token));
    const { query, variables = {} } = JSON.parse(text);
    try {
      if (shop.latency > 0) await sleep(shop.latency);
      if (shop.throttled > 0) {
        shop.throttled--;
        throw new Refusal("Throttled", "THROTTLED");
      }
      if (String(query).includes("appRevokeAccessScopes")) await app.beforeRevoke?.();
      let hold: unknown;
      const store = toRoot(
        shop.store,
        (first) => {
          shop.pricePages.push(first);
          if (shop.refusesPrices) throw new Refusal("Access denied", "ACCESS_DENIED");
        },
        (id) => {
          shop.collectionPages.push(id);
          hold = shop.onCollectionPage?.();
        },
      );
      const operations = toOperations(shop, app, owners.get(token));
      const node = ({ id }: { id: string }) =>
        (id.includes("BulkOperation") ? operations : store).node;
      const root = {
        ...store,
        shop: { ...(store.shop as Entity), id: shop.id },
        ...operations,
        ...toCollectionChanges(shop, app),
        ...toPixelChanges(app),
        node: (args: { id: string }) => (node(args) as (args: object) => unknown)(args),
      };
      const data = await execute(query, variables, root);
      await hold;
      if (shop.lostAnswers > 0 && String(query).startsWith("mutation")) {
        shop.lostAnswers--;
        response.destroy();
        return;
      }
      reply(200, { data });
    } catch (error) {
      const code = error instanceof Refusal ? error.code : "GRAPHQL_PARSE_FAILED";
      const isExpected = ["ACCESS_DENIED", "THROTTLED", "RESOURCE_NOT_FOUND"].includes(code);
      if (!isExpected) mistakes.push(`${error}`);
      reply(200, { errors: [{ message: String(error), extensions: { code } }] });
    }
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => response.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    secrets,
    mistakes,
    addShop(domain, store) {
      const shop: FalseShop = {
        id: gid("Shop", shops.size + 1),
        store,
        staff: {
          "1": {
            first_name: "Olive",
            last_name: "Owner",
            email: "olive@example.com",
            email_verified: true,
            account_owner: true,
          },
        },
        hidesStaff: false,
        hasBulkAccess: true,
        refusals: [],
        throttled: 0,
        latency: 0,
        refreshMs: 0,
        refreshes: 0,
        isHeld: false,
        failures: 0,
        refusesPrices: false,
        pricePages: [],
        collectionPages: [],
        operations: [],
        downloads: [],
        appMetafields: {},
        metafieldReads: 0,
        metafieldWrites: 0,
        refusesMetafields: false,
        reorders: [],
        reorderMs: REORDER_MS,
        lostAnswers: 0,
        canWrite: true,
        canReadEvents: false,
        pixelWrites: 0,
        refusesPixel: false,
        otherApps: {},
      };
      shops.set(domain, shop);
      return shop;
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await rm(folder, { recursive: true, force: true });
    },
  };
}
