-- The people who led to the invitation of this person. The last one invited this person, the one before
-- invited that one, and so on. The IDs stay also after these people are gone, so this column has no
-- references. Null when nobody invited the person, or when the server does not know who did.
alter table person add column invited_by uuid[];
