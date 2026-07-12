-- =====================================================================
-- Team Notes — work log: tie a time entry to a game
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.time_entries
  add column if not exists game_id uuid references public.games on delete set null;
