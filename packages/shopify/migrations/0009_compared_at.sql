-- The end of the last comparison that Shopify answered, or of the import when it is later. compare_since
-- cannot tell this: after an import of some hours, it has the time of the start of the import.
alter table shopify_import add column compared_at timestamptz;
update shopify_import set compared_at = now() where compare_since is not null;
