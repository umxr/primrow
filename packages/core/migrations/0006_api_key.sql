create table api_key (
  id uuid primary key,
  store_id uuid not null references store on delete cascade,
  type text not null check (type in ('public', 'secret')),
  name text not null,
  -- The SHA-256 hash of the key, for the lookup. The key is random, so nobody can guess it from this.
  hash bytea not null unique,
  -- The source of a page shows a public key, so the merchant can also read it here. We never store a
  -- secret key.
  public_key text,
  created_at timestamptz not null default clock_timestamp(),
  check ((type = 'public') = (public_key is not null))
);
create index on api_key (store_id);
