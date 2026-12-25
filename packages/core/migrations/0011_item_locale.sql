-- The locale that each text of the item has. After a merchant changes the primary language, the items
-- keep the previous locale until the import saves them again. Null means the locale of the store.
alter table product add column default_locale text;
alter table collection add column default_locale text;
