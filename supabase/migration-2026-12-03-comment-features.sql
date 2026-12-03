-- Coders — comment features (2026-12-03): reactions on comments, edit
-- (updated_at), and replies (parent_id). Apply in the Supabase SQL editor.
alter table comments add column if not exists parent_id bigint references comments(id) on delete cascade;
alter table comments add column if not exists updated_at timestamptz;
create index if not exists comments_parent_id_idx on comments (parent_id);
create table if not exists comment_reactions (
  comment_id bigint not null references comments(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  kind text not null,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
