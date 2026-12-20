-- Coders — verified-account perks (2026-12-20).
-- One pinned comment per post (verified post owners only, enforced
-- in app.js). Everything else in the perks set (feed priority,
-- shiny verified like, ad-review priority, community creation,
-- higher AI limit) is code-only and needs no schema change.
alter table posts
  add column if not exists pinned_comment_id bigint
  references comments(id) on delete set null;

create index if not exists posts_pinned_comment_id_idx
  on posts (pinned_comment_id);
