/** More new connections at the same time can fill the queue of the system, and it then closes some. */
const MAX_OPEN = 50;

/** Sends many requests, and not more than 50 at the same time. */
export async function sendMany<T>(count: number, send: (id: number) => Promise<T>): Promise<T[]> {
  const answers: T[] = [];
  let next = 0;
  const work = async () => {
    for (let id = next++; id < count; id = next++) answers[id] = await send(id);
  };
  await Promise.all(Array.from({ length: Math.min(count, MAX_OPEN) }, work));
  return answers;
}
