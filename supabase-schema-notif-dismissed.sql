-- =====================================================================
-- Team Notes — DISMISSED NOTIFICATIONS get their own table
-- WHY: dismissals used to live inside the one big shared "settings" blob,
-- which is fragile (save races, size, one bad note aborting the whole save).
-- That's why "I dismiss it, it comes back" kept happening. This table gives
-- every dismissal its OWN tiny row — a single, reliable write that nothing
-- else can block or overwrite. Same trick that fixed Asset Manager for good.
--
-- Deliberately NOT behind the approval gate: dismissing a notification is
-- harmless, and we never want it blocked.
--
-- HOW TO RUN (one time):
--   1. Supabase → your project → SQL Editor → New query
--   2. Paste this whole file → Run
--   3. Reload the app (hard refresh)
-- =====================================================================

create table if not exists public.notif_dismissed (
  user_id    text not null,          -- whose notifications (the profile/account id)
  notif_key  text not null,          -- the thing dismissed (e.g. 'rej-<noteid>')
  created_at timestamptz default now(),
  primary key (user_id, notif_key)
);

alter table public.notif_dismissed enable row level security;

-- any logged-in teammate can read/add/remove their own dismissals
drop policy if exists "notif_dismissed all" on public.notif_dismissed;
create policy "notif_dismissed all" on public.notif_dismissed for all to authenticated using (true) with check (true);

-- live updates so a dismiss on one device clears it on the others (guarded so re-running never errors)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notif_dismissed'
  ) then
    alter publication supabase_realtime add table public.notif_dismissed;
  end if;
end $$;
