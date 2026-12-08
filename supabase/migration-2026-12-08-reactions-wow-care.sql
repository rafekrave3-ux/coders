-- Reactions: two new kinds from the 7 new animated reaction images
-- (wow, care). comment_reactions.kind is plain text and needs nothing.
-- The server already validates kinds against REACTION_KINDS.
alter table reactions drop constraint if exists reactions_kind_check;
alter table reactions add constraint reactions_kind_check check (kind in ('like', 'love', 'laugh', 'wow', 'sad', 'care', 'angry'));
