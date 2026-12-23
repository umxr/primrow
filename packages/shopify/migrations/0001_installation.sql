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
  scopes_at timestamptz not null,
  -- When Shopify last gave us tokens for an opening of the app. An uninstall from before it is late.
  confirmed_at timestamptz not null,
  -- The last proof that the app was installed. Null after an uninstall.
  opened_at timestamptz,
  primary key (shop, client_id),
  check ((tokens is null) = (access_expires_at is null))
);
