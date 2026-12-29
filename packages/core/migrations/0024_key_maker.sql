-- The IDs stay also after the person or the key is gone, so these columns are no references.
alter table api_key
  -- The person at the start: this person made the key, or made the key that made it, and so on. Null
  -- when the server does not know the person.
  add column person_id uuid,
  -- The key that made this key. Null when a person made it, or when the server does not know it.
  add column made_by_key uuid;
