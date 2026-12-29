-- The operator can stop Primrow for one store, when its shop shows wrong products and its merchant does not
-- answer. The searches of the shoppers then fail, so the theme shows its own products.
alter table store add column stopped_at timestamptz;
