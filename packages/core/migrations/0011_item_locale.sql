-- The locale that each text of the item has. After a merchant changes the primary language, the items
-- keep the previous locale until the import saves them again. Null means the locale of the store.
-- A server of the previous version does not write the column. When the primary language changes
-- during a release, a product that it saves can have a wrong locale until the next import.
-- An import that it started before the change fails, and the next import corrects the store.
-- A save of collections locks "collection" before "product", so this has the same order.
alter table collection add column default_locale text;
alter table product add column default_locale text;
