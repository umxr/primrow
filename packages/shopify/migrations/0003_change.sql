alter table shopify_import
  -- The settings of the shop that the last import read. Null before the first import has them.
  add column plan jsonb,
  -- The clock before the start of the last bulk query, so its data is not older than this.
  add column reads_since timestamptz,
  add column next_import_at timestamptz not null default now(),
  add column next_comparison_at timestamptz not null default now(),
  -- The next comparison looks at each item that changed since then. Null before the first import is done.
  add column compare_since timestamptz;

-- The first regular import gives a plan to each import that is already done.
update shopify_import
set plan = state->'plan', state = state - 'plan', reads_since = started_at
where state ? 'plan';

-- Each product or collection that Shopify told us about. A server reads it again and saves it. The
-- row stays for some time after that, so that an import does not replace the item with older data.
create table shopify_change (
  shop text not null references shopify_shop on delete cascade,
  -- The Shopify ID, such as "gid://shopify/Product/1".
  item_id text collate "C" not null,
  -- A new webhook for the item gives a new revision, so that a read from before it does not count.
  revision uuid not null default gen_random_uuid(),
  marked_at timestamptz not null default clock_timestamp(),
  -- Null when no work remains.
  due_at timestamptz default clock_timestamp(),
  -- The server that reads the item moves this time forward. After a crash, it passes.
  claimed_until timestamptz,
  -- The number of failures since the last webhook.
  attempts integer not null default 0,
  -- The clock before the read that the catalog has. Null when no read is in the catalog.
  read_at timestamptz,
  -- The last change of the item that this read found. Null when Shopify did not have the item.
  updated_at timestamptz,
  primary key (shop, item_id)
);
create index on shopify_change (shop, marked_at) where due_at is not null;
