-- Coders (كودرز) — 2FA (TOTP) + portfolio migration (2026-12-04).
--
-- 2FA is strictly optional and never forced: users.two_factor_enabled
-- defaults to false, and sign-in is unchanged for accounts without it.
-- The TOTP secret lives on the user row (two_factor_secret, nullable);
-- backup codes are stored as SHA-256 hashes in user_backup_codes and
-- are single-use (used_at is set when one is spent).
-- Portfolio: user_skills (unique per user, max 20 enforced in code),
-- user_experience and user_projects. Run in the Supabase dashboard:
-- SQL Editor -> New query -> paste -> Run. Safe to run twice
-- (IF NOT EXISTS). RLS stays OFF by design: the API enforces auth +
-- business rules.

alter table users add column if not exists two_factor_secret text;
alter table users add column if not exists two_factor_enabled boolean not null default false;

create table if not exists user_backup_codes (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists user_backup_codes_user_id_idx on user_backup_codes (user_id);

create table if not exists user_skills (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  skill text not null,
  created_at timestamptz not null default now(),
  unique (user_id, skill)
);
create index if not exists user_skills_user_id_idx on user_skills (user_id);

create table if not exists user_experience (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  title text not null,
  company text not null,
  start_date date not null,
  end_date date,
  description text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists user_experience_user_id_idx on user_experience (user_id);

create table if not exists user_projects (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  title text not null,
  description text not null default '',
  url text,
  created_at timestamptz not null default now()
);
create index if not exists user_projects_user_id_idx on user_projects (user_id);
