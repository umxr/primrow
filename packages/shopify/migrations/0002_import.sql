-- One import for each shop. The row is the job: a server that finds it continues the work, so an
-- import survives a crash and a release.
create table shopify_import (
  shop text primary key references shopify_shop on delete cascade,
  -- The installation that gives the access.
  client_id text not null,
  -- A new import gets a new ID, and then the previous import cannot save more data.
  run_id uuid not null,
  started_at timestamptz not null,
  -- The number of failures since the last progress.
  attempts integer not null,
  -- Null when the import is done or failed.
  next_attempt_at timestamptz,
  state jsonb not null
);
