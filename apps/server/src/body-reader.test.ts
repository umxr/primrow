import { expect, it } from "vitest";
import { createBodyReader } from "./body-reader.ts";

const KB = 1000;
/** A body that arrives when the test sends its parts. */
function arrive(
  bodies: ReturnType<typeof createBodyReader>,
  owner: string,
  { maxSize = 1000 * KB, size = 0 } = {},
) {
  let parts!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      parts = controller;
    },
  });
  const body = {
    result: bodies.read(owner, stream, maxSize),
    /** Waits until the server read the part. */
    async send(bytes: number, value = 1) {
      parts.enqueue(new Uint8Array(bytes).fill(value));
      await new Promise((resolve) => setImmediate(resolve));
      return body;
    },
    close() {
      parts.close();
      return body.result;
    },
    fail: () => parts.error(new Error("The client went away")),
  };
  return body.send(size);
}
async function complete(body: Awaited<ReturnType<typeof arrive>>) {
  const read = await body.close();
  if (typeof read === "string") throw new Error(read);
  return read;
}

it("gives the parts of a body as one", async () => {
  const body = await arrive(createBodyReader({ total: 100 * KB, perOwner: 100 * KB }), "a");
  await body.send(3, 7);
  await body.send(12 * KB, 8);
  await body.send(5 * KB, 9);
  const { bytes } = await complete(body);
  expect(bytes.byteLength).toBe(17 * KB + 3);
  expect([bytes[2], bytes[3], bytes[12 * KB + 2], bytes[12 * KB + 3]]).toEqual([7, 8, 8, 9]);
});

it("drops the body that started first when one owner has too many", async () => {
  const bodies = createBodyReader({ total: 1000 * KB, perOwner: 50 * KB });
  const other = await arrive(bodies, "b", { size: 20 * KB });
  const first = await arrive(bodies, "a", { size: 20 * KB });
  const second = await arrive(bodies, "a", { size: 20 * KB });
  // More bytes do not make it newer, because a client that wants to hold it can always send some.
  await first.send(1);
  const third = await arrive(bodies, "a", { size: 20 * KB });
  await first.send(20 * KB);
  expect(await first.close()).toBe("perOwner");
  for (const body of [second, third, other]) (await complete(body)).end();
});

it("drops the body that started first when all owners together have too many", async () => {
  const bodies = createBodyReader({ total: 50 * KB, perOwner: 50 * KB });
  const [first, second, third] = [
    await arrive(bodies, "a", { size: 20 * KB }),
    await arrive(bodies, "b", { size: 20 * KB }),
    await arrive(bodies, "c", { size: 20 * KB }),
  ];
  expect(await first.close()).toBe("total");
  await complete(second);
  await complete(third);
});

it("keeps an older body of an owner that uses little, and drops the one of a large owner", async () => {
  const bodies = createBodyReader({ total: 100 * KB, perOwner: 100 * KB });
  const small = await arrive(bodies, "small", { size: 20 * KB });
  const large = [];
  for (let count = 0; count < 8; count++) {
    large.push(await arrive(bodies, "large", { size: 20 * KB }));
  }
  await complete(small);
  const results = await Promise.all(large.map((body) => body.close()));
  expect(results.filter((result) => result === "total")).toHaveLength(4);
  expect(results.slice(0, 4)).toEqual(Array(4).fill("total"));
});

it("keeps the largest owner when many others hold small bodies for a longer time", async () => {
  const bodies = createBodyReader({ total: 200 * KB, perOwner: 200 * KB });
  const held = [];
  for (let id = 0; id < 9; id++) {
    held.push(await arrive(bodies, `held ${id}`, { size: (id % 2 ? 11 : 20) * KB }));
  }
  const large = [];
  for (let count = 0; count < 3; count++) {
    large.push(await arrive(bodies, "large", { size: 30 * KB }));
  }
  for (const body of large) (await complete(body)).end();
  expect(await held[0]?.close()).toBe("total");
});

it("keeps the older body of a usual owner when many others use less", async () => {
  const bodies = createBodyReader({ total: 500 * KB, perOwner: 500 * KB });
  for (let id = 0; id < 10; id++) await arrive(bodies, `small ${id}`, { size: 11 * KB });
  const usual = await arrive(bodies, "usual", { size: 40 * KB });
  const large = [];
  for (let count = 0; count < 12; count++) {
    large.push(await arrive(bodies, "large", { size: 50 * KB }));
  }
  await complete(usual);
  expect(await large[0]?.close()).toBe("total");
});

it("drops as many bodies as a large one needs", async () => {
  const together = createBodyReader({ total: 100 * KB, perOwner: 100 * KB });
  const held = [];
  for (let id = 0; id < 8; id++) held.push(await arrive(together, `held ${id}`, { size: 11 * KB }));
  await complete(await arrive(together, "large", { size: 45 * KB }));
  for (const body of held.slice(0, 3)) expect(await body.close()).toBe("total");
  for (const body of held.slice(3)) await complete(body);

  const alone = createBodyReader({ total: 1000 * KB, perOwner: 50 * KB });
  const own = [];
  for (let count = 0; count < 4; count++) own.push(await arrive(alone, "a", { size: 11 * KB }));
  await complete(await arrive(alone, "a", { size: 39 * KB }));
  for (const body of own.slice(0, 3)) expect(await body.close()).toBe("perOwner");
  for (const body of own.slice(3)) await complete(body);
});

it("finds the owners with the most memory in each sequence of their start", async () => {
  const bodies = createBodyReader({ total: 90 * KB, perOwner: 90 * KB });
  for (const owner of ["a", "b"]) await complete(await arrive(bodies, owner, { size: 20 * KB }));
  const small = await arrive(bodies, "small", { size: 11 * KB });
  const large = await arrive(bodies, "large", { size: 45 * KB });
  await complete(small);
  expect(await large.close()).toBe("total");
});

it("stays below the limit when the owner with the most memory has only complete bodies", async () => {
  const bodies = createBodyReader({ total: 50 * KB, perOwner: 50 * KB });
  const large = await complete(await arrive(bodies, "a", { size: 40 * KB }));
  expect(await (await arrive(bodies, "b", { size: 20 * KB })).close()).toBe("total");
  large.end();
  await complete(await arrive(bodies, "b", { size: 20 * KB }));
});

it("keeps complete bodies until their end, and refuses the new one", async () => {
  const bodies = createBodyReader({ total: 50 * KB, perOwner: 50 * KB });
  const reads = [];
  for (const owner of ["a", "b"]) {
    reads.push(await complete(await arrive(bodies, owner, { size: 20 * KB })));
  }
  expect(await (await arrive(bodies, "c", { size: 20 * KB })).close()).toBe("total");
  // A second end changes nothing.
  reads[0]?.end();
  reads[0]?.end();
  await complete(await arrive(bodies, "c", { size: 20 * KB }));
  expect(await (await arrive(bodies, "d", { size: 20 * KB })).close()).toBe("total");
});

it("gives the memory back after each body that does not arrive", async () => {
  const bodies = createBodyReader({ total: 50 * KB, perOwner: 50 * KB });
  const complete1 = await complete(await arrive(bodies, "a", { size: 20 * KB }));
  for (let time = 0; time < 5; time++) {
    const broken = await arrive(bodies, "a", { size: 30 * KB });
    broken.fail();
    expect(await broken.result).toBe("incomplete");
    const large = await arrive(bodies, "a", { size: 25 * KB, maxSize: 30 * KB });
    await large.send(6 * KB);
    expect(await large.close()).toBe("tooLarge");
  }
  await complete(await arrive(bodies, "a", { size: 30 * KB }));
  complete1.end();
});

it("does not count a small body", async () => {
  const bodies = createBodyReader({ total: 20 * KB, perOwner: 20 * KB });
  await complete(await arrive(bodies, "a", { size: 20 * KB }));
  await complete(await arrive(bodies, "a", { size: 10 * KB }));
  expect(await (await arrive(bodies, "a", { size: 10 * KB + 1 })).close()).toBe("perOwner");
});

it("counts the memory of a body that arrives in small parts", async () => {
  const bodies = createBodyReader({ total: 1000 * KB, perOwner: 35 * KB });
  const body = await arrive(bodies, "a", { size: 10 * KB });
  // The buffer now has 20 kB, and it gets 40 kB for the next part.
  await body.send(1);
  await body.send(10 * KB);
  expect(await body.close()).toBe("perOwner");
});

it("stops to read a refused body that does not end", async () => {
  const bodies = createBodyReader({ total: 100 * KB, perOwner: 100 * KB });
  const body = await arrive(bodies, "a", { size: 30 * KB, maxSize: 20 * KB });
  await body.send(10_000 * KB);
  expect(await body.result).toBe("tooLarge");
});
