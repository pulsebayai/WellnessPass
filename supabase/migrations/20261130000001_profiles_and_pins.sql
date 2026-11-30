-- 0001 profiles and pins (feature 01-walking-skeleton, schema lock held by 01)
-- app_role is TEMPORARY: 02-tenancy-roles replaces it with center-scoped role assignments.
create type public.app_role as enum ('member', 'staff', 'admin', 'platform_admin');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  phone_e164 text not null unique check (phone_e164 ~ '^\+91[6-9][0-9]{9}$'),
  app_role public.app_role not null default 'member',
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
revoke insert, update, delete, truncate on public.profiles from anon, authenticated;
grant select on public.profiles to anon, authenticated;
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = (select auth.uid()));

create table public.auth_pins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  pin_hash text not null,
  failed_attempts int not null default 0 check (failed_attempts >= 0),
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.auth_pins enable row level security;
revoke all on public.auth_pins from anon, authenticated;
-- no policies: service role only

-- Per-IP fixed-window counter for pin-login (architect decision during step 6; see plan Deviations).
create table public.auth_rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count int not null default 0
);
alter table public.auth_rate_limits enable row level security;
revoke all on public.auth_rate_limits from anon, authenticated;

-- Atomic increment used by pin-login (service role). Returns the count in the current window.
create function public.hit_rate_limit(p_key text, p_window_seconds int)
returns int language sql security definer set search_path = public as $$
  insert into public.auth_rate_limits as r (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    count = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning count;
$$;
revoke execute on function public.hit_rate_limit(text, int) from public, anon, authenticated;
