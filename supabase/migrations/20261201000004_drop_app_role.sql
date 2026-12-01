-- M4 drop profiles.app_role (feature 02-tenancy-roles, schema lock held by 02). Spec: Data model → M4, AC-30.
-- Each platform_admin profile gets a platform_admin role assignment and one system audit row; staff/admin
-- profiles get nothing (the fixture seed re-assigns them). Aborts if a staff/admin profile has a phone
-- outside the fixture range, so no real account silently loses its role. Then the column and type go.
do $$ begin
  if exists (select 1 from public.profiles
             where app_role in ('staff','admin') and phone_e164 !~ '^\+9190000[0-9]{5}$') then
    raise exception '02: non-fixture staff/admin profiles exist; assign their roles manually before this migration';
  end if;
end $$;

with ins as (
  insert into public.role_assignments (user_id, role, center_id)
  select id, 'platform_admin', null from public.profiles where app_role = 'platform_admin'
  on conflict do nothing
  returning id, user_id)
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, after)
select null, 'system', 'role.assigned', 'role_assignment', id, null, 'migration 02: app_role → role_assignments',
       jsonb_build_object('user_id', user_id, 'role', 'platform_admin')
from ins;

alter table public.profiles drop column app_role;
drop type public.app_role;
