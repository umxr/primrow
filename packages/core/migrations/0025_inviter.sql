-- The people who led to the invitation of this person. The last one invited this person, the one before
-- invited that one, and so on. The IDs stay also after these people are gone, so this column has no
-- references. Null when nobody invited the person, or when the server does not know who did.
alter table person add column invited_by uuid[];
-- The same IDs for the person in `person_id`, because this person can also be gone.
alter table api_key add column invited_by uuid[];
