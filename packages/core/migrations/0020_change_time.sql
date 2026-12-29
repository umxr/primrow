-- Since when the search index does not have the last state of the product, for the operator of the
-- server. A later save keeps it, because the index then still waits. The first default is a constant,
-- because PostgreSQL then does not write each row again.
alter table product_change add column first_marked_at timestamptz not null default now();
alter table product_change alter column first_marked_at set default clock_timestamp();
