-- Each key starts with store_id, so that the database refuses a reference between two stores.
-- Localized text is a JSON object from locale to text, so that a new locale is only new data.

create table store (
  id uuid primary key,
  default_locale text not null
);

create table market (
  store_id uuid not null references store on delete cascade,
  id text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  primary key (store_id, id)
);

create table product (
  store_id uuid not null references store on delete cascade,
  id text not null,
  handle jsonb,
  title jsonb not null,
  description jsonb not null,
  vendor text,
  product_type jsonb,
  tags text[] not null,
  images jsonb not null,
  metafields jsonb not null,
  primary key (store_id, id)
);

create table product_publication (
  store_id uuid not null,
  product_id text not null,
  market_id text not null,
  primary key (store_id, product_id, market_id),
  foreign key (store_id, product_id) references product on delete cascade,
  foreign key (store_id, market_id) references market on delete cascade
);

create table variant (
  store_id uuid not null,
  product_id text not null,
  id text not null,
  position integer not null,
  sku text,
  available boolean not null,
  options jsonb not null,
  primary key (store_id, product_id, id),
  foreign key (store_id, product_id) references product on delete cascade
);

-- The currency is here and not only in market, because a market can get more currencies later.
create table variant_price (
  store_id uuid not null,
  product_id text not null,
  variant_id text not null,
  market_id text not null,
  -- "numeric" also accepts NaN and infinity. NaN is larger than infinity.
  amount numeric not null check (amount >= 0 and amount < 'infinity'),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  compare_at numeric check (compare_at >= 0 and compare_at < 'infinity'),
  primary key (store_id, product_id, variant_id, market_id),
  foreign key (store_id, product_id, variant_id) references variant on delete cascade,
  foreign key (store_id, market_id) references market on delete cascade
);

create table collection (
  store_id uuid not null references store on delete cascade,
  id text not null,
  handle jsonb,
  title jsonb not null,
  description jsonb,
  primary key (store_id, id)
);

-- product_id has no foreign key, because a sync can deliver the collection before its products.
create table collection_product (
  store_id uuid not null,
  collection_id text not null,
  product_id text not null,
  position integer not null,
  primary key (store_id, collection_id, product_id),
  foreign key (store_id, collection_id) references collection on delete cascade
);
