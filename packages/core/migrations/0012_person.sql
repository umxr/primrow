-- The people of a merchant. An organization can have many stores, and a person has one role for all
-- of them.
create table organization (id uuid primary key);

-- Null until the first person comes. Thus a server of the previous version can still make a store.
alter table store add column organization_id uuid references organization;
create index on store (organization_id);

create table person (
  id uuid primary key,
  organization_id uuid not null references organization on delete cascade,
  name text not null,
  -- Only an address that the platform verified. Null when there is none.
  email text,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default clock_timestamp()
);
create index on person (organization_id);
