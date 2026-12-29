/**
 * Counts the bytes of the bodies that the server has in memory at the same time. Each limit for one
 * body still permits a full memory, because a client can open many requests.
 */
export function createBodyMemory(limits: { total: number; perOwner: number }) {
  const owners = new Map<string, number>();
  let used = 0;

  return {
    /** Gives a function that ends the use, or tells which limit has no space for this body. */
    hold(owner: string, bytes: number): (() => void) | "total" | "perOwner" {
      const own = owners.get(owner) ?? 0;
      if (own + bytes > limits.perOwner) return "perOwner";
      if (used + bytes > limits.total) return "total";
      owners.set(owner, own + bytes);
      used += bytes;
      return () => {
        used -= bytes;
        const rest = (owners.get(owner) ?? 0) - bytes;
        if (rest > 0) owners.set(owner, rest);
        else owners.delete(owner);
      };
    },
  };
}

export type BodyMemory = ReturnType<typeof createBodyMemory>;
