import { expect, it } from "vitest";
import { productsQuery } from "./items.ts";
import { chooseCountries, limitMetafields, type Plan, type ShopifyMarket } from "./plan.ts";

const market = (
  id: string,
  regions: Record<string, string>,
  baseCurrency?: string,
): ShopifyMarket => ({
  id,
  currencySettings: baseCurrency ? { baseCurrency: { currencyCode: baseCurrency } } : null,
  conditions: {
    regionsCondition: {
      regions: {
        nodes: Object.entries(regions).map(([code, currencyCode]) => ({
          code,
          currency: { currencyCode },
        })),
      },
    },
  },
});

it("chooses a country in the currency of the market, and in the fewest markets", () => {
  const planned = chooseCountries(
    [
      market("europe", { PL: "PLN", DE: "EUR", FR: "EUR" }, "EUR"),
      market("germany", { DE: "EUR" }, "EUR"),
      // Without settings, the currency of the most countries is the currency of the market.
      market("north", { SE: "SEK", FI: "EUR", EE: "EUR" }),
      // No country uses the base currency.
      market("switzerland", { CH: "CHF" }, "EUR"),
    ],
    "DE",
  );
  expect(planned).toEqual([
    { id: "europe", country: "FR", currency: "EUR", countries: ["FR", "PL"], isFallback: false },
    // The most specific market has the shoppers of a country, and of the backup region.
    { id: "germany", country: "DE", currency: "EUR", countries: ["DE"], isFallback: true },
    {
      id: "north",
      country: "FI",
      currency: "EUR",
      countries: ["EE", "FI", "SE"],
      isFallback: false,
    },
    { id: "switzerland", country: "CH", currency: "CHF", countries: ["CH"], isFallback: false },
  ]);
});

it("leaves out a market without a country", () => {
  const provinces = market("provinces", {});
  provinces.conditions?.regionsCondition?.regions.nodes.push({});
  expect(
    chooseCountries([
      provinces,
      { id: "all", currencySettings: null, conditions: null },
      market("uk", { GB: "GBP" }),
    ]),
  ).toMatchObject([{ id: "uk", country: "GB", currency: "GBP" }]);
});

it("leaves out the last metafields when the query is too large for Shopify", () => {
  const all: Plan = {
    locale: "en",
    translations: ["de", "fr", "es", "it", "nl"],
    publicationId: "publication",
    markets: [{ id: "uk", country: "GB", currency: "GBP", countries: ["GB"], isFallback: false }],
    priceLists: [],
    metafields: Array.from({ length: 1000 }, (_, i) => ({
      namespace: "custom",
      key: `field-${i}`,
      type: "single_line_text_field",
    })),
  };
  const { metafields } = limitMetafields(all);
  expect(metafields.length).toBeGreaterThan(100);
  expect(metafields).toEqual(all.metafields.slice(0, metafields.length));
  expect(productsQuery({ ...all, metafields }).length).toBeLessThan(65_535);

  const few = { ...all, metafields: metafields.slice(0, 100) };
  expect(limitMetafields(few)).toEqual(few);
});
