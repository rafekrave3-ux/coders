-- Coders (كودرز) — company pages migration (2026-12-04).
--
-- Companies: X-style organization pages with a gold badge (verified is
-- admin-approved only). company_follows tracks followers. jobs.company_id
-- links a job to one of the poster's companies (nullable, SET NULL on
-- company delete). Run in the Supabase dashboard: SQL Editor -> New query
-- -> paste -> Run. Safe to run twice (IF NOT EXISTS). RLS stays OFF by
-- design: the API enforces auth + business rules.

create table if not exists companies (
  id bigint generated always as identity primary key,
  owner_id bigint not null references users(id) on delete cascade,
  name text not null,
  handle text not null unique,
  bio text not null default '',
  website text not null default '',
  location text not null default '',
  industry text not null default '',
  size text check (size in ('1-10', '11-50', '51-200', '201-1000', '1000+')),
  logo text,
  verified boolean not null default false,
  verification_requested boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists company_follows (
  company_id bigint not null references companies(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index if not exists company_follows_user_id_idx on company_follows (user_id);
alter table jobs add column if not exists company_id bigint references companies(id) on delete set null;
create index if not exists jobs_company_id_idx on jobs (company_id);
