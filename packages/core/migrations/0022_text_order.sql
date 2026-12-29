-- Compares these texts byte by byte, as 0003_id_collation.sql does for the IDs. The rules of a language
-- can need some milliseconds or more for two texts, and one count of the events compares thousands of
-- them. A list that a person reads gives its own order.

-- An old server can still count the events or delete a store, and both use these tables. The first line
-- waits for a count, with the same lock. The second one has the sequence of a deletion.
select pg_advisory_xact_lock(hashtextextended('all', 5));
lock table event, search_total, search_revenue;

-- No index of this table has these columns, so its size is not important here.
alter table event
  alter column market_id type text collate "C",
  alter column text type text collate "C",
  alter column product_id type text collate "C",
  alter column currency type text collate "C";

-- PostgreSQL makes the two indexes again. With the foreign key, it would examine all lines after the
-- first change and after the second one.
alter table search_revenue drop constraint search_revenue_store_id_day_market_id_text_fkey;
alter table search_total
  alter column market_id type text collate "C",
  alter column text type text collate "C";
alter table search_revenue
  alter column market_id type text collate "C",
  alter column text type text collate "C",
  alter column currency type text collate "C";
alter table search_revenue add constraint search_revenue_store_id_day_market_id_text_fkey
  foreign key (store_id, day, market_id, text) references search_total on delete cascade;

alter table sign_in_link alter column email type text collate "C";
alter table session alter column email type text collate "C";

-- A new collation removes what PostgreSQL knows about the values, and it needs this for a fast count.
analyze event, search_total, search_revenue;
