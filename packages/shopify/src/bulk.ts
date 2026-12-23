import { type Graphql, networkErrorKind, refusedQuery, ShopifyError } from "./api.ts";

/** Starts to make a file with the result of the query, and gives the ID of the operation. */
export async function startOperation(graphql: Graphql, query: string): Promise<string> {
  const { bulkOperationRunQuery: result } = await graphql<{
    bulkOperationRunQuery: {
      bulkOperation: { id: string } | null;
      userErrors: { code: string | null }[];
    };
  }>(
    `mutation ($query: String!) {
      bulkOperationRunQuery(query: $query, groupObjects: true) {
        bulkOperation { id }
        userErrors { code }
      }
    }`,
    { query },
  );
  if (result.bulkOperation && result.userErrors.length === 0) return result.bulkOperation.id;
  throw refusedQuery(result.userErrors.map(({ code }) => code ?? "no code"));
}

export type Operation =
  | { state: "running" }
  /** The URL is absent when the result has no lines. */
  | { state: "completed"; lines: number; url: string | undefined }
  | { state: "failed"; code: string };

/** The file of a failed operation has only a part of the result, so we never read it. */
export async function readOperation(graphql: Graphql, id: string): Promise<Operation> {
  const { bulkOperation } = await graphql<{
    bulkOperation: {
      status: string;
      errorCode: string | null;
      objectCount: string;
      url: string | null;
    } | null;
  }>("query ($id: ID!) { bulkOperation(id: $id) { status errorCode objectCount url } }", { id });
  switch (bulkOperation?.status) {
    case "CREATED":
    case "RUNNING":
    case "CANCELING":
      return { state: "running" };
    case "COMPLETED":
      return {
        state: "completed",
        lines: Number(bulkOperation.objectCount),
        url: bulkOperation.url ?? undefined,
      };
    default:
      return {
        state: "failed",
        code: bulkOperation?.errorCode ?? bulkOperation?.status ?? "NOT_FOUND",
      };
  }
}

/** A silent connection can stay open for a long time, so we stop it after this time. */
const STALL_MS = 30_000;

/**
 * Gives the bytes of a file from this position. The URL is a secret, and is not on the server of
 * Shopify, so a request must not have the access token and an error must not contain the URL.
 */
export async function* download(
  url: string,
  offset: number,
  signal: AbortSignal,
  stallMs = STALL_MS,
): AsyncGenerator<Uint8Array> {
  const stop = new AbortController();
  /** Only a wait for the server counts, because the database can also be slow. */
  const inTime = async <T>(work: Promise<T>): Promise<T> => {
    const timer = setTimeout(() => stop.abort(), stallMs);
    return work.finally(() => clearTimeout(timer));
  };
  try {
    const response = await inTime(
      fetch(url, {
        headers: {
          // The position is in the file without compression.
          "accept-encoding": "identity",
          ...(offset > 0 && { range: `bytes=${offset}-` }),
        },
        signal: AbortSignal.any([signal, stop.signal]),
      }),
    );
    const isAtEnd = response.status === 416;
    if (isAtEnd) return;
    if (!response.ok || !response.body) {
      // For example, the URL is too old. Then only a new import can help.
      throw new ShopifyError(`Shopify refused a download with ${response.status}`, response.status);
    }
    // A server that ignores the range sends the full file.
    let surplus = response.status === 206 ? 0 : offset;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await inTime(reader.read());
      if (done) return;
      if (value.length > surplus) yield value.subarray(surplus);
      surplus = Math.max(0, surplus - value.length);
    }
  } catch (error) {
    if (error instanceof ShopifyError) throw error;
    throw new ShopifyError(`A download stopped: ${networkErrorKind(error)}`);
  } finally {
    stop.abort();
  }
}

export interface Line {
  id: string;
  __parentId?: string;
  [field: string]: unknown;
}

/** One item of the file, with the lines of its connections. */
export interface Group {
  id: string;
  root: Line;
  children: Line[];
  /** The position in the file after the group. */
  end: number;
}

const NEWLINE = "\n".charCodeAt(0);

async function* readLines(chunks: AsyncIterable<Uint8Array>, offset: number) {
  let end = offset;
  const toLine = (bytes: Buffer) => {
    end += bytes.length;
    return { text: bytes.toString(), end };
  };
  let rest = Buffer.alloc(0);
  for await (const chunk of chunks) {
    const bytes = Buffer.concat([rest, chunk]);
    let start = 0;
    let next = bytes.indexOf(NEWLINE) + 1;
    while (next > 0) {
      yield toLine(bytes.subarray(start, next));
      start = next;
      next = bytes.indexOf(NEWLINE, start) + 1;
    }
    rest = bytes.subarray(start);
  }
  if (rest.length > 0) yield toLine(rest);
}

/** PostgreSQL does not accept a zero byte, or one half of a surrogate pair. JSON escapes both. */
const NEEDS_REPAIR = /\\u(0000|d[89a-f])/i;
const repair = (_key: string, value: unknown) =>
  typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value;

const parseLine = (text: string): Line =>
  NEEDS_REPAIR.test(text) ? JSON.parse(text, repair) : JSON.parse(text);

/**
 * Gives each item of a JSONL file that starts at this position. An item is complete only when the
 * next one starts or the file ends, so a download that breaks gives no part of an item.
 */
export async function* readGroups(
  chunks: AsyncIterable<Uint8Array>,
  offset: number,
): AsyncGenerator<Group> {
  let group: Group | undefined;
  for await (const { text, end } of readLines(chunks, offset)) {
    const line = parseLine(text);
    if (line.__parentId === undefined) {
      if (group) yield group;
      group = { id: line.id, root: line, children: [], end };
    } else if (group?.id === line.__parentId) {
      group.children.push(line);
      group.end = end;
    } else {
      throw new Error("The file has a line that does not follow its parent");
    }
  }
  if (group) yield group;
}
