import { z } from "@hono/zod-openapi";
import { EVENT_DAYS, type SearchNumbers, type SearchReport, TOTAL_MONTHS } from "@primrow/core";
import { storable } from "./http.ts";

const DAY_MS = 86_400_000;
const USUAL_DAYS = 30;
/** All days that the server keeps. */
const MAX_DAYS = 800;

const count = (description: string) => z.number().int().openapi({ description });
const rate = (description: string) =>
  z
    .number()
    .nullable()
    .openapi({ description: `${description}, from 0 to 1`, example: 0.25 });
const Numbers = z.object({
  searches: count("A text counts one time in a visit, and again after midnight in UTC"),
  withoutResults: count("The searches that found no product"),
  partial: count("The searches whose products have only some of the words"),
  suggestions: count("The suggestions that the shoppers opened. They are not in `searches`"),
  clicked: count("The searches with a click on a product"),
  carted: count("The searches whose product came into the cart"),
  ordered: count("The searches whose product the shopper ordered"),
  clickRate: rate("`clicked` for each search"),
  cartRate: rate("`carted` for each search"),
  conversionRate: rate("`ordered` for each search"),
  revenue: z
    .array(z.object({ currency: z.string(), amount: z.string().openapi({ example: "39.80" }) }))
    .openapi({ description: "For the ordered products of a search or a suggestion" }),
});
const FIRST_DAY = "2020-01-01";
const day = z.iso
  .date()
  .refine((value) => value >= FIRST_DAY, `The first possible day is ${FIRST_DAY}`)
  .openapi({ example: "2027-01-31" });
export const Report = z
  .object({
    from: day,
    to: day,
    total: Numbers.openapi("SearchNumbers"),
    days: z.array(
      Numbers.extend({
        day,
        incomplete: z.boolean().openapi({
          description:
            "The store had its maximum number of events on this day, so the numbers are too small",
        }),
      }),
    ),
    texts: z.array(Numbers.extend({ text: z.string() })),
  })
  .openapi("SearchReport");

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;
const before = (to: string, days: number) =>
  new Date(Date.parse(to) - days * DAY_MS).toISOString().slice(0, 10);

export const ReportParameters = z
  .object({
    from: day.optional().openapi({
      description: `The first day, in UTC. Without it, the report has ${USUAL_DAYS} days`,
    }),
    to: day.optional().openapi({ description: "The last day, in UTC. Without it, today" }),
    market: storable(200).optional().openapi({ description: "The ID of a market" }),
    only: z.literal("withoutResults").optional().openapi({
      description: "Gives only the texts that found no product",
    }),
    limit: z.coerce.number().int().min(1).max(1000).default(100).openapi({
      description: "The number of texts. The most frequent ones are first",
    }),
  })
  .transform(({ to = before(new Date().toISOString(), 0), from, ...others }) => ({
    ...{ ...others, to, from: from ?? before(to, USUAL_DAYS - 1) },
  }))
  .refine(({ from, to }) => from <= to, { path: ["from"], message: "The first day is too late" })
  .refine(({ from, to }) => daysBetween(from, to) < MAX_DAYS, {
    path: ["from"],
    message: `A report has ${MAX_DAYS} days at most`,
  });

export const REPORT_DESCRIPTION = `The numbers have only the shoppers who permit the analytics. The server counts new events every 10 minutes and keeps the totals for ${TOTAL_MONTHS} months. An order goes to the last click on the same product in the same visit, and to the day of its search. \`texts\` does not have the texts that can contain personal data, but \`total\` and \`days\` count them. For days that are more than ${EVENT_DAYS} days old, the numbers of a text can be too small, because the server then removes texts with few uses, and a text with very many lines.`;

function withRates<Row extends SearchNumbers>(numbers: Row) {
  const { searches, clicked, carted, ordered } = numbers;
  const rateOf = (part: number) =>
    searches > 0 ? Math.round((part / searches) * 10_000) / 10_000 : null;
  return {
    ...numbers,
    clickRate: rateOf(clicked),
    cartRate: rateOf(carted),
    conversionRate: rateOf(ordered),
  };
}
export const toReportAnswer = ({ total, days, texts }: SearchReport) => ({
  total: withRates(total),
  days: days.map(withRates),
  texts: texts.map(withRates),
});
