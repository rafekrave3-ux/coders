-- Coders (كودرز) — Supabase Postgres schema.
--
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Free tier is enough (500 MB database).
--
-- RLS is ON (since 2026-12-08, migration-2026-12-08-security-rls.sql):
-- every table has row level security enabled with NO permissive
-- policies, so direct PostgREST access as anon/authenticated is denied.
-- The API uses the SERVICE-ROLE key (lib/db.js prefers
-- SUPABASE_SERVICE_ROLE_KEY), which bypasses RLS. Do not expose these
-- tables to a second client.
-- The foreign-key name posts_user_id_fkey is used by lib/db.js
-- (embedded author lookups), so keep it as written.

create table if not exists users (
  id bigint generated always as identity primary key,
  name text not null,
  handle text not null unique,
  email text not null unique,
  password_hash text,
  auth_provider text not null default 'email' check (auth_provider in ('email', 'google')),
  dob date,
  gender text check (gender in ('male', 'female')),
  bio text not null default '',
  location text not null default '',
  website text not null default '',
  avatar text,
  cover text,
  avatar_visibility text not null default 'public',
  cover_visibility text not null default 'public',
  verified boolean not null default false,
  is_admin boolean not null default false,
  suspended boolean not null default false,
  onboarded boolean not null default false,
  discoverable_by_email boolean not null default true,
  two_factor_secret text, -- encrypted at rest (enc:v1:...) since 2026-12-08; legacy plaintext rows still read
  two_factor_enabled boolean not null default false,
  two_factor_last_step bigint, -- 30s TOTP step of the last accepted code (replay guard)
  session_version integer not null default 0, -- bumped by logout-everywhere / password change; tokens carry it
  username_changed_at timestamptz, -- when the handle last changed (null = never); 30-day rule enforced in app.js
  invite_code text unique,
  invited_by bigint references users(id) on delete set null,
  geo_lat double precision, -- optional private point for place-targeted ads; never shown to others
  geo_lng double precision,
  geo_label text,
  created_at timestamptz not null default now()
);

create table if not exists user_links (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  platform text not null,
  url text not null
);
create index if not exists user_links_user_id_idx on user_links (user_id);

create table if not exists user_interests (
  user_id bigint not null references users(id) on delete cascade,
  interest text not null,
  primary key (user_id, interest)
);

create table if not exists follows (
  follower_id bigint not null references users(id) on delete cascade,
  following_id bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id)
);
create index if not exists follows_following_id_idx on follows (following_id);

create table if not exists posts (
  id bigint generated always as identity primary key,
  user_id bigint not null,
  type text not null check (type in ('text', 'code', 'poll')),
  content text not null default '',
  code text,
  code_lang text,
  reply_policy text not null default 'everyone'
    check (reply_policy in ('everyone', 'following', 'followers_and_following', 'mentioned', 'verified')),
  disclose_paid boolean not null default false,
  disclose_ai boolean not null default false,
  quote_id bigint references posts(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint posts_user_id_fkey foreign key (user_id) references users(id) on delete cascade
);
create index if not exists posts_user_id_idx on posts (user_id);
create index if not exists posts_created_at_idx on posts (created_at desc);
create index if not exists posts_quote_id_idx on posts (quote_id);

create table if not exists post_images (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  position integer not null default 0,
  image text not null
);
create index if not exists post_images_post_id_idx on post_images (post_id);

create table if not exists poll_options (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  text text not null,
  position integer not null default 0
);
create index if not exists poll_options_post_id_idx on poll_options (post_id);

create table if not exists poll_votes (
  post_id bigint not null references posts(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  option_id bigint not null references poll_options(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists reactions (
  post_id bigint not null references posts(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  kind text not null check (kind in ('like', 'love', 'laugh', 'wow', 'sad', 'care', 'angry')),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists comments (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  parent_id bigint references comments(id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);
create index if not exists comments_post_id_idx on comments (post_id);
create index if not exists comments_parent_id_idx on comments (parent_id);
-- Verified perk: one pinned comment per post (added after comments
-- exists, since posts is created first).
alter table posts
  add column if not exists pinned_comment_id bigint
  references comments(id) on delete set null;
create index if not exists posts_pinned_comment_id_idx on posts (pinned_comment_id);
create table if not exists comment_reactions (
  comment_id bigint not null references comments(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  kind text not null,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);

create table if not exists bookmarks (
  user_id bigint not null references users(id) on delete cascade,
  post_id bigint not null references posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create table if not exists reposts (
  user_id bigint not null references users(id) on delete cascade,
  post_id bigint not null references posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create table if not exists reports (
  id bigint generated always as identity primary key,
  reporter_id bigint not null references users(id) on delete cascade,
  post_id bigint references posts(id) on delete set null,
  reported_user_id bigint references users(id) on delete set null,
  reason text not null,
  status text not null default 'open' check (status in ('open', 'dismissed', 'resolved')),
  created_at timestamptz not null default now()
);
create index if not exists reports_status_idx on reports (status);

create table if not exists verification_requests (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  category text not null,
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);
create index if not exists verification_requests_status_idx on verification_requests (status);

create table if not exists preferences (
  user_id bigint primary key references users(id) on delete cascade,
  lang text not null default 'ar' check (lang in ('ar', 'en')),
  theme text not null default 'dark' check (theme in ('dark', 'light'))
);

-- Admin upgrade (2026-12-03): roles + audit log.
-- Roles: 'admin' (everything), 'moderator' (content moderation: reports,
-- posts, overview stats), 'user' (no panel access). is_admin stays the
-- source of truth for admins; role is kept in sync by the API.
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

-- Features batch (2026-12-03): notifications, DMs, communities, jobs,
-- articles, profile views. See supabase/migration-2026-12-03-features-batch.sql.
create table if not exists notifications (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  actor_id bigint not null references users(id) on delete cascade,
  type text not null check (type in ('like', 'reaction', 'comment', 'reply', 'follow', 'mention', 'quote', 'admin_report', 'admin_verification', 'admin_company_verification')),
  post_id bigint references posts(id) on delete cascade,
  comment_id bigint references comments(id) on delete cascade,
  -- Generic reference for admin notifications: reported user id
  -- (admin_report), verification request id (admin_verification) or
  -- company id (admin_company_verification).
  target_id bigint,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_id_idx on notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx on notifications (user_id, is_read);

-- Admin announcements (broadcasts from the admin to every user) +
-- per-user read receipts. See supabase/migration-2026-12-04-admin-notifications.sql.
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

-- Companies (2026-12-04): X-style organization pages with a gold badge.
-- verified is admin-approved only; verification_requested tracks a
-- pending request. See supabase/migration-2026-12-04-companies.sql.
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

-- Per-post analytics (2026-12-04): one view per viewer per post per day
-- (enforced in code, same pattern as profile_views). See
-- supabase/migration-2026-12-04-post-analytics.sql.
create table if not exists post_views (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  viewer_id bigint not null references users(id) on delete cascade,
  viewed_at timestamptz not null default now()
);
create index if not exists post_views_post_id_idx on post_views (post_id, viewed_at desc);
create index if not exists post_views_viewer_day_idx on post_views (post_id, viewer_id, viewed_at desc);

-- 2FA + portfolio (2026-12-04): TOTP secrets, single-use backup codes
-- (SHA-256 hashes only), and the CV tables. See
-- supabase/migration-2026-12-04-2fa-portfolio.sql.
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

-- AI code explanations ("اشرح الكود"): one cached Arabic explanation per
-- code post, generated once by Gemini and read by every reader after that.
create table if not exists post_explanations (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  explanation text not null,
  model text,
  created_at timestamptz not null default now(),
  unique (post_id)
);
create index if not exists post_explanations_post_id_idx on post_explanations (post_id);

-- "اسأل كوبي" full AI chat: one row per conversation per user, plus its
-- messages. The daily cap (20 user messages per user per day) is counted
-- from ai_messages in app.js, so no extra table is needed.
create table if not exists ai_chats (
  id bigint generated always as identity primary key,
  user_id bigint not null references users(id) on delete cascade,
  title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_chats_user_id_idx on ai_chats (user_id);
create index if not exists ai_chats_user_updated_idx on ai_chats (user_id, updated_at desc);

create table if not exists ai_messages (
  id bigint generated always as identity primary key,
  chat_id bigint not null references ai_chats(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_messages_chat_id_idx on ai_messages (chat_id);
create index if not exists ai_messages_created_idx on ai_messages (created_at);

-- Password resets (forgot password, 2026-12-08): only the SHA-256 hash
-- of the token is stored; the raw token only ever leaves the server
-- inside the Arabic reset email. 30-minute expiry, single-use.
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

-- Edit profile (2026-12-08): username changes (once per 30 days, see
-- users.username_changed_at) with a handle history so old profile
-- links keep working, and password change by 6-digit email code.
-- username_changed_at lives on users (added below, next to
-- session_version); only the SHA-256 hash of a code is stored.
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

-- Web Push + reminder emails (2026-12-16).
-- See supabase/migration-2026-12-16-push-reminders.sql.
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
alter table admin_announcements add column if not exists image_url text;
alter table users add column if not exists last_seen_at timestamptz;
alter table users add column if not exists reminder_email_opt_out boolean not null default false;
alter table users add column if not exists last_reminder_email_at timestamptz;
create index if not exists users_reminder_idx on users (last_seen_at)
  where reminder_email_opt_out = false;

-- Sponsored ads (2026-12-20). See supabase/migration-2026-12-20-ads.sql.
create table if not exists ads (
  id bigint generated always as identity primary key,
  title text not null,
  body text not null default '',
  image text,
  link_url text not null,
  placement text not null default 'feed' check (placement in ('sidebar', 'feed', 'both')),
  active boolean not null default true,
  status text not null default 'approved'
    check (status in ('pending_payment', 'pending_review', 'approved', 'rejected')),
  starts_at timestamptz,
  ends_at timestamptz,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  advertiser_id bigint references users(id) on delete cascade,
  created_by bigint references users(id) on delete set null,
  package_id text,
  package_days integer,
  price numeric,
  paid boolean not null default false,
  paymob_txn_id text,
  fawaterk_invoice_id text,
  fawaterk_invoice_key text,
  paymob_order_id text,
  payment_proof text,
  payment_ref text,
  review_note text,
  target_interests jsonb not null default '[]'::jsonb,
  target_lang text check (target_lang in ('ar', 'en')),
  target_audience text not null default 'all' check (target_audience in ('all', 'verified', 'new')),
  objective text not null default 'traffic' check (objective in ('traffic', 'whatsapp', 'followers')),
  cta_label text not null default 'visit' check (cta_label in ('visit', 'whatsapp', 'follow', 'learn', 'signup')),
  daily_budget numeric,
  target_lat double precision,
  target_lng double precision,
  target_radius_km numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ads_active_idx on ads (active, status, placement);
create index if not exists ads_advertiser_idx on ads (advertiser_id);
alter table ads enable row level security;
