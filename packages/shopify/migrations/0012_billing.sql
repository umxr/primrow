-- What Shopify last told about the plan of a shop that has the paid app. Shopify takes the payment.
create table shopify_billing (
  shop text primary key references shopify_shop on delete cascade,
  -- The name of the app in the address of its page with the plans. Null before Shopify told it.
  app_handle text collate "C",
  -- The type `Subscription` in billing.ts. Null before the first answer, which is not "no plan".
  subscription jsonb,
  -- The clock before the question that gave this answer.
  read_at timestamptz,
  -- The server that reads the plan moves this time forward first, so it is also the time for a new try
  -- after a failure or a crash.
  next_read_at timestamptz not null,
  check ((subscription is null) = (read_at is null)),
  check (subscription is null or app_handle is not null)
);
