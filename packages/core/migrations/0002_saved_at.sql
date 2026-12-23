-- The time of the last save, so that a full import can remove each item that it did not save. It is
-- the clock time, because now() gives the start of the transaction, which can be before the import.
-- The first default is a constant, because PostgreSQL then does not write each row again.
alter table market add column saved_at timestamptz not null default now();
alter table market alter column saved_at set default clock_timestamp();
alter table product add column saved_at timestamptz not null default now();
alter table product alter column saved_at set default clock_timestamp();
alter table collection add column saved_at timestamptz not null default now();
alter table collection alter column saved_at set default clock_timestamp();
