-- The end of the last comparison that Shopify answered, or of the import when it is later. compare_since
-- cannot tell this: after an import of some hours, it has the time of the start of the import.
alter table shopify_import add column compared_at timestamptz;
update shopify_import set compared_at = now() where compare_since is not null;
-- The first change of the item that Primrow did not read, for the operator. A new webhook does not move
-- it, so a busy item that nobody can read becomes old. Null when Primrow read all changes.
alter table shopify_change add column unread_since timestamptz;
update shopify_change set unread_since = marked_at where due_at is not null;
alter table shopify_change alter column unread_since set default clock_timestamp();
