-- A person can also sign in at the address of the server, without the platform. An owner must permit
-- it, because no platform tells us when a person leaves the merchant.
alter table person
  add column signs_in boolean not null default false,
  -- An owner wrote the address, and no platform knows the person yet.
  add column is_invited boolean not null default false,
  add check (email is not null or not (signs_in or is_invited));
-- The collation "C" changes only the letters A to Z. Other collations also change letters such as the
-- Kelvin sign, and the address of a different person would then look the same.
create index on person (lower(email collate "C")) where signs_in;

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
create index on session (email);

-- When no organization permits the sign-in of an address, its sessions end, and we do not keep the
-- address. A trigger does this, so that it also occurs when a store goes away.
create function forget_address() returns trigger language plpgsql as $$
declare
  address text := lower(old.email collate "C");
begin
  if not exists (select from person where lower(email collate "C") = address and signs_in) then
    delete from session where email = address;
    delete from sign_in_link where email = address;
  end if;
  return null;
end $$;
create trigger forget_address after delete or update of signs_in on person
  for each row when (old.signs_in)
  execute function forget_address();
