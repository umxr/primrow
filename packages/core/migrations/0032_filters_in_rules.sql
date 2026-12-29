-- The filters of the storefront become a part of each version of the rules. The table "store_filters"
-- stays, so that the older server can still answer searches, but this server does not read it. The
-- older server refuses a draft with filters, so a way back must also bring the older data back.

-- A deletion of a store locks the store first and these tables after it, so this does the same.
select from store where id in (select store_id from store_filters) order by id for key share;
-- An older server can save during this file, and its last filters must also come into the rules.
lock table store_filters, rule_version in share row exclusive mode;

-- These stores have a draft and no published version. The shoppers need one for the filters, and the
-- draft must have the higher number.
update rule_version set version = version + 1
where store_id in (select store_id from store_filters where filters::text <> '[]')
  and store_id not in (select store_id from rule_version where published_at is not null);

-- Nobody knows the filters of the past, so each version gets those of today. This joins texts,
-- because the functions for JSON refuse the character 0.
update rule_version set
  content = ('{"filters":' || filters::text || ',' || substr(ltrim(content::text), 2))::json
from store_filters
where store_filters.store_id = rule_version.store_id and filters::text <> '[]';

insert into rule_version (store_id, version, content, saved_at, published_at)
select store_id,
  coalesce((select version - 1 from rule_version where store_id = store_filters.store_id), 1),
  ('{"rules":[],"filters":' || filters::text || '}')::json,
  saved_at,
  saved_at
from store_filters
where filters::text <> '[]'
  and store_id not in (select store_id from rule_version where published_at is not null);
