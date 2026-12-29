-- How many pages the shoppers of a store got from Primrow in one month, in UTC. It has only numbers, and
-- it also counts the shoppers who do not permit the analytics.
create table store_usage (
  store_id uuid not null references store on delete cascade,
  -- The first day of the month.
  month date not null,
  searches bigint not null,
  collections bigint not null,
  suggestions bigint not null,
  primary key (store_id, month)
);
