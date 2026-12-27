-- The servers of a merchant that get a message for each publication.
create table webhook (
  id uuid primary key,
  store_id uuid not null references store on delete cascade,
  url text not null,
  -- Encrypted. The server needs it for each signature, so a hash is not sufficient.
  secret bytea not null,
  created_at timestamptz not null default clock_timestamp(),
  -- The attempts without success since the last success.
  failures integer not null default 0,
  -- While a server sends a message, this is the time when a different server can try again.
  next_attempt_at timestamptz not null default clock_timestamp(),
  last_attempt_at timestamptz,
  last_status integer,
  last_error text
);
create index on webhook (store_id);

-- The messages that wait. A message goes away after its success.
create table webhook_message (
  id uuid primary key,
  webhook_id uuid not null references webhook on delete cascade,
  -- The order of the publications, because each one locks its store.
  position bigint generated always as identity,
  body text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index on webhook_message (webhook_id, position);
