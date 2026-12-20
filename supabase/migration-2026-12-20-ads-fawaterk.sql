-- Coders ads: Fawaterk replaces Paymob as the primary gateway
-- (2026-12-20). Run once in Supabase BEFORE deploying this code.
-- The invoice id/key bind a paid webhook to its ad server-side.
alter table ads add column if not exists fawaterk_invoice_id text;
alter table ads add column if not exists fawaterk_invoice_key text;
