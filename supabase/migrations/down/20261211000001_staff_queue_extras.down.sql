-- Rollback for 05-M4 20261211000001_staff_queue_extras (dev/staging only; never prod). Run before
-- 20261210000003.down. Spec: sdlc/features/05-staff-queue/t10-fix.md §4. Restores the M1 view text verbatim (from
-- 20261210000001, part 3), restates security_invoker and the grants, then drops the helper. No data involved, so this
-- down is safe at any time (05 F1's one-way rule concerns downs that drop columns holding data; M4 holds none).
create or replace view public.staff_queue with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       private.queue_member_name(v.membership_id) as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       private.visit_refunded(v.id) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.center_id in (select private.my_center_ids('{staff,center_admin}'))
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;

create or replace view public.staff_unserved_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       private.queue_member_name(v.membership_id) as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       private.visit_refunded(v.id) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.center_id in (select private.my_center_ids('{staff,center_admin}'))
   and v.status = 'cancelled'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;

drop function private.queue_visit_extras(boolean);
