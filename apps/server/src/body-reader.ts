import type { Context } from "hono";
import { refuseTurn } from "./http.ts";

/** Is as large as the memory that a connection needs without a body. */
export const MAX_SMALL_BODY_BYTES = 10_000;
/** For a refused body that does not end. The server then closes the connection. */
const MAX_DISCARDED_BYTES = 10_000_000;
export const LARGE_REQUESTS = "large requests";

/** Why the server gives no body to the handler. */
type Refusal = "perOwner" | "total" | "tooLarge" | "incomplete";
interface Body {
  owner: string;
  buffer: Uint8Array<ArrayBuffer>;
  counted: number;
  refusal?: Refusal;
}

/**
 * Reads the bodies of requests, and limits the memory of all large ones together. A limit for one
 * body still permits a full memory, because a client can open many requests.
 *
 * Only bytes that arrived use the limits, because a client can promise a length and send nothing.
 * When there is no space, the body that started first must go, but only one of the owners with the most
 * memory that together use half of the space. An owner that uses less is thus safe from a few others.
 * Many owners together can still use all the space. To refuse only the owner with the most memory would
 * be wrong: when many owners hold small bodies, it is the one that works.
 */
export function createBodyReader(limits: { total: number; perOwner: number }) {
  const owners = new Map<string, number>();
  let used = 0;
  /** The large ones, in the sequence of their start. */
  const arriving = new Set<Body>();

  function count(body: Body, bytes: number) {
    const more = bytes - body.counted;
    body.counted = bytes;
    used += more;
    const own = usedBy(body.owner) + more;
    if (own > 0) owners.set(body.owner, own);
    else owners.delete(body.owner);
  }
  function refuse(body: Body, refusal: Refusal) {
    arriving.delete(body);
    body.refusal = refusal;
    body.buffer = new Uint8Array(0);
    count(body, 0);
  }
  function refuseFirst(refusal: Refusal, canGo: (body: Body) => boolean) {
    for (const body of arriving) {
      if (canGo(body)) {
        refuse(body, refusal);
        return true;
      }
    }
    return false;
  }
  const usedBy = (owner: string) => owners.get(owner) ?? 0;
  function makeSpace() {
    const most = Float64Array.from(owners.values()).sort();
    let first = most.length - 1;
    for (let sum = most[first] ?? 0; sum < used / 2; sum += most[first] ?? 0) first--;
    const least = most[first] ?? 0;
    // These owners can have only complete bodies.
    return (
      refuseFirst("total", ({ owner }) => usedBy(owner) >= least) ||
      refuseFirst("total", () => true)
    );
  }

  /** The full buffer uses memory, and not only the part with content. */
  function grow(body: Body, size: number, maxSize: number) {
    const grown = new Uint8Array(Math.min(maxSize, Math.max(size, body.buffer.byteLength * 2)));
    grown.set(body.buffer);
    body.buffer = grown;
    if (grown.byteLength <= MAX_SMALL_BODY_BYTES) return;
    arriving.add(body);
    count(body, grown.byteLength);
    // This body is one of those that can go, so there is always one.
    const isOwn = ({ owner }: Body) => owner === body.owner;
    while (usedBy(body.owner) > limits.perOwner) refuseFirst("perOwner", isOwn);
    while (used > limits.total && makeSpace());
  }

  return {
    /** The memory is in use until `end`. */
    async read(
      owner: string,
      stream: ReadableStream<Uint8Array>,
      maxSize: number,
    ): Promise<{ bytes: Uint8Array<ArrayBuffer>; end: () => void } | Refusal> {
      const body: Body = { owner, buffer: new Uint8Array(0), counted: 0 };
      let size = 0;
      let isComplete = false;
      const reader = stream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const start = size;
          size += value.byteLength;
          if (size > maxSize && !body.refusal) refuse(body, "tooLarge");
          if (!body.refusal && size > body.buffer.byteLength) grow(body, size, maxSize);
          if (!body.refusal) body.buffer.set(value, start);
          // The next request on the connection operates only after the server read the full body.
          else if (size > MAX_DISCARDED_BYTES) return body.refusal;
        }
        isComplete = !body.refusal;
      } catch {
        return "incomplete";
      } finally {
        arriving.delete(body);
        if (!isComplete) count(body, 0);
      }
      if (body.refusal) return body.refusal;
      return { bytes: body.buffer.subarray(0, size), end: () => count(body, 0) };
    },
  };
}

type BodyReader = ReturnType<typeof createBodyReader>;

/** Gives the body to the handler, or the answer that refuses it. Use `end` after the handler. */
export async function readBody(
  c: Context,
  reader: BodyReader,
  { owner, maxSize }: { owner: string; maxSize: number },
): Promise<{ end: () => void } | { refusal: Response }> {
  const read = await readAll(c, reader, owner, maxSize);
  if (typeof read === "object") return read;
  if (read === "tooLarge") {
    return { refusal: c.json({ error: "The request is too large" }, 413) };
  }
  if (read === "incomplete") {
    return { refusal: c.json({ error: "The request is not complete" }, 400) };
  }
  return { refusal: refuseTurn(c, read === "perOwner", LARGE_REQUESTS) };
}

async function readAll(c: Context, reader: BodyReader, owner: string, maxSize: number) {
  if (Number(c.req.header("content-length") ?? 0) > maxSize) return "tooLarge";
  const stream = c.req.raw.body;
  if (!stream) return { end: () => {} };
  const read = await reader.read(owner, stream, maxSize);
  // A handler can read a stream only one time. `bodyLimit` of Hono does the same.
  if (typeof read === "object") c.req.raw = new Request(c.req.raw, { body: read.bytes });
  return read;
}
