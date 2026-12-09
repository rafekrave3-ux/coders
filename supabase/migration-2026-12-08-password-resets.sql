-- Coders forgot-password: password reset tokens (2026-12-08).
--
-- Only the SHA-256 hash of the token is stored — the raw token only
-- ever leaves the server inside the Arabic reset email. Tokens live
-- 30 minutes and are single-use (used_at set on a successful reset;
-- a new request invalidates older unused tokens for the same email).
-- RLS is enabled with no policies (deny-all for direct PostgREST
-- access), like every other table: the API uses the SERVICE-ROLE key.
create table if not exists password_resets (
  id bigint generated always as identity primary key,
  email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists password_resets_email_idx on password_resets (email);
alter table password_resets enable row level security;
