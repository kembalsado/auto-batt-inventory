-- Auto Batt Inventory — items.sku column lockdown
--
-- 0027_item_sku_sequence.sql made `items.sku` auto-generate from a
-- sequence and removed it from every application form/Server Action
-- (lib/items.ts's CreateItemInput has no `sku` field at all). But
-- `items_insert_authenticated`/`items_update_authenticated`
-- (0005_items_rls.sql) are row-level RLS policies with `using (true)`/
-- `with check (true)` — they say nothing about which COLUMNS an
-- authenticated caller may write — and 0013_authenticated_base_grants.sql
-- grants blanket table-level INSERT/UPDATE on `items` to `authenticated`.
-- Together that means any signed-in session (owner or assistant) could
-- still bypass the app entirely and hit PostgREST directly — e.g.
-- `PATCH /rest/v1/items?id=eq.<x>` with `{"sku":"whatever"}`, or an
-- explicit `sku` on a raw `POST` — setting or changing a SKU with no
-- app code in the way at all. RLS and column privileges are separate
-- Postgres mechanisms; closing the row-level/form-level door was never
-- enough to close a column-level one — the exact class of gap
-- 0010_batches_cost_column_lockdown.sql already closed once for
-- `unit_cost`.
--
-- Fix, same two-step technique 0010 established: revoke the blanket
-- table-level INSERT/UPDATE grant first — a column-level revoke on top
-- of a surviving blanket grant is a no-op, since Postgres checks column
-- access as the union of the table-level grant and any column-level
-- grant (0010's own header documents this, confirmed live there) — then
-- re-grant INSERT/UPDATE on exactly the columns application code
-- actually sets (createItem/updateItem, lib/items.ts), omitting `sku`
-- from both lists. The column default still fires on insert, since
-- application code never supplies `sku` in the first place; an explicit
-- attempt to set it now fails at the column-privilege layer regardless
-- of what RLS or app code would otherwise allow.
--
-- `service_role` is untouched: it's the admin client, used only by
-- tests and the cron route, never by a real user-facing write path
-- (the Add/Edit/Import forms all go through the signed-in user's own
-- session via createServerClient(), which runs as `authenticated`).

revoke insert, update on items from authenticated;

grant insert (name, category_id, unit, low_stock_threshold, created_by)
  on items to authenticated;
grant update (name, category_id, unit, low_stock_threshold)
  on items to authenticated;
