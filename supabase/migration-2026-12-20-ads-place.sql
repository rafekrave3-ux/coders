-- Coders ads place targeting (2026-12-20, Rafiq): advertiser ads are
-- targeted by a confirmed map pin + circle radius only (no all/verified
-- audience choice); only admin house ads reach everyone. Users may
-- optionally save a private location point in their profile — it is
-- used server-side for ad matching and never shown to anyone.
-- Run once in Supabase AFTER migration-2026-12-20-ads.sql and
-- migration-2026-12-20-ads-wizard.sql, BEFORE deploying this code.
alter table ads add column if not exists target_lat double precision;
alter table ads add column if not exists target_lng double precision;
alter table ads add column if not exists target_radius_km numeric;
alter table users add column if not exists geo_lat double precision;
alter table users add column if not exists geo_lng double precision;
alter table users add column if not exists geo_label text;
