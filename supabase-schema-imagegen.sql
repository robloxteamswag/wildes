-- =====================================================================
-- Team Notes — Image Generation feed (a second kind of post)
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.notes add column if not exists kind text default 'note';
