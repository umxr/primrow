-- The first time that the key gave products to a page that the shoppers see. Null before that. It has
-- no data about a person.
alter table api_key add column live_at timestamptz;
