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
  const markets = [
    market("europe", { PL: "PLN", DE: "EUR", FR: "EUR" }, "EUR"),
    market("germany", { DE: "EUR" }, "EUR"),
    // Without settings, the currency of the most countries is the currency of the market.
    market("north", { SE: "SEK", FI: "EUR", EE: "EUR" }),
    // No country uses the base currency.
    market("switzerland", { CH: "CHF" }, "EUR"),
  ];
  const planned = [
    { id: "europe", country: "FR", currency: "EUR", countries: ["DE", "FR", "PL"] },
    { id: "germany", country: "DE", currency: "EUR", countries: ["DE"] },
    { id: "north", country: "EE", currency: "EUR", countries: ["EE", "FI", "SE"] },
    { id: "switzerland", country: "CH", currency: "CHF", countries: ["CH"] },
  ];
  expect(chooseCountries(markets)).toEqual(planned);
  expect(chooseCountries(markets.toReversed()), "the order of Shopify").toEqual(planned);
});

it("prefers a country whose shoppers are in the market", () => {
  const countriesOf = (...markets: ShopifyMarket[]) =>
    Object.fromEntries(chooseCountries(markets).map(({ id, country }) => [id, country]));
  // "World" is larger than "Eurozone", so it does not have the shoppers in France.
  expect(
    countriesOf(
      market("eurozone", { DE: "EUR", FR: "EUR" }, "EUR"),
      market("germany", { DE: "EUR" }, "EUR"),
      market("world", { FR: "EUR", US: "USD", CA: "CAD" }, "EUR"),
    ),
  ).toEqual({ eurozone: "FR", germany: "DE", world: "CA" });
  // Of two equal markets, the lowest ID wins. The other one has no shopper.
  expect(countriesOf(market("b", { DE: "EUR" }), market("a", { DE: "EUR" }))).toEqual({
    a: "DE",
    b: "DE",
  });
  // Germany gives the prices of a different market, but Poland has the other currency.
  expect(
    countriesOf(
      market("europe", { DE: "EUR", PL: "PLN" }, "EUR"),
      market("germany", { DE: "EUR" }, "EUR"),
    ),
  ).toEqual({ europe: "PL", germany: "DE" });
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
    markets: [{ id: "uk", country: "GB", currency: "GBP", countries: ["GB"] }],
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
