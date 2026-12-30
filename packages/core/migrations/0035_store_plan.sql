-- The maximums that the operator of the server agreed with a merchant. They stop nothing. A store without a
-- plan has no maximum.
create table store_plan (
  store_id uuid primary key references store on delete cascade,
  name text collate "C" not null,
  max_products integer not null check (max_products > 0),
  -- The pages of a search in one month.
  max_searches integer not null check (max_searches > 0)
);
