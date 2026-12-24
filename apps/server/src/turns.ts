export interface TurnLimits {
  /** All tasks that run at the same time. */
  total: number;
  perStore: number;
  perClient: number;
}

export interface TurnOwner {
  storeId: string;
  /** Absent for many shoppers together. Only the limit of the store then applies. */
  client?: string | undefined;
}

interface Line {
  running: number;
}
interface ClientLine extends Line {
  limit: "perClient" | "perStore";
  /** Each one starts its task. */
  waiting: (() => void)[];
}
interface StoreLine extends Line {
  /** The name is undefined for many shoppers together. */
  clients: Map<string | undefined, ClientLine>;
}

/** The task did not start in time. */
export class NoTurnError extends Error {
  /** False when the tasks of other clients are the reason. */
  readonly isOwnFault: boolean;
  constructor(isOwnFault: boolean) {
    super("The task got no turn");
    this.isOwnFault = isOwnFault;
  }
}

/**
 * The limits for an engine with this number of processors. More searches at the same time do not
 * make the engine faster, but each one becomes slower. One store cannot take the last places.
 */
export function limitsFor(engineProcessors: number): TurnLimits {
  // The client of the engine opens 64 connections. One store must leave some of them free.
  const processors = Math.min(44, engineProcessors);
  const share = Math.ceil(processors / 3);
  const perStore = Math.max(6, processors);
  return {
    total: perStore + Math.max(2, share),
    perStore,
    perClient: Math.min(4, Math.max(2, share)),
  };
}

/** The line with the fewest tasks. The first one had its last turn before the others. */
function shortest<K, T extends Line>(lines: Map<K, T>, canStart: (line: T) => boolean) {
  let best: [K, T] | undefined;
  for (const [name, line] of lines) {
    if ((!best || line.running < best[1].running) && canStart(line)) best = [name, line];
  }
  return best;
}

/** Puts the line behind the others. */
function toEnd<K, T>(lines: Map<K, T>, name: K, line: T) {
  lines.delete(name);
  lines.set(name, line);
}

/**
 * Shares the engine between the stores, and the part of a store between its clients. A free place
 * goes to the one that uses the fewest places, so a client with many tasks waits only for itself.
 */
export function createTurns(limits: TurnLimits, maxWaitMs: number) {
  const stores = new Map<string, StoreLine>();
  let running = 0;

  const nextClient = (store: StoreLine) =>
    store.running < limits.perStore
      ? shortest(store.clients, ({ waiting, running, limit }) => {
          return waiting.length > 0 && running < limits[limit];
        })
      : undefined;

  function startNext() {
    while (running < limits.total) {
      const [storeId, store] = shortest(stores, (store) => !!nextClient(store)) ?? [];
      const [name, client] = (store && nextClient(store)) ?? [];
      if (storeId === undefined || !store || !client) return;
      for (const line of [store, client]) line.running++;
      running++;
      toEnd(stores, storeId, store);
      toEnd(store.clients, name, client);
      client.waiting.shift()?.();
    }
  }

  return {
    changeLimits(next: TurnLimits) {
      Object.assign(limits, next);
      startNext();
    },

    async take<T>({ storeId, client: name }: TurnOwner, task: () => Promise<T>): Promise<T> {
      const store: StoreLine = stores.get(storeId) ?? { running: 0, clients: new Map() };
      stores.set(storeId, store);
      const client = store.clients.get(name) ?? {
        running: 0,
        limit: name === undefined ? "perStore" : "perClient",
        waiting: [],
      };
      store.clients.set(name, client);
      /** The server can get requests from millions of addresses. */
      const forget = () => {
        if (client.running + client.waiting.length === 0) store.clients.delete(name);
        if (store.clients.size === 0) stores.delete(storeId);
      };

      const turn = Promise.withResolvers<void>();
      client.waiting.push(turn.resolve);
      startNext();
      if (client.waiting.includes(turn.resolve)) {
        const timer = setTimeout(() => {
          client.waiting.splice(client.waiting.indexOf(turn.resolve), 1);
          turn.reject(new NoTurnError(client.running >= limits[client.limit]));
          forget();
        }, maxWaitMs);
        await turn.promise.finally(() => clearTimeout(timer));
      }
      try {
        return await task();
      } finally {
        for (const line of [store, client]) line.running--;
        running--;
        forget();
        startNext();
      }
    },
  };
}

export type Turns = ReturnType<typeof createTurns>;
