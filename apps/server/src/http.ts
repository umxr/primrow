import { type Hook, z } from "@hono/zod-openapi";
import type { Context, Env } from "hono";

/** Each error of the server has this shape. */
export const Failure = z.object({ error: z.string() }).openapi("Failure");
export const content = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
export const failure = (description: string) => ({ description, content: content(Failure) });

export const bearerTokenOf = (c: Context) =>
  /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];

/** The messages of zod name the field and the rule, and do not repeat the input. */
export const refuseInput: Hook<unknown, Env, string, unknown> = (result, c) => {
  if (result.success) return undefined;
  const problems = result.error.issues.map(({ path, message }) =>
    // A rule about the full body has no field.
    path.length ? `${path.join(".")}: ${message}` : message,
  );
  return c.json({ error: problems.join("; ") }, 400);
};

export const isUnique = (texts: string[]) => new Set(texts).size === texts.length;
/** Half of a character cannot be in an address, and the engine cannot find it. */
export const wellFormed = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => text.isWellFormed(), "The text has a broken character");
