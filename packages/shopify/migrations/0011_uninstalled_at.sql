alter table shopify_installation
  -- When the merchant removed the app, by the clock of Shopify. `removed_at` is later, because the message
  -- needs some time. Null for a removal that an older version of the server saved.
  add column uninstalled_at timestamptz;
