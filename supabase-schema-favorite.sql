-- =====================================================================
-- Team Notes — private "favorite" (stamp of approval) on a person
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.profiles add column if not exists favorite boolean default false;
