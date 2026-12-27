-- The collections whose order on Shopify comes from Primrow, with the order that the merchant wants.
-- Each row exists before the first change on Shopify, so that Primrow can always give the order back.
create table shopify_collection_order (
  shop text not null references shopify_shop on delete cascade,
  -- The Shopify ID, such as "gid://shopify/Collection/1".
  collection_id text collate "C" not null,
  -- The sort order that the merchant selected. On Shopify, the collection has the manual order now.
  sort_order text not null,
  -- The products in the order that the merchant gave them by hand. Only for the manual order.
  product_ids text[] collate "C",
  -- The hash of the order after our first change, until Shopify accepts that change. With a different
  -- order, the collection has no change of ours, and its order is the one of the merchant.
  first_change bytea,
  primary key (shop, collection_id),
  check ((sort_order = 'MANUAL') = (product_ids is not null))
);
