alter table shopify_installation
  -- When the server got the message of Shopify about the uninstall. Null while the app is installed,
  -- and also when the app only lost its access. An uninstall from before this column has no time, and
  -- the server does not delete such a store by itself.
  add column removed_at timestamptz;
