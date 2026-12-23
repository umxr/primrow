-- The stores whose search index must go. The transaction that deletes a store also writes its row
-- here. A store that is only absent proves nothing: it can be in a different database that uses the
-- same search engine.
create table deleted_store (id uuid primary key);
