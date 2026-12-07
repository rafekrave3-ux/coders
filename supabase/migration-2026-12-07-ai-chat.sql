-- Coders migration 2026-12-07: "اسأل كوبي" full AI chat.
-- One row per conversation per user, plus its messages. The daily cap
-- (20 user messages per user per day) is counted from ai_messages in
-- app.js, so no extra table is needed. Safe to run twice.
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
