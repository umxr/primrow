-- The prices that a merchant set in a price list, as the comparisons saw them. Shopify tells nobody
-- when one of them changes, so a comparison must know the last amount.
create table shopify_fixed_price (
  shop text not null references shopify_shop on delete cascade,
  price_list_id text collate "C" not null,
  -- Only the number of the Shopify ID, because Shopify gives the prices in the order of this number.
  variant_id bigint not null,
  product_id text collate "C" not null,
  amount numeric not null,
  compare_at numeric,
  primary key (shop, price_list_id, variant_id)
);

-- Where the next comparison continues to read the prices. Null before the first one.
alter table shopify_import add column price_position jsonb;
