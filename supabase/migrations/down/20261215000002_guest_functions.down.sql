-- Rollback for 07-M5 20261215000002_guest_functions (dev/staging only; never prod: not promoted). Run before
-- 20261215000001.down. Spec 07-B: Data model → Down scripts. One-way once an environment holds a guest visit
-- (05 F1): fix forward instead.
-- Grown per step (plan P-B1): each pass appends its down bullets, so the file keeps the spec's bullet order.
-- B3 part: public.queue_create_guest_visit dropped.
-- B4 part: queue_cancel_visit (05, 20261210000002), queue_refund_visit (07-A, 20261212000002) and
-- private.close_stale_visits (05, 20261210000003, without cron.schedule: the job stays) restored verbatim with grants.
-- B5 part: staff_queue and staff_unserved_visits (05, 20261211000001) and console_audit_events (07-A, 20261212000003)
-- dropped and recreated verbatim with grants (create or replace cannot remove the appended visit_kind column; no
-- object depends on the three views).

drop function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid);

-- queue_cancel_visit (05 verbatim, from 20261210000002):
create or replace function public.queue_cancel_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid,
                                          p_reason text, p_refund boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_visit public.visits%rowtype;
  v_active boolean;
  v_close jsonb;
  v_reason text;
  v_role text;
  v_entry uuid;
  v_existing uuid;
  v_balance integer;
  v_after jsonb;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_visit_id is null or p_refund is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) visit (no lock), authZ, D-41, reason (not stored)
  select * into v_visit from public.visits v where v.id = p_visit_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_visit.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_refund and v_visit.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  v_reason := pg_catalog.btrim(p_reason, E' \t\n\r\u000B\u000C                 　﻿');  -- JS trim() set (spec M2 "Reason trim")
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'visit.cancel', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit → orders), state-dependent codes (stored), mutation
  perform 1 from public.center_memberships m where m.id = v_visit.membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_visit.center_id for share;
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  perform 1 from public.orders o where o.visit_id = p_visit_id order by o.kind for update;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_visit.center_id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');

  begin
    v_close := private.close_visit(p_visit_id, 'staff_cancelled');
    if p_refund then
      insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
      values (v_visit.membership_id, v_visit.user_id, v_visit.center_id, 'refund', 1, p_visit_id)
      returning id into v_entry;
      insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
      values (v_entry, v_visit.user_id, v_visit.center_id, v_reason, p_actor, v_role, p_request_id);
      select coalesce(sum(e.quantity), 0)::integer into v_balance
        from public.credit_ledger e where e.membership_id = v_visit.membership_id;
    end if;
  exception when unique_violation then
    -- defensive (unreachable under the membership lock: a refund needs a cancelled visit); the close is undone too
    if v_entry is not null or not p_refund then
      raise;
    end if;
    select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'refund';
    if v_existing is null then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;

  -- (6) audit: exactly one visit.cancelled row (incl. with a refund; object_id = the visit, D-11)
  v_after := jsonb_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled',
                                'tea_state', v_close->'tea_after', 'shake_state', v_close->'shake_after',
                                'token_no', v_visit.token_no, 'service_day', v_visit.service_day,
                                'refund_entry_id', v_entry);
  if p_refund then
    v_after := v_after || jsonb_build_object('balance_after', v_balance);
  end if;
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'visit.cancelled', 'visit', p_visit_id, v_visit.center_id, v_reason,
          jsonb_build_object('status', 'active', 'tea_state', v_close->'tea_before',
                             'shake_state', v_close->'shake_before'),
          v_after, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'visitId', p_visit_id, 'tokenNo', v_visit.token_no,
                               'visitStatus', 'cancelled', 'endReason', 'staff_cancelled',
                               'teaState', v_close->'tea_after', 'shakeState', v_close->'shake_after',
                               'refundEntryId', v_entry);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean) to service_role;

-- queue_refund_visit (07-A verbatim, from 20261212000002):
create or replace function public.queue_refund_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid,
                                          p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_visit public.visits%rowtype;
  v_active boolean;
  v_reason text;
  v_role text;
  v_entry uuid;
  v_existing uuid;
  v_debit uuid;
  v_balance integer;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_visit_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) visit (no lock), authZ, D-41, reason (not stored)
  select * into v_visit from public.visits v where v.id = p_visit_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_visit.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_visit.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  v_reason := pg_catalog.btrim(p_reason, E' \t\n\r\u000B\u000C                 　﻿');  -- JS trim() set (spec M2 "Reason trim")
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'ledger.refund', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit), state-dependent codes (stored), mutation
  perform 1 from public.center_memberships m where m.id = v_visit.membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_visit.center_id for share;
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type in ('refund', 'adjustment');

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'cancelled' then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', v_visit.status);
  elsif v_existing is not null then
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_visit.center_id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');

  begin
    insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
    values (v_visit.membership_id, v_visit.user_id, v_visit.center_id, 'refund', 1, p_visit_id)
    returning id into v_entry;
  exception when unique_violation then
    -- defensive (unreachable under the membership lock)
    select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type in ('refund', 'adjustment');
    if v_existing is null then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  values (v_entry, v_visit.user_id, v_visit.center_id, v_reason, p_actor, v_role, p_request_id);
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = v_visit.membership_id;
  select e.id into v_debit from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'debit';

  -- (6) audit: one credit.refunded row naming the refund entry (D-11)
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'credit.refunded', 'ledger_entry', v_entry, v_visit.center_id, v_reason,
          null,
          jsonb_build_object('membership_id', v_visit.membership_id, 'visit_id', p_visit_id,
                             'debit_entry_id', v_debit, 'token_no', v_visit.token_no, 'quantity', 1,
                             'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'entryId', v_entry, 'visitId', p_visit_id, 'tokenNo', v_visit.token_no);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_refund_visit(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.queue_refund_visit(uuid, uuid, text, uuid, text) to service_role;

-- private.close_stale_visits (05 verbatim, from 20261210000003; no cron.schedule):
create or replace function private.close_stale_visits() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_n integer := 0;
begin
  for r in
    select v.id, v.membership_id
      from public.visits v
      join public.centers c on c.id = v.center_id
     where v.status = 'active'
       and v.service_day < private.service_day(c.timezone, pg_catalog.now())
     order by v.accepted_at
     limit 500
  loop
    perform 1 from public.center_memberships m where m.id = r.membership_id for update skip locked;
    if not found then
      continue;
    end if;
    -- re-read under the membership lock: every visit writer locks the membership first, so this state is stable
    perform 1
       from public.visits v
       join public.centers c on c.id = v.center_id
      where v.id = r.id
        and v.status = 'active'
        and v.service_day < private.service_day(c.timezone, pg_catalog.now());
    if not found then
      continue;
    end if;
    perform private.day_close_visit(r.id, 'schedule');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke execute on function private.close_stale_visits() from public, anon, authenticated, service_role;

-- staff_queue / staff_unserved_visits (05 verbatim, from 20261211000001):
drop view public.staff_queue;
drop view public.staff_unserved_visits;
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

-- console_audit_events (07-A verbatim, from 20261212000003):
drop view public.console_audit_events;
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
