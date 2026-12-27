-- Each save increases it, so that a person does not replace the change of a different person.
alter table store_filters add column version integer not null default 1;
