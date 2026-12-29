alter table shopify_installation
  -- When the server got the message of Shopify about the uninstall. Null while the app is installed,
  -- and also when the app only lost its access.
  add column removed_at timestamptz;

-- Only such a message removes the time of the opening. Nobody saved when it came, so the time of
-- these stores starts now.
update shopify_installation set removed_at = now() where tokens is null and opened_at is null;
