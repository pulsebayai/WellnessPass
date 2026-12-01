-- Rollback for M4 20261201000004_drop_app_role (dev/staging only; never prod). Run first, before 03.down.
-- Restores 01's profiles.app_role (not null default 'member') and backfills it from active role assignments:
-- platform_admin row → platform_admin, else center_admin row → admin, else staff row → staff, else member.
-- The M4 platform_admin assignments and their audit rows stay (audit rows are immutable).
create type public.app_role as enum ('member', 'staff', 'admin', 'platform_admin');
alter table public.profiles add column app_role public.app_role not null default 'member';
grant usage on type public.app_role to service_role;

update public.profiles p set app_role = case
    when exists (select 1 from public.role_assignments ra
                  where ra.user_id = p.id and ra.revoked_at is null and ra.role = 'platform_admin') then 'platform_admin'
    when exists (select 1 from public.role_assignments ra
                  where ra.user_id = p.id and ra.revoked_at is null and ra.role = 'center_admin') then 'admin'
    when exists (select 1 from public.role_assignments ra
                  where ra.user_id = p.id and ra.revoked_at is null and ra.role = 'staff') then 'staff'
    else 'member' end::public.app_role;
