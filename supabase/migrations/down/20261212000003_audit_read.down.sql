-- Rollback for 07-M3 20261212000003_audit_read (dev/staging only; never prod: not promoted). Run first, before
-- 20261212000002.down. Spec: Data model → Down scripts. No data is involved, so this down is safe at any time.
-- Effect: authenticated reads no audit_events (42501) and console_audit_events is gone.
drop view public.console_audit_events;
revoke select (id, occurred_at, actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after)
  on public.audit_events from authenticated;
drop policy audit_events_select_admin on public.audit_events;
drop index public.audit_events_center_category;
drop index public.audit_events_center_keyset;
-- Amended 12 Dec 19:23 (owner): M3 drops the 02 index; recreate it verbatim (20261201000002 l.29).
create index audit_events_center_time on public.audit_events (center_id, occurred_at desc);
