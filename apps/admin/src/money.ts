/** The app is in English, so the currency has its usual English form. */
export const formatPrice = (amount: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(amount);
