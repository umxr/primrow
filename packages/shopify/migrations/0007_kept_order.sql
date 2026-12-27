-- A background job keeps the order on Shopify equal to the rules of the merchant.
alter table shopify_collection_order
  -- False when the merchant turned it off. The row goes away after Shopify has the old order again.
  add column is_wanted boolean not null default true,
  add column due_at timestamptz not null default now(),
  -- The hash of the order that Shopify has. Null when Shopify can have a different one.
  add column written bytea,
  add column written_at timestamptz,
  -- The last time that the server read the collection because Shopify told about a change.
  add column seen_at timestamptz,
  add column attempts integer not null default 0,
  add column failure text,
  -- Null until the job read the order of the merchant.
  alter column sort_order drop not null;
create index on shopify_collection_order (due_at);
