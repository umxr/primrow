-- Each email with a link for the sign-in, for one day. The links do not have this number: a link goes away
-- when the person uses it, or when an owner ends the access of the address. So an owner could remove an
-- address and permit it again without an end, and the server would send emails to a person who does not
-- want them. The address is a hash, because it must stay after the end of its access.
create table sign_in_email (
  -- The link in the email.
  hash bytea primary key,
  address bytea not null,
  organization_id uuid not null references organization on delete cascade,
  sent_at timestamptz not null default now()
);
create index on sign_in_email (address);
create index on sign_in_email (organization_id);
