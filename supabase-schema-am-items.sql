-- =====================================================================
-- Team Notes — durable storage for Asset Manager (ads + talent)
-- WHY: ads/talent used to live ONLY inside one shared "settings" blob.
-- A stale tab or an old cached device (e.g. an iPhone still on old code)
-- could overwrite that whole blob and WIPE everyone your team just added,
-- or REVERT a Bad/Average/Good rating back to "needs review".
--
-- This table gives every talent + ad its OWN row, in its own place that
-- old code never touches. Even if a stale device blanks the settings blob,
-- the people your team added are still safe here and come right back on the
-- next load. Same trick that finally stopped deleted ads coming back.
--
-- HOW TO RUN (one time):
--   1. Supabase → your project → SQL Editor → New query
--   2. Paste this whole file → Run
--   3. Reload the app (hard refresh, and reopen the iPhone app)
-- =====================================================================

create table if not exists public.am_items (
  id         text primary key,        -- the ad's or talent's id
  kind       text not null,           -- 'ads' | 'talent'
  data       jsonb not null,          -- the whole item (name, price, images, tier, status, _t, …)
  updated_at timestamptz default now()
);

alter table public.am_items enable row level security;

-- any logged-in teammate can read, add, update, and delete their team's items
drop policy if exists "team am_items read"   on public.am_items;
drop policy if exists "team am_items insert" on public.am_items;
drop policy if exists "team am_items update" on public.am_items;
drop policy if exists "team am_items delete" on public.am_items;
create policy "team am_items read"   on public.am_items for select to authenticated using (true);
create policy "team am_items insert" on public.am_items for insert to authenticated with check (true);
create policy "team am_items update" on public.am_items for update to authenticated using (true) with check (true);
create policy "team am_items delete" on public.am_items for delete to authenticated using (true);

-- live updates so an add / rating on one device shows on the others instantly
-- (guarded so re-running this file never errors with "already member of publication")
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'am_items'
  ) then
    alter publication supabase_realtime add table public.am_items;
  end if;
end $$;
