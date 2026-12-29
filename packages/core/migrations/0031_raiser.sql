-- The people who led to a higher role or to the sign-in of this person. The last one gave it, and the
-- ones before led to the access of the last one. As in 0025_inviter.sql, the IDs stay after these
-- people are gone. Null when nobody did it, or when the server does not know who did.
alter table person add column raised_by uuid[];
