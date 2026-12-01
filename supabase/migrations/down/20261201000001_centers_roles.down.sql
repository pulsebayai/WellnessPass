-- Rollback for M1 20261201000001_centers_roles (dev/staging only; never prod). Run after 02.down.
-- Part 1 (step 4 objects). Step 6 adds: drop view, drop the 4 new policies, revoke the auth_pins column grant,
-- recreate 01 profiles_select_own, drop the private helpers.
alter table public.profiles drop constraint if exists profiles_display_name_len;
alter table public.auth_pins drop column if exists must_change_pin;
drop table if exists public.role_assignments;
drop table if exists public.centers;
drop function if exists private.role_assignments_before_update();
drop function if exists private.centers_before_write();
drop schema if exists private;
drop type if exists public.staff_role;
