-- =====================================================================
-- Team Notes — FIX EVERYTHING (run this ONE file, one time)
-- Supabase → your project → SQL Editor → New query → paste ALL of this → Run
--
-- What it fixes, in order:
--   1. THE BIG ONE: the image storage bucket was BLOCKING all uploads
--      ("StorageApiError: new row violates row-level security policy").
--      Every pasted picture got trapped as raw text inside notes/data,
--      writes got too big, saves died, posts vanished on refresh.
--   2. Removes the account-approval gate (unapproved accounts couldn't
--      save anything — notes rejected with an RLS error).
--   3. Gives the database more time per write (120s instead of ~8s) so
--      a big catch-up save can finish instead of being cancelled.
-- =====================================================================

-- ── 1) STORAGE: make the note-images bucket exist, be public, and ACCEPT uploads ──
insert into storage.buckets (id, name, public)
values ('note-images', 'note-images', true)
on conflict (id) do update set public = true;

drop policy if exists "note-images read"   on storage.objects;
drop policy if exists "note-images upload" on storage.objects;
drop policy if exists "note-images update" on storage.objects;
drop policy if exists "note-images delete" on storage.objects;

create policy "note-images read"   on storage.objects for select to public
  using (bucket_id = 'note-images');
create policy "note-images upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'note-images');
create policy "note-images update" on storage.objects for update to authenticated
  using (bucket_id = 'note-images') with check (bucket_id = 'note-images');
create policy "note-images delete" on storage.objects for delete to authenticated
  using (bucket_id = 'note-images');

-- ── 2) Remove the account-approval write-block on every shared table ──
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

-- ── 3) Give writes more time (default ~8s was cancelling big catch-up saves) ──
alter role authenticated set statement_timeout = '120s';
