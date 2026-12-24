create table store_filters (
  store_id uuid primary key references store on delete cascade,
  -- "json" and not "jsonb", because "jsonb" refuses a text with the character 0.
  filters json not null,
  saved_at timestamptz not null default clock_timestamp()
);
