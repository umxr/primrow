/** This example has one market. A shop with more markets takes these values from the address. */
export const COUNTRY = "GB";
export const LOCALE = "en";

const toMoney = (currency: string) =>
  new Intl.NumberFormat(new Intl.Locale(LOCALE, { region: COUNTRY }), {
    style: "currency",
    currency,
  });
export const formatPrice = (amount: string, currency: string) =>
  toMoney(currency).format(Number(amount));

/** A field for a number cannot show a currency, so the page shows the two parts at different places. */
export function splitPrice(amount: number, currency: string) {
  const parts = toMoney(currency).formatToParts(amount);
  const join = (...types: string[]) =>
    parts.flatMap(({ type, value }) => (types.includes(type) ? [value] : [])).join("");
  return { symbol: join("currency"), number: join("integer", "decimal", "fraction") };
}
