-- Pets: add turtle + bear (السلحفاة والدب) — 2026-12-11
-- Widens the pet_type check on user_pets from four pets to six.
-- The original constraint was created inline, so its name is the
-- Postgres default below; drop-if-exists keeps this safe to re-run.
-- Apply in the Supabase dashboard (SQL editor) BEFORE publishing the
-- client/server change that lets users choose turtle/bear.
alter table user_pets drop constraint if exists user_pets_pet_type_check;
alter table user_pets add constraint user_pets_pet_type_check
  check (pet_type in ('cat', 'dog', 'fox', 'turtle', 'bear', 'robot'));
