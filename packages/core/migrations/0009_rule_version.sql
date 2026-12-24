-- Each save of the merchant makes a new version, and no version changes.
create table rule_version (
  store_id uuid not null references store on delete cascade,
  version integer not null,
  -- "json" and not "jsonb", because "jsonb" refuses a text with the character 0.
  content json not null,
  saved_at timestamptz not null default clock_timestamp(),
  -- Null only for the draft. The shoppers get the last version with a time.
  published_at timestamptz,
  primary key (store_id, version)
);
