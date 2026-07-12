-- =====================================================================
-- Team Notes — multiple roles per person
-- Run in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================
alter table public.profiles add column if not exists roles jsonb default '[]';

-- backfill the new array from the old single-role column
update public.profiles
  set roles = to_jsonb(array[coalesce(role, 'note_taker')])
  where roles is null or roles = '[]'::jsonb;
