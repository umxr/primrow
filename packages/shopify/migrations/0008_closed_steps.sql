-- True after the person closed the list of the first steps in the app.
alter table shopify_staff add column has_closed_steps boolean not null default false;
