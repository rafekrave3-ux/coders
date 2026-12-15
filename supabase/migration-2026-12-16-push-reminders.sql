-- Coders (كودرز) — Web Push + reminder emails (2026-12-16).
-- Run once in the Supabase SQL editor BEFORE deploying this code
-- (the API writes these columns/tables; push + reminders fail soft,
-- but last_seen_at updates and announcement image need them).
--
-- 1) Web Push subscriptions: one row per device/browser. Endpoint is
--    unique — re-subscribing (or another account on the same device)
--    upserts onto the same row. RLS deny-all: only the server
--    (service role) reads/writes it.
create table if not exists push_subscriptions (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_id_idx on push_subscriptions (user_id);
alter table push_subscriptions enable row level security;

-- 2) Announcement image (optional https URL, shown in-app + in push).
alter table admin_announcements add column if not exists image_url text;

-- 3) Reminder emails: presence + opt-out + last-sent stamp.
--    last_seen_at is refreshed (hourly at most) on authenticated use;
--    the daily cron emails users absent 3+ days, at most once per
--    3 days per user, skipping reminder_email_opt_out = true.
alter table users add column if not exists last_seen_at timestamptz;
alter table users add column if not exists reminder_email_opt_out boolean not null default false;
alter table users add column if not exists last_reminder_email_at timestamptz;
create index if not exists users_reminder_idx on users (last_seen_at)
  where reminder_email_opt_out = false;
