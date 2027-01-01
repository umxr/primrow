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

/** What a field for a price needs, because a field for a number cannot show a currency. */
export function describeCurrency(currency: string) {
  const money = toMoney(currency);
  const symbol = money.formatToParts(0).find(({ type }) => type === "currency")?.value ?? "";
  return {
    // The escudo has a symbol without a width in Cape Verde.
    symbol: /[\p{L}\p{S}]/u.test(symbol) ? symbol : currency,
    decimals: money.resolvedOptions().maximumFractionDigits,
  };
}
