-- =====================================================================
-- Team Notes — permanent deletions for Asset Manager (ads + talent)
-- WHY: ads/talent live inside one shared "settings" blob. A stale tab or
-- an old cached device could overwrite that blob and RESURRECT a deleted
-- ad/talent. This table stores deletions in their own place that old code
-- never touches — so once something is deleted, it stays deleted forever.
--
-- HOW TO RUN (one time):
--   1. Supabase → your project → SQL Editor → New query
--   2. Paste this whole file → Run
--   3. Reload the app (hard refresh)
-- =====================================================================

create table if not exists public.am_deletions (
  id         text primary key,        -- the deleted ad's or talent's id
  kind       text not null,           -- 'ads' | 'talent'
  deleted_by text,
  created_at timestamptz default now()
);

alter table public.am_deletions enable row level security;

-- any logged-in teammate can read + add a deletion (you can't un-delete: no delete policy)
drop policy if exists "team am_deletions read"   on public.am_deletions;
drop policy if exists "team am_deletions insert" on public.am_deletions;
create policy "team am_deletions read"   on public.am_deletions for select to authenticated using (true);
create policy "team am_deletions insert" on public.am_deletions for insert to authenticated with check (true);

-- live updates so a delete on one device hides it on the others instantly
-- (guarded so re-running this file never errors with "already member of publication")
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'am_deletions'
  ) then
    alter publication supabase_realtime add table public.am_deletions;
  end if;
end $$;
