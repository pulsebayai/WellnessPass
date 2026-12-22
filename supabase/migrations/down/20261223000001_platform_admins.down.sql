-- Rollback for 12-M1 20261223000001_platform_admins (dev/staging only; never prod). Drops the five functions and
-- restores the 07 audit_reason_required text. Platform admins added through 12 stay active (rows are valid 02 rows)
-- and their audit rows stay (the restored, narrower CHECK does not list their actions, so they still pass). No
-- column is dropped, so this down is safe at any time (05 F1 does not apply).
drop function public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text);
drop function public.admin_remove_platform_admin(uuid, uuid, text, uuid, text);
drop function public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text);
drop function public.admin_check_platform_admin_add(uuid);
drop function private.platform_admin_actor_live(uuid);
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded','credit.adjusted') or reason is not null);
