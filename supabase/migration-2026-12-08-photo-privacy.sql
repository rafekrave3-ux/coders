-- Photo privacy: who can open a user's profile photo / cover photo.
-- Values: 'public' (everyone, incl. guests) | 'followers' (people who
-- follow me) | 'following' (people I follow) | 'private' (only me).
-- Default 'public': nothing changes for existing users until they
-- change it in Settings. The server treats a missing column as
-- 'public', so the code works before this migration is applied.
alter table users add column if not exists avatar_visibility text not null default 'public';
alter table users add column if not exists cover_visibility text not null default 'public';
