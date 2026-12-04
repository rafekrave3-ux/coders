-- Invite links: personal invite code per user + who invited them.
-- Codes are generated lazily by the API (GET /api/invite/me), never here.
alter table users add column if not exists invite_code text unique;
alter table users add column if not exists invited_by bigint references users(id) on delete set null;
