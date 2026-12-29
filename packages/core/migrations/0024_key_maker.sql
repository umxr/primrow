-- The person or the key that made this key, as {"type": "person", "id": "…"}. The ID stays also after
-- the person or the key is gone, so this column is no reference. Null when the server does not know it.
alter table api_key add column made_by jsonb;
-- As for the other JSON values in 0023_catalog_text_order.sql.
alter table api_key alter column made_by set statistics 0;
