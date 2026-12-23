-- One Shopify store is one store in the core, also when it has more than one of our apps.
create table shopify_shop (
  domain text primary key,
  store_id uuid not null unique references store on delete cascade
);

create table shopify_installation (
  shop text not null references shopify_shop on delete cascade,
  client_id text not null,
  -- The access token and the refresh token, encrypted. Null when the app is not installed.
  tokens bytea,
  access_expires_at timestamptz,
  scopes text[] not null,
  -- When the merchant last gave us access or changed the scopes. A webhook from before it is late.
  confirmed_at timestamptz not null,
  primary key (shop, client_id),
  check ((tokens is null) = (access_expires_at is null))
);
