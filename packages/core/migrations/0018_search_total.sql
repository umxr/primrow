-- The numbers of one text on one day, in UTC. They stay longer than the events, and have no session.
create table search_total (
  store_id uuid not null references store on delete cascade,
  day date not null,
  market_id text not null,
  -- Empty for all texts that can contain personal data.
  text text not null,
  searches integer not null default 0,
  without_results integer not null default 0,
  partial integer not null default 0,
  -- The suggestions that a shopper opened. They are not in the other numbers.
  suggestions integer not null default 0,
  clicked integer not null default 0,
  carted integer not null default 0,
  ordered integer not null default 0,
  primary key (store_id, day, market_id, text)
);
-- For the last day, and for the deletion of old days.
create index on search_total (day);

-- What the shoppers paid for the products that they opened from a search or a suggestion.
create table search_revenue (
  store_id uuid not null,
  day date not null,
  market_id text not null,
  text text not null,
  currency text not null,
  amount numeric not null,
  primary key (store_id, day, market_id, text, currency),
  foreign key (store_id, day, market_id, text) references search_total on delete cascade
);
