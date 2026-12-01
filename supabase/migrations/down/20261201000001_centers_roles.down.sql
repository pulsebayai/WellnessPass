-- Rollback for M1 20261201000001_centers_roles (dev/staging only; never prod). Run after 02.down.
-- Part 2 (step 6 objects): view, policies, auth_pins column grant, 01 profiles_select_own, private helpers.
drop view if exists public.my_role_assignments;
drop policy if exists centers_select on public.centers;
drop policy if exists role_assignments_select on public.role_assignments;
drop policy if exists profiles_select_managed on public.profiles;
drop policy if exists auth_pins_select_managed on public.auth_pins;
revoke select (user_id, must_change_pin) on public.auth_pins from authenticated;
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = (select auth.uid()));
drop function if exists private.visible_profile_ids();
drop function if exists private.has_center_role(uuid, public.staff_role[]);
drop function if exists private.is_platform_admin();
drop function if exists private.my_center_ids(public.staff_role[]);
drop function if exists private.pin_change_pending();
drop function if exists private.user_is_platform_admin(uuid);
drop function if exists private.user_center_ids(uuid, public.staff_role[]);
drop function if exists private.user_pin_pending(uuid);

-- Part 1 (step 4 objects).
alter table public.profiles drop constraint if exists profiles_display_name_len;
alter table public.auth_pins drop column if exists must_change_pin;
drop table if exists public.role_assignments;
drop table if exists public.centers;
drop function if exists private.role_assignments_before_update();
drop function if exists private.centers_before_write();
drop schema if exists private;
drop type if exists public.staff_role;
