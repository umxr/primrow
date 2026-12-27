import { z } from "@hono/zod-openapi";

/** The place of the shopper decides the products and the prices. */
export const placeFields = {
  country: z
    .string()
    .regex(/^[A-Za-z0-9]{2}$/, 'A country has two letters, such as "GB"')
    .transform((code) => code.toUpperCase())
    .optional()
    .openapi({
      description:
        "The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries",
      example: "GB",
    }),
  market: z.string().min(1).max(200).optional().openapi({
    description: 'The ID of the market, if you know it. Send "country" or "market", and not both',
  }),
};
export type Place = { country?: string | undefined; market?: string | undefined };
export const isOnePlace = ({ country, market }: Place) =>
  (country === undefined) !== (market === undefined);
export const NOT_ONE_PLACE = {
  path: ["country"],
  message: 'Send "country" or "market", and not both',
};
