-- =====================================================================
-- Team Notes — pinned notes + tabs shared with developers
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.notes add column if not exists pinned boolean default false;
alter table public.tabs  add column if not exists dev_visible boolean default false;
