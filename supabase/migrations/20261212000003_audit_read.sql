-- 07-M3: console audit read path (07 spec FR-3, O-6, D-64). authenticated reads audit_events through a column grant
-- (no request_id) and RLS: center admins of the row's (active) center, platform admins all. One security_invoker view
-- adds the category and resolves names under the caller's existing RLS. No table write grant, no definer, no
-- sequence (A-37), no data change. The D-23 checks are unchanged.

-- Keyset per center (ties on occurred_at exist: one job transaction writes many visit.day_closed rows with one now()).
create index audit_events_center_keyset on public.audit_events (center_id, occurred_at desc, id desc);
-- Amended 12 Dec 19:23 (owner, A5 block): with the 02 index present the planner chose it and applied `id < cursor`
-- as a Filter (deep all-ties pages unbounded); the keyset index makes it redundant.
drop index public.audit_events_center_time;  -- (center_id, occurred_at desc) is a prefix of audit_events_center_keyset
-- Keyset per center and category. The expression is the view's `category` verbatim, so a category filter on the
-- view is matched to this index (split_part and CASE are immutable).
create index audit_events_center_category on public.audit_events (center_id,
  (case split_part(action, '.', 1) when 'account' then 'role' when 'order' then 'visit' when 'platform' then 'center'
        else split_part(action, '.', 1) end),
  occurred_at desc, id desc);

-- RLS was enabled with no policy (02 M2); the template (check inside an `or`, hashed SubPlan) applies.
create policy audit_events_select_admin on public.audit_events
  for select to authenticated
  using ((select private.is_platform_admin())
         or center_id in (select private.my_center_ids('{center_admin}')));

-- Column grant (D-14 rule: table-level stays revoked; request_id stays unreadable).
grant select (id, occurred_at, actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after)
  on public.audit_events to authenticated;

create view public.console_audit_events with (security_invoker = true) as
select a.id, a.occurred_at, a.center_id,
       (case split_part(a.action, '.', 1) when 'account' then 'role' when 'order' then 'visit'
             when 'platform' then 'center' else split_part(a.action, '.', 1) end) as category,
       a.action, a.actor_id, a.actor_role, pa.display_name as actor_name,
       a.object_type, a.object_id, a.reason, a.before, a.after,
       coalesce(ms.id, ma.id) as subject_membership_id,
       coalesce(ms.display_name, ma.display_name, pr.display_name) as subject_name,
       vi.token_no,
       ce.name as center_name, ce.timezone as center_timezone
  from public.audit_events a
  left join public.centers ce on ce.id = a.center_id
  left join public.profiles pa on pa.id = a.actor_id
  left join public.credit_ledger le on a.object_type = 'ledger_entry' and le.id = a.object_id
  left join public.orders o on a.object_type = 'order' and o.id = a.object_id
  left join public.visits vi on vi.id = (case a.object_type when 'visit' then a.object_id
                                                            when 'order' then o.visit_id
                                                            when 'ledger_entry' then le.visit_id end)
  left join public.center_memberships ms on ms.id = (case a.object_type when 'membership' then a.object_id
                                                                        when 'ledger_entry' then le.membership_id
                                                                        when 'visit' then vi.membership_id
                                                                        when 'order' then vi.membership_id end)
  left join public.center_memberships ma on a.object_type = 'account' and ma.user_id = a.object_id
                                         and ma.center_id = a.center_id
  left join public.role_assignments ra on a.object_type = 'role_assignment' and ra.id = a.object_id
  left join public.profiles pr on pr.id = (case a.object_type when 'role_assignment' then ra.user_id
                                                              when 'account' then a.object_id end);

revoke all on public.console_audit_events from anon, authenticated, service_role;
grant select on public.console_audit_events to authenticated, service_role;
