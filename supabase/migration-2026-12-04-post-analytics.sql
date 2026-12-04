-- Per-post analytics (2026-12-04): post_views records one view per viewer
-- per post per day (enforced in code, same pattern as profile_views).
-- Idempotent: safe to run more than once.
create table if not exists post_views (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  viewer_id bigint not null references users(id) on delete cascade,
  viewed_at timestamptz not null default now()
);
create index if not exists post_views_post_id_idx on post_views (post_id, viewed_at desc);
create index if not exists post_views_viewer_day_idx on post_views (post_id, viewer_id, viewed_at desc);
