-- Auto Batt Inventory — item_fitments.year_to_present
--
-- Marks a fitment's year range as open-ended ("still in current
-- production") instead of a fixed end year. `year_to` stays null when
-- this is true — the two are mutually exclusive, enforced in
-- lib/item-fitments.ts's parseFitmentsJson rather than a CHECK
-- constraint here, matching how the existing inverted-year-range rule is
-- also app-layer only (see that function's doc-comment).
--
-- Defaults every existing row to false: this only adds the capability
-- going forward, nothing is retroactively marked "Present".

alter table item_fitments
  add column year_to_present boolean not null default false;
