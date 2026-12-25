-- The people who opened the app. An ID token has only the ID of the user.
create table shopify_staff (
  shop text not null references shopify_shop on delete cascade,
  user_id text not null,
  person_id uuid not null references person on delete cascade,
  primary key (shop, user_id)
);
create index on shopify_staff (person_id);
