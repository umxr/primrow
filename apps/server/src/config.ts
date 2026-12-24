import type { AppRegistration } from "@primrow/shopify";
import { z } from "zod";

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

const encryptionKey = z.string().transform((text, context) => {
  const key = Buffer.from(text, "base64");
  if (key.length !== 32 || key.toString("base64") !== text) {
    context.addIssue("Use 32 bytes in base64. This command makes a key: openssl rand -base64 32");
  }
  return key;
});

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
    /** The number of proxies in front of the server. Absent when the owner did not tell it. */
    TRUSTED_PROXIES: optional(z.coerce.number().int().min(0).max(10)),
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
