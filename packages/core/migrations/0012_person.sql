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

-- The people go with the last store of their organization. A trigger also does this when a server of
-- the previous version deletes the store, because that server does not know the people.
create function delete_empty_organization() returns trigger language plpgsql as $$
begin
  -- Two servers can delete the last two stores at the same time. The second one waits here, and the
  -- next statement then sees that no store is left.
  perform from organization where id = old.organization_id for update;
  delete from organization
  where id = old.organization_id
    and not exists (select from store where organization_id = old.organization_id);
  return null;
end $$;
create trigger delete_empty_organization after delete on store
  for each row when (old.organization_id is not null)
  execute function delete_empty_organization();
