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

-- The access of an address starts or ends here. When no different person has the address and the
-- sign-in, its links and sessions go away, and we do not keep the address. Two transactions that end
-- the access at the same time each see the other person, and keep the rows. Thus we also do this at
-- the start, and no old session comes back. A trigger also operates when a store goes away.
create function forget_address() returns trigger language plpgsql as $$
declare
  person_id uuid := coalesce(new.id, old.id);
  address text := lower(coalesce(new.email, old.email) collate "C");
begin
  if not exists (
    select from person
    where lower(email collate "C") = address and signs_in and id <> person_id
  ) then
    -- A sign-in makes a session from a link. With the links first, this waits for such a sign-in.
    delete from sign_in_link where email = address;
    delete from session where email = address;
  end if;
  return null;
end $$;
create trigger forget_address_of_new after insert on person
  for each row when (new.signs_in) execute function forget_address();
create trigger forget_address_of_old after delete on person
  for each row when (old.signs_in) execute function forget_address();
create trigger forget_address after update on person
  for each row when (old.signs_in <> new.signs_in) execute function forget_address();
