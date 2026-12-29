/**
 * A shop can have two of our apps, for example while a merchant moves to a different one. The app of the
 * last import does the work, also when a person opens the other one later. All parts must use this
 * order: with two different ones, each part removes the pixel that the other part keeps.
 */
export const WORKING_APP_FIRST =
  "shopify_installation.client_id = import.client_id desc nulls last, confirmed_at desc";

/**
 * Selects an app registration that has access to the shop of the row `import`, and leaves out a shop
 * without access. The app of the last import can be gone.
 */
export const WITH_ACCESS = `
  cross join lateral (
    select client_id from shopify_installation
    where shop = import.shop and tokens is not null
    order by ${WORKING_APP_FIRST}
    limit 1
  ) installation`;
