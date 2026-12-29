-- The same IDs as in 0025_inviter.sql for the person in `person_id`, because this person can also be
-- gone. In its own file, because each file is one transaction: with a lock on both tables, it can stop
-- together with the deletion of a store in a deadlock.
alter table api_key add column invited_by uuid[];
