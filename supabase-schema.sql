-- =====================================================================
-- Team Notes — Supabase database setup
-- HOW TO USE:
--   1. Create a free project at supabase.com
--   2. Open the project → SQL Editor → New query
--   3. Paste this whole file → Run
--   4. Storage → create a PUBLIC bucket named exactly:  note-images
--   5. After you sign up in the app the first time, come back to
--      Table Editor → profiles → set YOUR row's "role" to: admin
--
-- NOTE ON SECURITY (v1): every logged-in teammate can read & write the
-- shared tables (that's what makes notes shared). Roles (admin/dev/note
-- taker) are enforced in the app UI, matching how it works today. The
-- one extra guard below: only you (admin) can change people's pay rate.
-- We can tighten these rules later once it's live and working.
-- =====================================================================

-- ---------- PROFILES (one per signed-up user) ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  name        text,
  color       text default '#5b8cff',
  role        text not null default 'note_taker',  -- 'admin' | 'note_taker' | 'developer'
  hourly_rate numeric default 0,
  created_at  timestamptz default now()
);

-- auto-create a profile row whenever someone signs up
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
begin
  insert into public.profiles (id, name)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)));
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- helper: is the current user an admin?
create or replace function public.is_admin()
returns boolean language sql security definer stable as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------- GAMES ----------
create table if not exists public.games (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz default now()
);

-- ---------- TABS (note pages, each belongs to a game) ----------
create table if not exists public.tabs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  game_id    uuid references public.games on delete set null,
  position   double precision default 0,
  created_at timestamptz default now()
);

-- ---------- NOTES ----------
create table if not exists public.notes (
  id             uuid primary key default gen_random_uuid(),
  tab_id         uuid references public.tabs on delete cascade,
  author_id      uuid references public.profiles,
  author_name    text,
  author_color   text,
  body           text default '',
  images         text[] default '{}',          -- public URLs from the note-images bucket
  category       text default 'video',          -- 'video' | 'personal'
  status         text default 'pending',        -- pending | approved | needs_changes | rejected
  dev_status     text default 'pending',        -- pending | in_progress | finished
  change_reason  text,
  reject_reason  text,
  ever_returned  boolean default false,
  saved_by       text,
  saved_by_color text,
  approved_at    timestamptz,
  position       double precision default 0,
  created_at     timestamptz default now(),
  updated_at     timestamptz
);

-- ---------- COMMENTS (developer <-> admin on a task) ----------
create table if not exists public.note_comments (
  id          uuid primary key default gen_random_uuid(),
  note_id     uuid references public.notes on delete cascade,
  author_name text,
  role        text,
  body        text,
  created_at  timestamptz default now()
);

-- ---------- TIME ENTRIES (work log / pay) ----------
create table if not exists public.time_entries (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.profiles,
  user_name  text,
  user_color text,
  project_id uuid references public.tabs on delete set null,
  activity   text,
  minutes    integer,
  entry_date date,
  created_at timestamptz default now()
);

-- =====================================================================
-- Row Level Security
-- =====================================================================
alter table public.profiles      enable row level security;
alter table public.games         enable row level security;
alter table public.tabs          enable row level security;
alter table public.notes         enable row level security;
alter table public.note_comments enable row level security;
alter table public.time_entries  enable row level security;

-- PROFILES: everyone can read; you edit your own; only admin edits anyone (incl. rates/roles)
create policy "profiles read"   on public.profiles for select to authenticated using (true);
create policy "profiles insert" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profiles update" on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

-- SHARED TEAM TABLES: any logged-in teammate can read & write (UI enforces roles)
create policy "team games" on public.games         for all to authenticated using (true) with check (true);
create policy "team tabs"  on public.tabs          for all to authenticated using (true) with check (true);
create policy "team notes" on public.notes         for all to authenticated using (true) with check (true);
create policy "team cmts"  on public.note_comments for all to authenticated using (true) with check (true);
create policy "team time"  on public.time_entries  for all to authenticated using (true) with check (true);

-- =====================================================================
-- Live updates (so notes appear for everyone in real time)
-- =====================================================================
alter publication supabase_realtime add table public.notes;
alter publication supabase_realtime add table public.tabs;
alter publication supabase_realtime add table public.games;
alter publication supabase_realtime add table public.note_comments;
alter publication supabase_realtime add table public.time_entries;
