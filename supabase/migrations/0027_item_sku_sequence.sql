-- Auto Batt Inventory — items.sku auto-generation
--
-- items.sku has always been typed by hand on every item-creation path.
-- This switches it to a server-generated value: a dedicated sequence feeds
-- a column default that formats it as 'AB' + a zero-padded 5+ digit number
-- (e.g. AB00001). Later tasks remove sku from client-facing insert paths;
-- this migration only adds the generation mechanism underneath.
--
-- The sequence needs its OWN grant. A table-level grant on `items`
-- (0013_authenticated_base_grants.sql, 0014_service_role_base_grants.sql)
-- does not imply any privilege on a sequence referenced only inside a
-- column default — nextval() requires USAGE (or SELECT) on the sequence
-- itself, checked independently of the table's own grants. This exact class
-- of bug has bitten this codebase twice before: 0013 (base table grants
-- missing for `authenticated`) and 0018_car_makes_grants.sql (same, for
-- car_makes). Local dev's Supabase stack auto-grants new objects, which
-- would silently hide a missing grant here that a real hosted project does
-- not have — hence the explicit grant below, and a test that exercises it
-- through a real signed-in `authenticated` session rather than the
-- service-role client.

create sequence item_sku_seq;

alter table items
  alter column sku set default ('AB' || lpad(nextval('item_sku_seq')::text, 5, '0'));

grant usage, select on sequence item_sku_seq to authenticated, service_role;
