-- =====================================================================
-- Team Notes — RUN THIS ONE FILE to add every column the app needs.
-- Safe to run anytime (idempotent). Supabase: SQL Editor → new snippet → paste → Run
-- =====================================================================

-- profiles
alter table public.profiles add column if not exists roles     jsonb   default '[]';
alter table public.profiles add column if not exists game_ids  jsonb   default '[]';
alter table public.profiles add column if not exists favorite  boolean default false;

-- backfill the roles array from the old single-role column
update public.profiles
  set roles = to_jsonb(array[coalesce(role, 'note_taker')])
  where roles is null or roles = '[]'::jsonb;

-- notes
alter table public.notes add column if not exists comments jsonb   default '[]';
alter table public.notes add column if not exists bug      boolean default false;
alter table public.notes add column if not exists kind     text    default 'note';
alter table public.notes add column if not exists pinned   boolean default false;
alter table public.notes add column if not exists mentions jsonb   default '[]';

-- tabs
alter table public.tabs add column if not exists dev_visible  boolean default false;
alter table public.tabs add column if not exists dev_user_ids jsonb   default '[]';
alter table public.tabs add column if not exists highlighted  boolean default false;

-- time entries
alter table public.time_entries add column if not exists game_id uuid references public.games on delete set null;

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

-- ---------- ACCOUNT APPROVAL GATE ----------
-- New signups are approved=false and can't read/write notes until an admin lets them in.
-- Grandfather (approve everyone who already exists) runs ONLY when the column is first created,
-- so re-running this file never approves someone you're still deciding on.
do $$
declare col_existed boolean;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'approved'
  ) into col_existed;
  if not col_existed then
    alter table public.profiles add column approved boolean not null default false;
    update public.profiles set approved = true;
  end if;
end $$;
update public.profiles set approved = true where role = 'admin' or roles @> '["admin"]'::jsonb;

create or replace function public.is_approved()
returns boolean language sql security definer stable as $$
  select exists (select 1 from public.profiles where id = auth.uid() and approved = true);
$$;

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

-- ---------- ALLOW DELETING TEAMMATES WHO HAVE NOTES / TIME ----------
-- Switch these links to ON DELETE SET NULL so removing an account doesn't hit
-- 'violates foreign key constraint'. Notes/time stay; the name is kept as text.
alter table public.notes drop constraint if exists notes_author_id_fkey;
alter table public.notes add constraint notes_author_id_fkey
  foreign key (author_id) references public.profiles(id) on delete set null;
alter table public.time_entries drop constraint if exists time_entries_user_id_fkey;
alter table public.time_entries add constraint time_entries_user_id_fkey
  foreign key (user_id) references public.profiles(id) on delete set null;
