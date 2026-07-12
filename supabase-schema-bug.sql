-- =====================================================================
-- Team Notes — "small bug" flag on a note (splits the Developer Board)
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.notes add column if not exists bug boolean default false;
