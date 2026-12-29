-- The server counts the events of each store alone, so it can find the stores that wait for a count.
-- An old server can still count all stores together, and the first line waits for its end, as in
-- 0022_text_order.sql. The second one has the sequence of the statement that saves the events.
select pg_advisory_xact_lock(hashtextextended('all', 5));
lock table event_day, event;

-- A count reads the last days of one store. The deletion of old events uses the same index, because
-- PostgreSQL 18 can go from store to store in it.
drop index event_at_idx;
create index on event (store_id, at);

-- The last count that had the events of this day. The first event of a day also sets it.
alter table event_day add column counted_at timestamptz not null default now();
