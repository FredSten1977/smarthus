-- Innstillinger for Smarthus. Bare edge-funksjonen (service role) har tilgang.
create table if not exists public.smarthus_kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.smarthus_kv enable row level security;
revoke all on public.smarthus_kv from anon, authenticated;
