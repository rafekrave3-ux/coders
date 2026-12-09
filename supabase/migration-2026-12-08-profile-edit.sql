-- Coders edit-profile: username changes (once per 30 days) + password
-- change by email code.
--
-- users.username_changed_at: when the handle last changed (null = never).
-- The 30-day rule is enforced in app.js from this timestamp; the client
-- only shows the countdown, the server is the authority.
--
-- user_handle_history: every handle a user has ever had. Old handles
-- stay reserved (they can never be taken by another account) and old
-- profile links (#/profile/<old-handle>) keep resolving to the same
-- user through db.resolveHandle().
--
-- password_change_codes: 6-digit email codes for the change-password
-- popup. Only the SHA-256 hash of the code is stored — the raw code
-- only ever leaves the server inside the Arabic email. Codes live
-- 10 minutes, are single-use, and die after 5 wrong attempts
-- (attempts counter on the row).
--
-- RLS is enabled with no policies (deny-all for direct PostgREST
-- access), like every other table: the API uses the SERVICE-ROLE key.
alter table users add column if not exists username_changed_at timestamptz;

create table if not exists user_handle_history (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  handle text not null unique,
  changed_at timestamptz not null default now()
);
create index if not exists user_handle_history_user_id_idx on user_handle_history (user_id);
alter table user_handle_history enable row level security;

create table if not exists password_change_codes (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists password_change_codes_user_id_idx on password_change_codes (user_id);
alter table password_change_codes enable row level security;
