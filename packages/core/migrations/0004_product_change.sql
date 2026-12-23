-- A later save of a product has a higher revision, so that the search index can refuse old data. The
-- first default is a constant, because PostgreSQL then does not write each row again.
create sequence product_revision;
alter table product add column revision bigint not null default 0;
alter table product alter column revision set default nextval('product_revision');

-- The products that the search index must read again. The transaction that saves or removes a product
-- also writes its row here, so that no change gets lost. The products from before this table need no
-- row, because the first build of an index reads all products.
create table product_change (
  store_id uuid not null references store on delete cascade,
  -- No foreign key, because the row of a removed product must stay.
  product_id text collate "C" not null,
  revision bigint not null,
  primary key (store_id, product_id)
);
create index on product_change (store_id, revision);
