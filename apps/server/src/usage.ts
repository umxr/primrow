import { z } from "@hono/zod-openapi";

const count = (description: string) => z.number().int().openapi({ description });

export const StoreUsage = z
  .object({
    products: count("The products of the store now"),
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
  })
  .openapi("StoreUsage");

export const USAGE_DESCRIPTION =
  "Each correct answer for a shopper counts, also the next page of a list and a page with a filter. A preview, the draft of the rules and a refused request do not count. The numbers have all shoppers, and a new search is in them after some seconds.";
