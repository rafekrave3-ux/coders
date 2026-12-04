-- Coders (كودرز) — admin notifications migration (2026-12-04).
--
-- Feature A: admin announcements (broadcasts from the admin to all users)
--   + per-user read receipts.
-- Feature B: admin notifications — new notification types fired when a
--   report is submitted, a user requests verification, or a company
--   requests verification, plus a generic target_id reference.
-- Run in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to run twice (IF NOT EXISTS + DROP CONSTRAINT IF EXISTS).
-- RLS stays OFF by design: the API enforces auth + business rules.

-- New admin notification types + generic target reference.
alter table notifications drop constraint if exists notifications_type_check;
alter table notifications add constraint notifications_type_check check (type in ('like', 'reaction', 'comment', 'reply', 'follow', 'mention', 'quote', 'admin_report', 'admin_verification', 'admin_company_verification'));
alter table notifications add column if not exists target_id bigint;

-- Admin announcements.
create table if not exists admin_announcements (
  id bigint generated always as identity primary key,
  title text not null,
  body text not null,
  url text,
  created_by bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists announcement_reads (
  announcement_id bigint not null references admin_announcements(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (announcement_id, user_id)
);
create index if not exists announcement_reads_user_id_idx on announcement_reads (user_id);
