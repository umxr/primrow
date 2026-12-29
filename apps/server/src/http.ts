import { type Hook, z } from "@hono/zod-openapi";
import type { Context, Env } from "hono";

/** Each error of the server has this shape. */
export const Failure = z.object({ error: z.string() }).openapi("Failure");
export const content = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
export const failure = (description: string) => ({ description, content: content(Failure) });

/** Only for a caller with a valid key or session. The text must not name the store. */
export const refuseAfterRemoval = (c: Context) =>
  c.json(
    {
      error:
        "The merchant removed Primrow from this store. To use it again, open Primrow on your e-commerce platform",
    },
    403,
  );

export const bearerTokenOf = (c: Context) =>
  /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];

const RETRY_TURN_AFTER_S = 1;
/** For a task that gets no turn or no memory. The other clients can be the reason. */
export function refuseTurn(c: Context, isOwnFault: boolean, tasks: string) {
  c.header("Retry-After", String(RETRY_TURN_AFTER_S));
  return isOwnFault
    ? c.json({ error: `Too many ${tasks} at the same time` }, 429)
    : c.json({ error: "The service is busy. Try again later." }, 503);
}

/** A small body can have thousands of faults, and the answer is then much larger than the body. */
const MAX_FAULTS = 100;
/** The messages of zod name the field and the rule, and do not repeat the input. */
export const problemsOf = ({ issues }: Pick<z.ZodError, "issues">) =>
  issues
    .slice(0, MAX_FAULTS)
    .map(({ path, message }) =>
      // A rule about the full body has no field.
      path.length ? `${path.join(".")}: ${message}` : message,
    )
    .join("; ");

export const refuseInput: Hook<unknown, Env, string, unknown> = (result, c) =>
  result.success ? undefined : c.json({ error: problemsOf(result.error) }, 400);

/** Gives undefined for a body that is not JSON. The content type has no function here. */
export const readJson = (c: Context): Promise<unknown> => c.req.json().catch(() => undefined);

export const isUnique = (texts: string[]) => new Set(texts).size === texts.length;
/** Half of a character cannot be in an address, and the engine cannot find it. */
export const wellFormed = (max: number) =>
  z
    .string()
    .min(1, "The text is empty")
    .max(max, `The text can have ${max} characters at most`)
    .refine((text) => text.isWellFormed(), "The text has a broken character");
/** PostgreSQL cannot use a text with the character 0. */
export const storable = (max: number) =>
  wellFormed(max).refine((text) => !text.includes("\0"), "The text has a broken character");
