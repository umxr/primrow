-- The end of the last comparison that Shopify answered, or of the import when it is later. compare_since
-- cannot tell this: after an import of some hours, it has the time of the start of the import.
alter table shopify_import add column compared_at timestamptz;
update shopify_import set compared_at = now() where compare_since is not null;
-- When the server had to read the first change that it did not read, for the operator. For a large
-- collection, this is its turn, which can be in the future. A new webhook does not make it later, so a
-- busy item that nobody can read becomes old. Null when Primrow read all changes.
alter table shopify_change add column unread_since timestamptz;
update shopify_change set unread_since = greatest(marked_at, due_at) where due_at is not null;
alter table shopify_change alter column unread_since set default clock_timestamp();
