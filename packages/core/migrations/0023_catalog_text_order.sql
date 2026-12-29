-- PostgreSQL also compares the texts of a column when it counts their values for its plans. With the
-- rules of a language, this can need very long for a catalog in some scripts, and the automatic
-- maintenance of the other tables then waits. No query sorts these columns for a person.
alter table product
  alter column vendor type text collate "C",
  alter column tags type text[] collate "C";
alter table variant alter column sku type text collate "C";
alter table person
  alter column name type text collate "C",
  alter column email type text collate "C";
alter table api_key alter column name type text collate "C";
alter table webhook
  alter column url type text collate "C",
  alter column last_error type text collate "C";
alter table webhook_message alter column body type text collate "C";

-- A JSON value always uses the rules of the database. No query needs the number of its values.
alter table product
  alter column title set statistics 0,
  alter column description set statistics 0,
  alter column handle set statistics 0,
  alter column product_type set statistics 0,
  alter column images set statistics 0,
  alter column metafields set statistics 0;
alter table collection
  alter column title set statistics 0,
  alter column description set statistics 0,
  alter column handle set statistics 0;
alter table variant alter column options set statistics 0;
alter table store alter column old_markets set statistics 0;
alter table rule_version
  alter column changed_by set statistics 0,
  alter column published_by set statistics 0;
