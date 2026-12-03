-- Coders (كودرز) — features batch migration (2026-12-03).
--
-- Notifications, direct messages, communities, jobs, articles and
-- profile views (my analytics). Run in the Supabase dashboard:
-- SQL Editor -> New query -> paste -> Run. Safe to run twice
-- (CREATE TABLE IF NOT EXISTS + IF NOT EXISTS on the posts column).
-- RLS stays OFF by design: the API enforces auth + business rules.

create table if not exists notifications (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  actor_id bigint not null references users(id) on delete cascade,
  type text not null check (type in ('like', 'reaction', 'comment', 'reply', 'follow', 'mention')),
  post_id bigint references posts(id) on delete cascade,
  comment_id bigint references comments(id) on delete cascade,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_id_idx on notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx on notifications (user_id, is_read);

create table if not exists conversations (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now()
);
create table if not exists conversation_members (
  conversation_id bigint not null references conversations(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  last_read_at timestamptz,
  primary key (conversation_id, user_id)
);
create index if not exists conversation_members_user_id_idx on conversation_members (user_id);
create table if not exists messages (
  id bigint generated always as identity primary key,
  conversation_id bigint not null references conversations(id) on delete cascade,
  sender_id bigint not null references users(id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now()
);
create index if not exists messages_conversation_id_idx on messages (conversation_id, created_at);

create table if not exists communities (
  id bigint generated always as identity primary key,
  name text not null,
  handle text not null unique,
  description text not null default '',
  avatar text,
  creator_id bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists community_members (
  community_id bigint not null references communities(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (community_id, user_id)
);
create index if not exists community_members_user_id_idx on community_members (user_id);
alter table posts add column if not exists community_id bigint references communities(id) on delete set null;
create index if not exists posts_community_id_idx on posts (community_id);

create table if not exists jobs (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  title text not null,
  company text not null,
  location text not null default '',
  job_type text not null check (job_type in ('full-time', 'part-time', 'remote', 'freelance')),
  salary text,
  description text not null,
  apply_url text,
  is_open boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists jobs_created_at_idx on jobs (created_at desc);

create table if not exists articles (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  title text not null,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);
create index if not exists articles_created_at_idx on articles (created_at desc);

create table if not exists profile_views (
  id bigint generated always as identity primary key,
  profile_user_id bigint not null references users(id) on delete cascade,
  viewer_id bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists profile_views_profile_user_id_idx on profile_views (profile_user_id, created_at desc);
