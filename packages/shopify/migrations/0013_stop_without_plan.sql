-- When the search stops for a store without a plan. At that time, the server asks Shopify again, and
-- `store.paused_at` tells if it stopped the search.
alter table shopify_billing add column stops_at timestamptz;

-- The server did not stop these stores until now, so they also get the time to select a plan.
update shopify_billing set stops_at = now() + interval '14 days' where subscription->>'state' = 'none';

alter table shopify_billing
  add check ((stops_at is not null) = (coalesce(subscription->>'state', '') = 'none'));
