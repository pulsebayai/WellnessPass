-- 07-M5 guest functions (feature 07-admin-override-guest, schema lock held by 07). Spec 07-B: Data model → M5; D-65.
-- Grown in place across B3–B5 (plan P-B1: never `db push`ed to a persistent DB before merge; the parts present
-- always follow the spec part order 1–6).
-- Part 1 (step B3): public.queue_create_guest_visit (definer, service_role only) behind queue-action action `guest`
-- (D-22: authZ, mutation, exactly one audit row, idempotency, one transaction). The menu resolution, token and order
-- blocks are copied from member_check_in (20261210000002) with user_id null and no ledger insert.
-- Lock order: idempotency key → center (share) → pg_advisory_xact_lock(4, hashtext(center || day)) → inserts.
-- No sequence (A-37), no new advisory-lock class, no new private helper, no new trigger function.
-- Parts 2–4 (step B4; D-54, D-55 amended): queue_cancel_visit (05 body, 20261210000002) and queue_refund_visit (07-A
-- body, 20261212000002) refuse a refund on a guest visit with {ok:false, code:'not_refundable', visitKind:'guest'} in
-- step (3), right after the authZ `forbidden` check and before the D-41 and reason checks, so before the claim (not
-- stored); close_stale_visits (05 body, 20261210000003) locks a guest visit's own row with SKIP LOCKED instead of a
-- membership (no cron.schedule here: the job is unchanged). Everything else in the three bodies is verbatim; same
-- signatures, attributes and grants.
-- Parts 5–6 (step B5; D-56 amended): staff_queue / staff_unserved_visits (05 text, 20261211000001) gain visit_kind as
-- the 24th column and a coalesced is_own (staff_unserved_visits lists member visits only); console_audit_events (07-A
-- text, 20261212000003) gains visit_kind as its last column. Columns are appended only (create or replace); no
-- definer view, no new helper, queue_visit_extras unchanged; security_invoker and grants restated.

-- Part 1 --------------------------------------------------------------------------------------------------------------
create function public.queue_create_guest_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                                p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid,
                                                p_shake_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_center public.centers%rowtype;
  v_visit uuid;
  v_token integer;
  v_tea_id uuid;
  v_tea_code text;
  v_tea_label text;
  v_temp_code text;
  v_temp_label text;
  v_shake_code text;
  v_shake_label text;
  v_day date;
  v_now timestamptz := pg_catalog.now();
  v_tea_order uuid;
  v_shake_order uuid;
  v_role text;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null then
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

  -- (3) authZ (centerId is input, never authZ: A-6), order shape (not stored)
  if not (p_center_id = any (array(select private.user_center_ids(p_actor, '{staff,center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_shake_id is null then
    return jsonb_build_object('ok', false, 'code', 'shake_required');
  end if;
  if p_surprise is null or p_temperature_id is null or p_surprise = (p_tea_flavor_id is not null) then
    return jsonb_build_object('ok', false, 'code', 'invalid_order');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'visit.guest', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) center lock, state-dependent codes (stored), mutation
  select * into v_center from public.centers c where c.id = p_center_id for share;
  if not coalesce(v_center.is_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- menu: each item active, of the right kind, at this center (Surprise me: one active flavor chosen here)
  if p_surprise then
    select i.id, i.code, i.label into v_tea_id, v_tea_code, v_tea_label from public.menu_items i
     where i.center_id = v_center.id and i.kind = 'tea_flavor' and i.is_active
     order by pg_catalog.random() limit 1;
  else
    select i.id, i.code, i.label into v_tea_id, v_tea_code, v_tea_label from public.menu_items i
     where i.id = p_tea_flavor_id and i.center_id = v_center.id and i.kind = 'tea_flavor' and i.is_active;
  end if;
  select i.code, i.label into v_temp_code, v_temp_label from public.menu_items i
   where i.id = p_temperature_id and i.center_id = v_center.id and i.kind = 'tea_temperature' and i.is_active;
  select i.code, i.label into v_shake_code, v_shake_label from public.menu_items i
   where i.id = p_shake_id and i.center_id = v_center.id and i.kind = 'shake' and i.is_active;
  if v_tea_id is null or v_temp_code is null or v_shake_code is null then
    v_resp := jsonb_build_object('ok', false, 'code', 'menu_item_unavailable');
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- token: per center per center-local service day, gapless on success (the advisory lock serialises the count)
  v_day := private.service_day(v_center.timezone, v_now);
  perform pg_catalog.pg_advisory_xact_lock(4, pg_catalog.hashtext(v_center.id::text || v_day::text));
  select coalesce(max(v.token_no), 0) + 1 into v_token from public.visits v
   where v.center_id = v_center.id and v.service_day = v_day;

  insert into public.visits (kind, membership_id, user_id, center_id, service_day, token_no, status, accepted_at,
                             scan_to_submit_ms, request_id)
  values ('guest', null, null, v_center.id, v_day, v_token, 'active', v_now, null, p_request_id)
  returning id into v_visit;

  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label, surprise)
  values (v_visit, null, v_center.id, 'tea', 'queued', v_tea_id, v_tea_code, v_tea_label,
          p_temperature_id, v_temp_code, v_temp_label, p_surprise)
  returning id into v_tea_order;
  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise)
  values (v_visit, null, v_center.id, 'shake', 'locked', p_shake_id, v_shake_code, v_shake_label, false)
  returning id into v_shake_order;

  -- (6) audit: the actor's role at the center; codes and the token only (no person, D-23)
  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_center.id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'visit.guest_created', 'visit', v_visit, v_center.id, null, null,
          jsonb_build_object('kind', 'guest', 'token_no', v_token, 'service_day', v_day, 'tea_code', v_tea_code,
                             'temperature_code', v_temp_code, 'shake_code', v_shake_code, 'surprise', p_surprise),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object(
    'ok', true, 'visitId', v_visit, 'centerId', v_center.id, 'tokenNo', v_token,
    'serviceDay', v_day, 'acceptedAt', v_now,
    'tea', jsonb_build_object('orderId', v_tea_order, 'state', 'queued', 'flavorId', v_tea_id, 'label', v_tea_label,
                              'temperatureLabel', v_temp_label, 'surprise', p_surprise),
    'shake', jsonb_build_object('orderId', v_shake_order, 'state', 'locked', 'shakeId', p_shake_id,
                                'label', v_shake_label));
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

revoke execute on function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid)
  to service_role;

-- Part 2 --------------------------------------------------------------------------------------------------------------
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
  if p_refund and v_visit.kind = 'guest' then
    return jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitKind', 'guest');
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

-- Part 3 --------------------------------------------------------------------------------------------------------------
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
  if v_visit.kind = 'guest' then
    return jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitKind', 'guest');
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

-- Part 4 --------------------------------------------------------------------------------------------------------------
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
    if r.membership_id is null then
      perform 1 from public.visits v where v.id = r.id for update skip locked;          -- guest visit (07-B)
    else
      perform 1 from public.center_memberships m where m.id = r.membership_id for update skip locked;
    end if;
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

-- Part 5 --------------------------------------------------------------------------------------------------------------
-- staff_queue / staff_unserved_visits (05-M4 text, 20261211000001, D-56 amended): two edits in both, is_own coalesced
-- to false (a guest visit has no user) and visit_kind appended as the 24th column; staff_unserved_visits also lists
-- member visits only. queue_visit_extras is unchanged (it inner-joins center_memberships, so a guest row gets
-- member_name null and refunded false through the left join). security_invoker and grants restated.
create or replace view public.staff_queue with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       x.member_name as member_name,
       coalesce(v.user_id = (select auth.uid()), false) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded,
       v.kind as visit_kind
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
       coalesce(v.user_id = (select auth.uid()), false) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded,
       v.kind as visit_kind
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(true) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.status = 'cancelled'
   and v.kind = 'member'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;

-- Part 6 --------------------------------------------------------------------------------------------------------------
-- console_audit_events (07-A text, 20261212000003, D-64; D-56 amended): visit_kind appended as the last column.
create or replace view public.console_audit_events with (security_invoker = true) as
select a.id, a.occurred_at, a.center_id,
       (case split_part(a.action, '.', 1) when 'account' then 'role' when 'order' then 'visit'
             when 'platform' then 'center' else split_part(a.action, '.', 1) end) as category,
       a.action, a.actor_id, a.actor_role, pa.display_name as actor_name,
       a.object_type, a.object_id, a.reason, a.before, a.after,
       coalesce(ms.id, ma.id) as subject_membership_id,
       coalesce(ms.display_name, ma.display_name, pr.display_name) as subject_name,
       vi.token_no,
       ce.name as center_name, ce.timezone as center_timezone, vi.kind as visit_kind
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
