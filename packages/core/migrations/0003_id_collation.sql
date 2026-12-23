-- Compares IDs byte by byte. The rules of a language are much slower, and no person reads the order
-- of the IDs. In a test, the import of a large catalog became more than one third faster.
alter table market alter column id type text collate "C";
alter table product alter column id type text collate "C";
alter table product_publication
  alter column product_id type text collate "C",
  alter column market_id type text collate "C";
alter table variant
  alter column product_id type text collate "C",
  alter column id type text collate "C";
alter table variant_price
  alter column product_id type text collate "C",
  alter column variant_id type text collate "C",
  alter column market_id type text collate "C";
alter table collection alter column id type text collate "C";
alter table collection_product
  alter column collection_id type text collate "C",
  alter column product_id type text collate "C";
