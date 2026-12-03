-- Coders — admin upgrade migration (2026-12-03): roles + audit log.
--
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to run twice (IF NOT EXISTS / idempotent UPDATE).
-- Do this BEFORE deploying the code that uses the new column/table.

alter table users add column if not exists role text not null default 'user'
  check (role in ('admin', 'moderator', 'user'));
update users set role = 'admin' where is_admin = true;

create table if not exists admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id bigint references users(id) on delete set null,
  action text not null,
  target_type text,
  target_id bigint,
  details text,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_log_created_at_idx on admin_audit_log (created_at desc);
