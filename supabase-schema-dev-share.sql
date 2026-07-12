-- =====================================================================
-- Team Notes — share a tab with SPECIFIC developers + highlight a tab
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.tabs add column if not exists dev_user_ids jsonb default '[]';
alter table public.tabs add column if not exists highlighted   boolean default false;
