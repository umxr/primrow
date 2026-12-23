-- A position has a large gap to the next one, so that a move changes one product and not all products
-- after it. The search index must write each product again whose position changes.
-- A server of the previous version can continue during a release. It saves positions without gaps, and
-- a later save makes the gaps again. The search index gets its changes only with the next import.
alter table collection_product
  alter column position type bigint using position::bigint << 30;

-- Finds the collections of a product.
create index on collection_product (store_id, product_id);
