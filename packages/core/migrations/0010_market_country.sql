-- A storefront knows the country of a shopper, but not the ID of the market.
alter table market
  add column countries text[] not null default '{}',
  -- The market for each country that is in no market.
  add column is_fallback boolean not null default false;
