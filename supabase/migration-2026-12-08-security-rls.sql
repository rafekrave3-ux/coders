-- Coders security fix C2: enable Row Level Security on every table.
--
-- With RLS ON and NO permissive policies, direct PostgREST access as
-- the anon key (or any authenticated JWT) is denied on every table.
-- The server talks to Postgres with the SERVICE-ROLE key, which
-- bypasses RLS, so the API keeps working unchanged.
--
-- APPLY ORDER (critical): set SUPABASE_SERVICE_ROLE_KEY in Vercel
-- production FIRST, push the code that uses it SECOND, and apply this
-- migration THIRD. Applying it while the live server still runs on
-- the anon key breaks the live site (deny-all).
alter table users enable row level security;
alter table user_links enable row level security;
alter table user_interests enable row level security;
alter table follows enable row level security;
alter table posts enable row level security;
alter table post_images enable row level security;
alter table poll_options enable row level security;
alter table poll_votes enable row level security;
alter table reactions enable row level security;
alter table comments enable row level security;
alter table comment_reactions enable row level security;
alter table bookmarks enable row level security;
alter table reposts enable row level security;
alter table reports enable row level security;
alter table verification_requests enable row level security;
alter table preferences enable row level security;
alter table admin_audit_log enable row level security;
alter table notifications enable row level security;
alter table admin_announcements enable row level security;
alter table announcement_reads enable row level security;
alter table conversations enable row level security;
alter table conversation_members enable row level security;
alter table messages enable row level security;
alter table communities enable row level security;
alter table community_members enable row level security;
alter table companies enable row level security;
alter table company_follows enable row level security;
alter table jobs enable row level security;
alter table articles enable row level security;
alter table profile_views enable row level security;
alter table post_views enable row level security;
alter table user_backup_codes enable row level security;
alter table user_skills enable row level security;
alter table user_experience enable row level security;
alter table user_projects enable row level security;
alter table post_explanations enable row level security;
alter table ai_chats enable row level security;
alter table ai_messages enable row level security;
