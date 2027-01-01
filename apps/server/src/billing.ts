import { z } from "@hono/zod-openapi";

const plan = z.string().optional().openapi({
  example: "Basic",
  description: "The name of the plan. Absent when the server does not know this plan",
});
const url = z.string().openapi({
  description: "The page of the shop platform where the merchant selects or changes the plan",
});
const next = z.object({ plan }).optional().openapi({
  description: "The plan that replaces this one later. Absent when the merchant selected no other",
});
const time = (description: string) => z.iso.datetime().openapi({ description });

export const BillingAnswer = z
  .discriminatedUnion("state", [
    z.object({ state: z.literal("off") }),
    z.object({
      state: z.literal("unknown"),
      isStopped: z.literal(true).optional().openapi({
        description:
          "Only present while shoppers get no products. The store had no plan before the app lost its access, for example through an uninstall. Now the app has access again, and the stop stays until the platform tells a plan",
      }),
      url: url.optional(),
    }),
    z.object({
      state: z.literal("none"),
      stopsAt: time(
        "When the search for shoppers stops or stopped. It continues after this time while the platform does not confirm that the store has no plan",
      ),
      isStopped: z.boolean().openapi({
        description:
          "True when shoppers get no products now because the store has no plan. The search starts again with a plan",
      }),
      url,
    }),
    z.object({
      state: z.literal("trial"),
      plan,
      endsAt: time("The end of the trial"),
      next,
      url,
    }),
    z.object({
      state: z.literal("active"),
      plan,
      renewsAt: time(
        "The end of the present cycle. A change of the plan can wait until then. Absent when the platform told no time",
      ).optional(),
      next,
      url,
    }),
    z.object({
      state: z.literal("ending"),
      plan,
      endsAt: time("The end of the plan that the merchant cancelled"),
      url,
    }),
  ])
  .openapi("Billing", {
    description:
      '"off": the merchant does not pay for Primrow in a shop platform. "unknown": the platform did not tell the plan yet. "none": the merchant has no plan. "trial", "active" and "ending": the merchant has a plan, and "ending" is a plan that the merchant cancelled',
  });
export type BillingAnswer = z.infer<typeof BillingAnswer>;

export const BILLING_DESCRIPTION =
  "The shop platform takes the payment, and this is what it told last. Without a new answer of the platform, the last one stays. The maximums of the plan are in `/v1/usage`.";
