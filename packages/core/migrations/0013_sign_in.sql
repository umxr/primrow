-- A person can also sign in at the address of the server, without the platform. An owner must permit
-- it, because no platform tells us when a person leaves the merchant.
alter table person
  add column signs_in boolean not null default false,
  -- An owner wrote the address, and no platform knows the person yet.
  add column is_invited boolean not null default false,
  add check (email is not null or not (signs_in or is_invited));
create index on person (lower(email)) where signs_in;

-- One link in an email. The two tables have only the hash of a token, so that a copy of the database
-- gives no access. The addresses are in small letters.
create table sign_in_link (
  hash bytea primary key,
  email text not null,
  expires_at timestamptz not null
);
create index on sign_in_link (email);

-- A session belongs to an address and not to a person. A person can have a role in many
-- organizations, and each request reads these roles again.
create table session (
  hash bytea primary key,
  email text not null,
  expires_at timestamptz not null
);
