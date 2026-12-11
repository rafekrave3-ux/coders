-- Pets: hide/show toggle (إخفاء الحيوان عن الجميع) — 2026-12-11
-- hidden = true: no avatar badge, no profile pet card, and nobody else
-- can feed the pet. The owner always sees and controls it.
-- Apply in the Supabase dashboard (SQL editor) BEFORE publishing the
-- client/server change that reads this column.
alter table user_pets add column if not exists hidden boolean not null default false;
