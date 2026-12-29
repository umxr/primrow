-- Only a person can make a key now. `person_id` keeps the person who led to an older key.
alter table api_key drop column made_by_key;
