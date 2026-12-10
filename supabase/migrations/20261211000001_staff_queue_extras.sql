-- 05-M4 staff_queue extras (05 T10 fix, issue #82; schema + architecture locks lent from 06, owner 10 Dec).
-- Spec: sdlc/features/05-staff-queue/t10-fix.md §4 (Risk 7 fallback). staff_queue and staff_unserved_visits read
-- member names and refund flags through ONE call of private.queue_visit_extras per query instead of two definer
-- calls per row (T10 p95 299 ms on dev, run 48471332193). Columns, order, types, reloptions and grants unchanged.
-- No table, no sequence (A-37: nothing to revoke), no data change. private.queue_member_name / visit_refunded stay.
-- Center filter written `= any (array(select private.my_center_ids(...)))` (T0 re-assessment): an InitPlan run once
-- per query. The M1 form `in (select ...)` is turned into a semi-join whose my_center_ids side the planner may rescan
-- per row (≈ 0.5 ms each on dev); same result, my_center_ids never returns null.

-- Helper (D-24 category: runs as the caller inside security_invoker views, so authenticated needs EXECUTE). Answers
-- only for the caller's staff centers: my_center_ids requires session_live() and no pending PIN (D-34).
-- p_unserved = false: current service day (staff_queue); true: cancelled visits of the last 7 service days
-- (staff_unserved_visits; 7 = NOT_SERVED_WINDOW_DAYS). null behaves as false.
create function private.queue_visit_extras(p_unserved boolean)
returns table (visit_id uuid, member_name text, refunded boolean)
language sql stable security definer set search_path = '' rows 200 as $$
  select v.id, m.display_name,
         exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'refund')
    from public.visits v
    join public.centers c on c.id = v.center_id
    join public.center_memberships m on m.id = v.membership_id
   where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
     and case when p_unserved
              then v.status = 'cancelled' and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7
              else v.service_day = (pg_catalog.now() at time zone c.timezone)::date end
$$;
revoke execute on function private.queue_visit_extras(boolean) from public, anon, authenticated;
grant execute on function private.queue_visit_extras(boolean) to authenticated, service_role;

-- Views (create or replace: same 23 columns in the same order and types; security_invoker restated, I-7).
create or replace view public.staff_queue with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       x.member_name as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(false) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;

create or replace view public.staff_unserved_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       x.member_name as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(true) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.status = 'cancelled'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

-- View grants restated (D-14; same as M1): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES), then SELECT only.
revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;
