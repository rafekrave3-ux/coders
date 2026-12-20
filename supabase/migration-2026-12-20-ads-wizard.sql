-- Coders ads wizard (2026-12-20): objective, CTA button, daily budget.
-- Run once in Supabase BEFORE deploying this code (after migration-2026-12-20-ads.sql).
alter table ads add column if not exists objective text not null default 'traffic'
  check (objective in ('traffic', 'whatsapp', 'followers'));
alter table ads add column if not exists cta_label text not null default 'visit'
  check (cta_label in ('visit', 'whatsapp', 'follow', 'learn', 'signup'));
alter table ads add column if not exists daily_budget numeric;
