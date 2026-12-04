-- Coders migration 2026-12-04: AI code explanations ("اشرح الكود").
-- One cached Arabic explanation per code post, generated once by Gemini
-- and read by every reader after that. Safe to run twice.
create table if not exists post_explanations (
  id bigint generated always as identity primary key,
  post_id bigint not null references posts(id) on delete cascade,
  explanation text not null,
  model text,
  created_at timestamptz not null default now(),
  unique (post_id)
);
create index if not exists post_explanations_post_id_idx on post_explanations (post_id);
