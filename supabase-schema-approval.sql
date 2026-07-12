-- =====================================================================
-- Team Notes — ACCOUNT APPROVAL GATE  (REAL, database-level security)
-- Run this ONCE: Supabase → SQL Editor → new snippet → paste → Run.
-- Safe to re-run (it won't re-approve people you're still deciding on).
--
-- What it does: a brand-new signup is "not approved" and literally cannot
-- read or write a single note/tab/game until an admin lets them in from
-- Settings → Team & Roles. This is enforced by the DATABASE, so it holds
-- even if someone tries to go around the app.
-- =====================================================================

-- 1) Add the "approved" flag. New accounts default to NOT approved.
--    The grandfather (approve everyone who already exists) runs ONLY the
--    first time this column is created, so re-running this file later will
--    never accidentally approve someone who's still pending.
do $$
declare col_existed boolean;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'approved'
  ) into col_existed;

  if not col_existed then
    alter table public.profiles add column approved boolean not null default false;
    update public.profiles set approved = true;   -- grandfather the current team
  end if;
end $$;

-- 2) Admins are always approved (safe to re-run).
update public.profiles set approved = true
  where role = 'admin' or roles @> '["admin"]'::jsonb;

-- 3) Helper: is the logged-in user approved?
create or replace function public.is_approved()
returns boolean language sql security definer stable as $$
  select exists (select 1 from public.profiles where id = auth.uid() and approved = true);
$$;

-- 4) Lock the shared tables to approved teammates only.
--    Unapproved accounts can't READ or WRITE notes/tabs/games/comments/time/settings.
drop policy if exists "team games" on public.games;
create policy "team games" on public.games for all to authenticated
  using (public.is_approved()) with check (public.is_approved());

drop policy if exists "team tabs" on public.tabs;
create policy "team tabs" on public.tabs for all to authenticated
  using (public.is_approved()) with check (public.is_approved());

drop policy if exists "team notes" on public.notes;
create policy "team notes" on public.notes for all to authenticated
  using (public.is_approved()) with check (public.is_approved());

drop policy if exists "team cmts" on public.note_comments;
create policy "team cmts" on public.note_comments for all to authenticated
  using (public.is_approved()) with check (public.is_approved());

drop policy if exists "team time" on public.time_entries;
create policy "team time" on public.time_entries for all to authenticated
  using (public.is_approved()) with check (public.is_approved());

drop policy if exists "team settings" on public.app_settings;
create policy "team settings" on public.app_settings for all to authenticated
  using (public.is_approved()) with check (public.is_approved());

-- Note: profiles stay readable so the login/team screens work; that's just
-- names/colors, never your notes.

-- =====================================================================
-- 5) Let an admin DELETE a teammate even if they've written notes / logged time.
--    Without this you get: 'violates foreign key constraint notes_author_id_fkey'.
--    We switch the links to ON DELETE SET NULL — the notes/time stay (the name is
--    kept as plain text), they just stop pointing at the deleted account.
-- =====================================================================
alter table public.notes drop constraint if exists notes_author_id_fkey;
alter table public.notes
  add constraint notes_author_id_fkey
  foreign key (author_id) references public.profiles(id) on delete set null;

alter table public.time_entries drop constraint if exists time_entries_user_id_fkey;
alter table public.time_entries
  add constraint time_entries_user_id_fkey
  foreign key (user_id) references public.profiles(id) on delete set null;
