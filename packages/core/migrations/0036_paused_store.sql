-- When the platform of the store gave a reason to stop the search, for example because it has no plan. It
-- has the same effect as `stopped_at`, which only the operator of the server changes. So no one of the two
-- ends the other.
alter table store add column paused_at timestamptz;
