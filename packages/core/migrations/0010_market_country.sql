-- A storefront knows the country of a shopper, but not the ID of the market. More than one market can
-- have a country, and a new market has no products before its import.
alter table market
  -- Null when the platform does not have the market now. Its row stays until the end of the import.
  add column countries text[] default '{}',
  -- The market has all its products when the search index has the changes up to this revision. Null
  -- before the first import of all products. The markets from before this column have their products.
  add column complete_at bigint default 0;
alter table market alter column complete_at drop default;
alter table store
  -- The shoppers from a country without a market get the market of this country.
  add column fallback_country text,
  -- The market that the shoppers of each country had before the last change of the markets.
  add column old_markets jsonb;
-- The first revision that the search index does not have. A later save changes only `revision`. It has no
-- value in the rows from before this column.
alter table product_change add column waiting_since bigint;
