-- What the shoppers did, only with their consent. It has no data that tells who a shopper is.
create table event (
  store_id uuid not null references store on delete cascade,
  -- The storefront makes it, so that a second attempt does not count two times.
  id uuid not null,
  -- An order has one line for each product, and all others have only the line 0.
  line smallint not null,
  at timestamptz not null default clock_timestamp(),
  -- A random ID that ends with the visit.
  session uuid not null,
  market_id text not null,
  type text not null check (type in ('search', 'click', 'cart', 'order')),
  -- Absent when it can contain personal data.
  text text,
  locale text,
  -- The products that the search found, and if they have only some of the words.
  total integer,
  partial boolean,
  -- The search with the product of the click, and the place of this product.
  search_id uuid,
  position integer,
  product_id text,
  quantity integer,
  -- For all pieces together.
  amount numeric,
  currency text,
  primary key (store_id, id, line)
);
-- For the deletion of old events.
create index on event (at);
