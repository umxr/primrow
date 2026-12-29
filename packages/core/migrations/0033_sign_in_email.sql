-- Each email with a link for the sign-in, for one day. The links do not have this number: a link goes away
-- when the person uses it, or when an owner ends the access of the address. So an owner could remove an
-- address and permit it again without an end, and the server would send emails to a person who does not
-- want them. The address is a hash, because it must stay after the end of its access.
create table sign_in_email (
  -- The link in the email.
  hash bytea primary key,
  address bytea not null,
  -- The merchant that invited the address, when nobody proved it before this email.
  organization_id uuid references organization on delete cascade,
  sent_at timestamptz not null default now()
);
create index on sign_in_email (address);
create index on sign_in_email (organization_id);

-- An owner can invite the address of each person, also of a stranger. The first sign-in is the proof that
-- the person reads the emails of the address. An address from a platform needs no proof.
alter table person add column has_proved_address boolean not null default false;
update person set has_proved_address = true
where is_invited and signs_in and exists (
  select from session where session.email = lower(person.email collate "C")
);
