import { z } from "@hono/zod-openapi";

const count = (description: string) => z.number().int().openapi({ description });

export const StoreUsage = z
  .object({
    products: count("The products of the store now, also the ones that shoppers cannot see"),
    months: z
      .array(
        z.object({
          month: z.string().openapi({ example: "2027-01", description: "A month in UTC" }),
          searches: count("The pages of a search"),
          collections: count("The pages of a collection"),
          suggestions: count("The answers with suggestions while a shopper writes"),
        }),
      )
      .openapi({
        description: "The newest one is first. A month without a use is not in the list",
      }),
    plan: z
      .object({
        name: z.string().openapi({ example: "Basic" }),
        maxProducts: count("The maximum number of products"),
        maxSearches: count("The maximum number of `searches` in one month"),
        searches: count("The `searches` of the present month in UTC"),
      })
      .optional()
      .openapi({
        description:
          "What the operator of the server agreed with the merchant, or the plan for which the merchant pays. The search does not stop above it. Absent for a store without a maximum",
      }),
  })
  .openapi("StoreUsage");

export const USAGE_DESCRIPTION =
  "Each correct answer for a shopper counts, also the next page of a list and a page with a filter. A preview, the draft of the rules, a refused request and a request that the client cancels do not count. The numbers have all shoppers, and a new search is in them after some seconds.";
