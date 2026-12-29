-- How many events the server kept for a store on one day, in UTC. A count of the events themselves
-- would be too slow for each request. The lines stay as long as the totals.
create table event_day (
  store_id uuid not null references store on delete cascade,
  day date not null,
  saved integer not null,
  -- The server refused an event because of the limit, so the totals of this day are too small.
  is_full boolean not null,
  primary key (store_id, day)
);
