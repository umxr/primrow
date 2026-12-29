-- The IDs stay also after the person or the key is gone, so these columns are no references.
alter table webhook
  -- The key that made this webhook. Null when a person made it, or when the server does not know it.
  add column made_by_key uuid,
  -- The people who led to this webhook. The last one made it, or made its key. The one before invited
  -- the last one, and so on. Null when the server does not know them.
  add column led_by uuid[];
