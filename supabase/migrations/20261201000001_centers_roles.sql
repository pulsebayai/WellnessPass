-- M1 centers and center-scoped roles (feature 02-tenancy-roles, schema lock held by 02). Spec: Data model → M1.
-- Part 1 (step 4): schema private, staff_role, centers, role_assignments, triggers, RLS on, table grants,
-- auth_pins.must_change_pin, profiles_display_name_len. Part 2 (step 6, below): helpers, policies, view, remaining grants.

-- private schema first: the trigger functions live there. Not exposed by the Data API.
create schema private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create type public.staff_role as enum ('staff', 'center_admin', 'platform_admin');
grant usage on type public.staff_role to authenticated, service_role;

create table public.centers (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (char_length(slug) between 3 and 40 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
           and slug not in ('demo','admin','api','console','login','tv','new')),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  location text check (location is null or char_length(location) <= 200),
  timezone text not null default 'Asia/Kolkata',
  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  constraint centers_active_consistent check (is_active = (deactivated_at is null))
);
create unique index centers_name_lower_key on public.centers (lower(btrim(name)));

-- Validates the timezone, keeps id/slug/created_at immutable, maintains deactivated_at from is_active.
create function private.centers_before_write() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'invalid_timezone' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and (new.id is distinct from old.id
                           or new.slug is distinct from old.slug
                           or new.created_at is distinct from old.created_at) then
    raise exception 'centers: id, slug and created_at are immutable' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' or new.is_active is distinct from old.is_active then
    new.deactivated_at := case when new.is_active then null else coalesce(new.deactivated_at, now()) end;
  end if;
  return new;
end;
$$;
revoke execute on function private.centers_before_write() from public, anon, authenticated;
create trigger centers_before_write before insert or update on public.centers
  for each row execute function private.centers_before_write();

create table public.role_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.staff_role not null,
  center_id uuid references public.centers (id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  constraint role_assignments_scope check ((role = 'platform_admin') = (center_id is null)),
  constraint role_assignments_revoked_after check (revoked_at is null or revoked_at >= created_at),
  constraint role_assignments_revoked_pair check (revoked_by is null or revoked_at is not null)  -- A-33
);
create unique index role_assignments_one_active_per_center on public.role_assignments (user_id, center_id)
  where revoked_at is null and center_id is not null;
create unique index role_assignments_one_active_platform on public.role_assignments (user_id)
  where revoked_at is null and role = 'platform_admin';
create index role_assignments_center_active on public.role_assignments (center_id) where revoked_at is null;
create index role_assignments_user on public.role_assignments (user_id);

-- Only revocation may change a row; revoked rows are immutable. Exception (FK `on delete set null` when an
-- actor's auth user is deleted): created_by and/or revoked_by going from a value to null, nothing else changed.
create function private.role_assignments_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.user_id, new.role, new.center_id, new.created_at, new.revoked_at)
       is not distinct from (old.id, old.user_id, old.role, old.center_id, old.created_at, old.revoked_at)
     and (new.created_by is null or new.created_by is not distinct from old.created_by)
     and (new.revoked_by is null or new.revoked_by is not distinct from old.revoked_by)
     and (new.created_by is distinct from old.created_by or new.revoked_by is distinct from old.revoked_by) then
    return new;
  end if;
  if old.revoked_at is not null then
    raise exception 'role_assignments: revoked rows are immutable' using errcode = '42501';
  end if;
  if (new.id, new.user_id, new.role, new.center_id, new.created_at, new.created_by)
       is distinct from (old.id, old.user_id, old.role, old.center_id, old.created_at, old.created_by) then
    raise exception 'role_assignments: only revocation may change' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.role_assignments_before_update() from public, anon, authenticated;
create trigger role_assignments_before_update before update on public.role_assignments
  for each row execute function private.role_assignments_before_update();

-- A-1: RLS on before any client grant (no policies until step 6, so clients read 0 rows meanwhile).
alter table public.centers enable row level security;
alter table public.role_assignments enable row level security;

-- Grants (D-14): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES, DELETE) whatever the default privileges gave,
-- then grant exactly the spec's set. No DELETE for anyone; FK cascades run as the table owner.
revoke all on public.centers from anon, authenticated, service_role;
grant select on public.centers to authenticated;
grant select, insert, update on public.centers to service_role;
revoke all on public.role_assignments from anon, authenticated, service_role;
grant select on public.role_assignments to authenticated;
grant select, insert, update on public.role_assignments to service_role;

alter table public.auth_pins add column must_change_pin boolean not null default false;
alter table public.profiles add constraint profiles_display_name_len
  check (char_length(btrim(display_name)) between 1 and 80);

-- Part 2 (step 6): RLS helpers, policies, view my_role_assignments, remaining grants. Spec: Data model → M1.
-- Helpers read assignments live (no role claims in the JWT). All are SQL, STABLE, SECURITY DEFINER (owner
-- postgres, which owns the tables and so is not subject to their RLS: no policy recursion), search_path ''.
-- EXECUTE: the three user_* helpers are service_role only; the five caller-scoped helpers are also EXECUTE for
-- authenticated, because policies run with the caller's privileges (D-24: private is not exposed by the Data
-- API, so they cannot be called as RPCs). Each revokes the default PUBLIC EXECUTE first.

create function private.user_pin_pending(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.auth_pins ap where ap.user_id = p_user and ap.must_change_pin)
$$;
revoke execute on function private.user_pin_pending(uuid) from public, anon, authenticated;
grant execute on function private.user_pin_pending(uuid) to service_role;

create function private.user_center_ids(p_user uuid, p_roles public.staff_role[]) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select ra.center_id
    from public.role_assignments ra
    join public.centers c on c.id = ra.center_id
   where ra.user_id = p_user
     and ra.revoked_at is null
     and ra.role = any (p_roles)
     and c.is_active
     and not private.user_pin_pending(p_user)
$$;
revoke execute on function private.user_center_ids(uuid, public.staff_role[]) from public, anon, authenticated;
grant execute on function private.user_center_ids(uuid, public.staff_role[]) to service_role;

create function private.user_is_platform_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.role_assignments ra
                  where ra.user_id = p_user and ra.role = 'platform_admin' and ra.revoked_at is null)
         and not private.user_pin_pending(p_user)
$$;
revoke execute on function private.user_is_platform_admin(uuid) from public, anon, authenticated;
grant execute on function private.user_is_platform_admin(uuid) to service_role;

create function private.pin_change_pending() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_pin_pending((select auth.uid()))
$$;
revoke execute on function private.pin_change_pending() from public, anon, authenticated;
grant execute on function private.pin_change_pending() to authenticated, service_role;

create function private.my_center_ids(p_roles public.staff_role[] default '{staff,center_admin}')
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select private.user_center_ids((select auth.uid()), p_roles)
$$;
revoke execute on function private.my_center_ids(public.staff_role[]) from public, anon, authenticated;
grant execute on function private.my_center_ids(public.staff_role[]) to authenticated, service_role;

create function private.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_is_platform_admin((select auth.uid()))
$$;
revoke execute on function private.is_platform_admin() from public, anon, authenticated;
grant execute on function private.is_platform_admin() to authenticated, service_role;

-- For 03+ policies.
create function private.has_center_role(p_center uuid, p_roles public.staff_role[] default '{staff,center_admin}')
returns boolean
language sql stable security definer set search_path = '' as $$
  select p_center in (select private.my_center_ids(p_roles))
$$;
revoke execute on function private.has_center_role(uuid, public.staff_role[]) from public, anon, authenticated;
grant execute on function private.has_center_role(uuid, public.staff_role[]) to authenticated, service_role;

create function private.visible_profile_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select ra.user_id
    from public.role_assignments ra
   where ra.revoked_at is null
     and ((select private.is_platform_admin())
          or ra.center_id in (select private.my_center_ids('{center_admin}')))
$$;
revoke execute on function private.visible_profile_ids() from public, anon, authenticated;
grant execute on function private.visible_profile_ids() to authenticated, service_role;

-- Policies: SELECT only, to authenticated; no write policies. Helpers and auth.uid() wrapped in (select …)
-- so each runs once per statement.
create policy centers_select on public.centers
  for select to authenticated
  using ((select private.is_platform_admin()) or id in (select private.my_center_ids()));

create policy role_assignments_select on public.role_assignments
  for select to authenticated
  using ((user_id = (select auth.uid()) and not (select private.pin_change_pending()))
         or (select private.is_platform_admin())
         or center_id in (select private.my_center_ids('{center_admin}')));

drop policy profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) and not (select private.pin_change_pending()));

create policy profiles_select_managed on public.profiles
  for select to authenticated
  using (id in (select private.visible_profile_ids()));

-- AC-35: the pending-PIN flag of visible users; other auth_pins columns stay ungranted (42501).
create policy auth_pins_select_managed on public.auth_pins
  for select to authenticated
  using (user_id in (select private.visible_profile_ids()));
grant select (user_id, must_change_pin) on public.auth_pins to authenticated;

-- The caller's active roles at active centers (platform_admin has no center). security_invoker: the RLS of
-- role_assignments and centers applies, so a pending-PIN user reads 0 rows.
create view public.my_role_assignments with (security_invoker = true) as
  select ra.id, ra.role, ra.center_id,
         c.name as center_name, c.slug as center_slug, c.location as center_location, c.timezone as center_timezone
    from public.role_assignments ra
    left join public.centers c on c.id = ra.center_id
   where ra.user_id = (select auth.uid())
     and ra.revoked_at is null
     and (ra.role = 'platform_admin' or c.is_active);
revoke all on public.my_role_assignments from anon, authenticated, service_role;
grant select on public.my_role_assignments to authenticated, service_role;
