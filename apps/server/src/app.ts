import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

/** Resolves when the dependency is available. Rejects when it is not. */
export type DependencyCheck = () => Promise<void>;

export interface AppDependencies {
  checks: Record<string, DependencyCheck>;
  onCheckError?: (name: string, error: unknown) => void;
  checkTimeoutMs?: number;
}

const Readiness = z
  .object({
    ready: z.boolean(),
    dependencies: z.record(z.string(), z.enum(["up", "down"])),
  })
  .openapi("Readiness");

const json = { "application/json": { schema: Readiness } };

const healthRoute = createRoute({
  method: "get",
  path: "/healthz",
  summary: "Tell if the server process operates",
  responses: { 200: { description: "The process operates" } },
});

const readyRoute = createRoute({
  method: "get",
  path: "/readyz",
  summary: "Tell if the server and its dependencies can process requests",
  responses: {
    200: { description: "All dependencies are available", content: json },
    503: { description: "One or more dependencies are not available", content: json },
  },
});

function withTimeout(check: DependencyCheck, ms: number): Promise<void> {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error(`No answer after ${ms} ms`)), ms);
  return Promise.race([check(), promise]).finally(() => clearTimeout(timer));
}

export function createApp({ checks, onCheckError, checkTimeoutMs = 2000 }: AppDependencies) {
  const app = new OpenAPIHono();

  app.openapi(healthRoute, (c) => c.body(null, 200));

  app.openapi(readyRoute, async (c) => {
    const entries = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          await withTimeout(check, checkTimeoutMs);
          return [name, "up"] as const;
        } catch (error) {
          onCheckError?.(name, error);
          return [name, "down"] as const;
        }
      }),
    );
    const ready = entries.every(([, status]) => status === "up");
    return c.json({ ready, dependencies: Object.fromEntries(entries) }, ready ? 200 : 503);
  });

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: "Primrow API", version: "0.0.0" },
  });

  return app;
}
