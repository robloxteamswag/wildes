-- =====================================================================
-- Team Notes — roles & per-developer game access
-- Run this in Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================

-- which games each developer is allowed to see (empty = none yet)
alter table public.profiles add column if not exists game_ids jsonb default '[]';

-- let role/access changes show up live for the affected person
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profiles'
  ) then
    alter publication supabase_realtime add table public.profiles;
  end if;
end $$;

-- let an admin remove a teammate's profile (e.g. test accounts)
drop policy if exists "profiles delete" on public.profiles;
create policy "profiles delete" on public.profiles
  for delete to authenticated using (public.is_admin());
