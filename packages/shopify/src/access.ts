/**
 * Selects an app registration that has access to the shop of the row `import`, and leaves out a shop
 * without access. A shop can have two of our apps, and the one of the last import can be gone.
 */
export const WITH_ACCESS = `
  cross join lateral (
    select client_id from shopify_installation
    where shop = import.shop and tokens is not null
    order by client_id = import.client_id desc
    limit 1
  ) installation`;
