-- =====================================================================
-- Team Notes — REMOVE the account-approval gate
-- WHY: the approval rule (supabase-schema-approval.sql) blocks ALL writes
-- from any account that isn't approved=true. That was silently rejecting
-- notes, dismissals, and settings — the "I post a note / dismiss and it
-- disappears" problem. This restores the simple rule: anyone signed in can
-- read + write. New signups are usable immediately (no approval step).
--
-- Safe to run once. Reversible: re-run supabase-schema-approval.sql to put
-- the gate back later if you want it.
--
-- HOW TO RUN:
--   1. Supabase → your project → SQL Editor → New query
--   2. Paste this whole file → Run
--   3. Hard-refresh the app (and reopen the iPhone one)
-- =====================================================================

-- 1) Restore the simple "any signed-in teammate can read + write" policies
--    on every shared table (replacing the approval-gated versions).
drop policy if exists "team games" on public.games;
create policy "team games" on public.games for all to authenticated using (true) with check (true);

drop policy if exists "team tabs" on public.tabs;
create policy "team tabs" on public.tabs for all to authenticated using (true) with check (true);

drop policy if exists "team notes" on public.notes;
create policy "team notes" on public.notes for all to authenticated using (true) with check (true);

drop policy if exists "team cmts" on public.note_comments;
create policy "team cmts" on public.note_comments for all to authenticated using (true) with check (true);

drop policy if exists "team time" on public.time_entries;
create policy "team time" on public.time_entries for all to authenticated using (true) with check (true);

drop policy if exists "team settings" on public.app_settings;
create policy "team settings" on public.app_settings for all to authenticated using (true) with check (true);

-- 2) Make sure nobody stays "pending" — approve everyone who already exists,
--    and make NEW signups approved by default (so the app's pending screen
--    never blocks them either).
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'approved'
  ) then
    alter table public.profiles alter column approved set default true;
    update public.profiles set approved = true;
  end if;
end $$;
