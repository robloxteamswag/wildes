-- =====================================================================
-- Team Notes — extra setup (run this AFTER supabase-schema.sql)
-- SQL Editor → new snippet → paste → Run
-- =====================================================================

-- Comments live directly on each note (simpler + faster to sync)
alter table public.notes add column if not exists comments jsonb default '[]';

-- One small settings row holds things like per-person pay rates
create table if not exists public.app_settings (
  id   int primary key default 1,
  data jsonb default '{}'
);
insert into public.app_settings (id, data) values (1, '{}') on conflict (id) do nothing;

alter table public.app_settings enable row level security;
create policy "team settings" on public.app_settings
  for all to authenticated using (true) with check (true);
