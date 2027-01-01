import type { Plan } from "@primrow/core";
import type { AppRegistration } from "@primrow/shopify";
import { z } from "zod";
import { isPlanName, readMaximum } from "./plan-limits.ts";

/** Docker Compose gives an empty text for a setting that does not exist. */
const optional = <T extends z.ZodType>(type: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), type.optional());

/** The admin page contains the client ID, so it can have only these characters. */
const APP_REGISTRATION = /^([\w-]+):([^\s:,]+)$/;

const shopifyApps = z.string().transform((text, context): AppRegistration[] => {
  const apps = text.split(",").map((entry) => {
    const [, clientId = "", secret = ""] = APP_REGISTRATION.exec(entry.trim()) ?? [];
    return { clientId, secret };
  });
  if (apps.some(({ secret }) => !secret)) {
    context.addIssue("Use clientId:secret, with a comma between two apps");
  }
  return apps;
});

const PLAN_HANDLE = /^[\w-]{1,100}$/;

/** By the handle of each plan in Shopify. */
const shopifyPlans = z.string().transform((text, context) => {
  const plans = new Map<string, Plan>();
  for (const entry of text.split(",")) {
    const [handle = "", name = "", products = "", searches = "", ...others] = entry
      .trim()
      .split(":");
    const [maxProducts, maxSearches] = [readMaximum(products), readMaximum(searches)];
    const isComplete = PLAN_HANDLE.test(handle) && isPlanName(name) && others.length === 0;
    if (!isComplete || !maxProducts || !maxSearches) {
      context.addIssue("Use handle:name:products:searches, with a comma between two plans");
      return z.NEVER;
    }
    if (plans.has(handle)) {
      context.addIssue("Use each handle only one time");
      return z.NEVER;
    }
    plans.set(handle, { name, maxProducts, maxSearches });
  }
  return plans;
});

const encryptionKey = z.string().transform((text, context) => {
  const key = Buffer.from(text, "base64");
  if (key.length !== 32 || key.toString("base64") !== text) {
    context.addIssue("Use 32 bytes in base64. This command makes a key: openssl rand -base64 32");
  }
  return key;
});

/** Only the origin, because a cookie and the header Origin know nothing else. */
const publicUrl = z.url({ protocol: /^https?$/ }).transform((text, context) => {
  const { origin, protocol, hostname, href } = new URL(text);
  if (href !== `${origin}/`) context.addIssue("Use only the origin, without a path");
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
  if (protocol === "http:" && !isLocal) context.addIssue("Use https");
  return origin;
});

/** An address, or a name with an address in "<" and ">". */
const EMAIL_FROM = /^([^<>\r\n]*<[^\s<>@]+@[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+)$/;

/**
 * All of these settings are necessary for the sign-in without a platform. Without the number of proxies,
 * all people can look like one client, and one stranger can use up the limit of all.
 */
const SIGN_IN = ["SMTP_URL", "EMAIL_FROM", "PUBLIC_URL", "TRUSTED_PROXIES"] as const;
/** These have a purpose without the sign-in, so they do not need the other settings. */
const NOT_ONLY_FOR_SIGN_IN = ["PUBLIC_URL", "TRUSTED_PROXIES"];

const GOOGLE = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

/** The app of the App Store, for which Shopify takes the payment. */
const BILLING = [
  "SHOPIFY_PAID_APP",
  "SHOPIFY_PARTNER_ID",
  "SHOPIFY_PARTNER_TOKEN",
  "SHOPIFY_PLANS",
] as const;

const schema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    OPENSEARCH_URL: z.url({ protocol: /^https?$/ }),
    /** Folder with the built admin application. Empty in development, where Vite serves it. */
    ADMIN_DIR: z.string().optional(),
    /** Absent on a server that does not use Shopify. */
    SHOPIFY_APPS: optional(shopifyApps),
    ENCRYPTION_KEY: optional(encryptionKey),
    /** The client ID of one of the apps. */
    SHOPIFY_PAID_APP: optional(z.string()),
    SHOPIFY_PARTNER_ID: optional(
      z.string().regex(/^\d{1,20}$/, "Use the number of the organization"),
    ),
    SHOPIFY_PARTNER_TOKEN: optional(
      z.string().regex(/^[\x21-\x7e]+$/, "Use the access token, without a space"),
    ),
    SHOPIFY_PLANS: optional(shopifyPlans),
    /** The number of proxies in front of the server. Absent when the owner did not tell it. */
    TRUSTED_PROXIES: optional(z.coerce.number().int().min(0).max(10)),
    /** For one store and one day in UTC. */
    MAX_EVENTS_PER_DAY: optional(z.coerce.number().int().min(1000).max(100_000_000)).transform(
      (value) => value ?? 200_000,
    ),
    /** For all stores together. This limits the use of the disk, and the reports lose nothing. */
    MAX_KEPT_EVENTS: optional(z.coerce.number().int().min(10_000).max(100_000_000_000)).transform(
      (value) => value ?? 20_000_000,
    ),
    /** For a server whose merchants are all known, because a webhook can then reach its network. */
    WEBHOOKS_TO_PRIVATE_ADDRESSES: optional(z.enum(["true", "false"])),
    /** The address of this server in a browser. */
    PUBLIC_URL: optional(publicUrl),
    SMTP_URL: optional(z.url({ protocol: /^smtps?$/, hostname: /./ })),
    /** For example "Primrow <primrow@example.com>". */
    EMAIL_FROM: optional(z.string().regex(EMAIL_FROM, "Use an address")),
    /** For the sign-in with Google, which also needs the settings for the sign-in by email. */
    GOOGLE_CLIENT_ID: optional(z.string()),
    GOOGLE_CLIENT_SECRET: optional(z.string()),
  })
  .superRefine((settings, context) => {
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = settings;
    const names = GOOGLE_CLIENT_ID || GOOGLE_CLIENT_SECRET ? [...SIGN_IN, ...GOOGLE] : SIGN_IN;
    const present = names.filter((name) => settings[name] !== undefined);
    const reason = present.find((name) => !NOT_ONLY_FOR_SIGN_IN.includes(name));
    if (!reason) return;
    for (const name of names.filter((name) => !present.includes(name))) {
      const help =
        name === "TRUSTED_PROXIES"
          ? ". Use the number of proxies in front of the server, or 0"
          : "";
      const message = `Necessary, because ${reason} has a value${help}`;
      context.addIssue({ code: "custom", path: [name], message });
    }
  })
  .superRefine(({ SHOPIFY_APPS, ENCRYPTION_KEY }, context) => {
    if (!SHOPIFY_APPS === !ENCRYPTION_KEY) return;
    const [missing, present] = SHOPIFY_APPS
      ? ["ENCRYPTION_KEY", "SHOPIFY_APPS"]
      : ["SHOPIFY_APPS", "ENCRYPTION_KEY"];
    context.addIssue({
      code: "custom",
      path: [missing],
      message: `Necessary, because ${present} has a value`,
    });
  })
  .superRefine((settings, context) => {
    const reason = BILLING.find((name) => settings[name] !== undefined);
    if (!reason) return;
    const { SHOPIFY_APPS: apps, SHOPIFY_PAID_APP: paidApp } = settings;
    for (const name of [...BILLING, "SHOPIFY_APPS"] as const) {
      if (settings[name] !== undefined) continue;
      const message = `Necessary, because ${reason} has a value`;
      context.addIssue({ code: "custom", path: [name], message });
    }
    if (apps && paidApp && !apps.some(({ clientId }) => clientId === paidApp)) {
      const message = "Use the client ID of an app in SHOPIFY_APPS";
      context.addIssue({ code: "custom", path: ["SHOPIFY_PAID_APP"], message });
    }
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Show names and reasons only. Values can contain passwords.
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration\n${problems.join("\n")}`);
  }
  return result.data;
}
