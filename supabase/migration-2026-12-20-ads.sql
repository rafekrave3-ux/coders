-- Coders (كودرز) — sponsored ads (2026-12-20).
-- Run once in the Supabase SQL editor BEFORE deploying this code.
-- Sidebar (large screens) + in-feed sponsored cards, managed from the
-- admin panel, plus self-serve «أعلن معانا»: a signed-in user creates
-- an ad, pays online via Paymob (webhook confirms automatically), the
-- content is reviewed before showing, and the ad then activates by
-- itself for the package duration. InstaPay proof is a manual fallback.
-- RLS deny-all: only the server (service role) reads/writes it.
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
