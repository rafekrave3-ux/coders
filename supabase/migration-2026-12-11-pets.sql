-- Pets (الحيوان الأليف) — 2026-12-11
-- One pet per user (user_pets.user_id unique); pet_feeds records every
-- feed (own + others) so the 1-hour-per-feeder cooldown and the feed log
-- both read from one table. Stats decay server-side from last_updated
-- (see lib/pets.js) — the client clock is never trusted.
-- PREPARED ONLY — do NOT apply by hand here; the owner applies it in
-- the Supabase dashboard (SQL editor) when ready to ship.
create table if not exists user_pets (
  id bigint generated always as identity primary key,
  user_id bigint not null unique references users (id) on delete cascade,
  pet_type text not null check (pet_type in ('cat', 'dog', 'fox', 'robot')),
  hunger integer not null default 80 check (hunger between 0 and 100),
  happiness integer not null default 80 check (happiness between 0 and 100),
  energy integer not null default 80 check (energy between 0 and 100),
  xp integer not null default 0 check (xp >= 0),
  level integer not null default 1 check (level >= 1),
  last_played_at timestamptz,
  last_updated timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create table if not exists pet_feeds (
  id bigint generated always as identity primary key,
  feeder_id bigint not null references users (id) on delete cascade,
  owner_id bigint not null references users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists pet_feeds_owner_created_idx on pet_feeds (owner_id, created_at desc);
create index if not exists pet_feeds_feeder_owner_idx on pet_feeds (feeder_id, owner_id, created_at desc);
-- RLS deny-all (same pattern as every other table): the server uses the
-- service-role key and is the only writer/reader.
alter table user_pets enable row level security;
alter table pet_feeds enable row level security;
