/** This example has one market. A shop with more markets takes these values from the address. */
export const COUNTRY = "GB";
export const LOCALE = "en";

export const formatPrice = (amount: string, currency: string) =>
  new Intl.NumberFormat(new Intl.Locale(LOCALE, { region: COUNTRY }), {
    style: "currency",
    currency,
  }).format(Number(amount));
