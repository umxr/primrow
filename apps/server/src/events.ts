import { z } from "@hono/zod-openapi";
import { EVENT_DAYS } from "@primrow/core";
import { isUnique, storable } from "./http.ts";
import { isOnePlace, NOT_ONE_PLACE, placeFields } from "./place.ts";

const MAX_EVENTS = 20;
/** The products of an order. Together with the other events, they stay below the limit of a shopper. */
const MAX_ORDERED = 100;
export const MAX_LINES = 200;
const MAX_COUNT = 1_000_000;

/** Without a space and "@", so that it is not a name or an address. */
const product = () =>
  storable(200)
    .regex(/^[^\s@]+$/, "This is not the ID of a product")
    .openapi({ description: "The ID that the search gave" });
const quantity = () => z.number().int().min(1).max(MAX_COUNT);
const id = z.uuidv4().openapi({
  description: "A new random ID. A second attempt with the same ID does not count two times",
});

const Event = z.discriminatedUnion("type", [
  z.strictObject({
    id,
    type: z.literal("search"),
    text: storable(200)
      .refine((value) => value.trim() !== "", "The text is empty")
      .openapi({
        description:
          'Primrow does not keep a text with "@", or with a long number that finds nothing, because it can be personal',
      }),
    locale: storable(35).regex(/^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i, "This is not a language"),
    total: z.number().int().min(0).max(2_000_000_000).optional().openapi({
      description: "`total` of the answer. Absent when the shopper opened a suggestion",
    }),
    partial: z.boolean().optional().openapi({ description: "`partial` of the answer" }),
  }),
  z.strictObject({
    id,
    type: z.literal("click"),
    search: z.uuidv4().openapi({ description: "The `id` of the event of this search" }),
    product: product(),
    position: z.number().int().min(1).max(MAX_COUNT).openapi({
      description: "The place in the list, on all pages. The first product has 1",
    }),
  }),
  z.strictObject({ id, type: z.literal("cart"), product: product(), quantity: quantity() }),
  z.strictObject({
    id,
    type: z.literal("order"),
    currency: z
      .string()
      // A platform can have its own code, such as USDC.
      .regex(/^[A-Z]{3,4}$/)
      .openapi({
        description:
          'The code of ISO 4217. Primrow keeps an order in a currency that it does not know as "XXX"',
        example: "GBP",
      }),
    products: z
      .array(
        z.strictObject({
          product: product(),
          quantity: quantity(),
          amount: z
            .string()
            .regex(/^\d{1,12}(\.\d{1,4})?$/)
            .openapi({ description: "For all pieces together", example: "39.80" }),
        }),
      )
      .min(1)
      .max(MAX_ORDERED),
  }),
]);

/** The lines that these events need in the database. */
export const countLines = (events: z.infer<typeof Event>[]) =>
  events.reduce((sum, event) => sum + (event.type === "order" ? event.products.length : 1), 0);

export const NewEvents = z
  .strictObject({
    consent: z.literal(true).openapi({
      description: "Send events only when the shopper permits the analytics",
    }),
    session: z.uuidv4().openapi({
      description: "A random ID that ends with the visit. It must not tell who the shopper is",
    }),
    ...placeFields,
    events: z
      .array(Event)
      .min(1)
      .max(MAX_EVENTS)
      .refine((all) => isUnique(all.map((event) => event.id)), "Two events have the same ID"),
  })
  .refine(({ events }) => countLines(events) <= MAX_LINES, {
    path: ["events"],
    message: `The orders and the other events have more than ${MAX_LINES} lines together`,
  })
  .refine(isOnePlace, NOT_ONE_PLACE)
  .openapi("NewEvents");

export const EVENTS_DESCRIPTION = `The server keeps the events for ${EVENT_DAYS} days at most. It accepts each content type, because a browser asks for permission before it sends \`application/json\` to a different site.`;
