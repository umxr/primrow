-- The person or the key, as {"type": "person", "id": "…"}. The history keeps the ID also after the
-- person or the key is gone, so these columns are no references.
alter table rule_version
  -- All who saved this draft or a draft that it replaces. Empty for the versions before this column.
  add column changed_by jsonb not null default '[]',
  add column published_by jsonb,
  -- The old version with the same content.
  add column restored_from integer;
