-- M2 queue functions (feature 05-staff-queue, schema lock held by 05). Spec: Data model → M2 functions; API.
-- Grown in place across A7–A11 (plan Migrations table; architect N-6: never `db push`ed to a persistent DB before A21).
-- Part 1 (step A7): public.admin_set_platform_settings (AC-19b, AC-21; D-59), called by console-admin action
-- `platform.settings`.
-- Part 2 (step A8): queue_advance_order, member_complete_tea (below).
-- Part 3 (step A9): close_visit, queue_cancel_visit, queue_refund_visit; credit_ledger_refund_complete replaced
-- (plan Deviation D-11).
-- Part 4 (step A10): day_close_visit, member_check_in lazy close. Part 5 (step A11): tv_board (spec order: after
-- queue_refund_visit, before member_check_in).
-- Every function: plpgsql (tv_board: sql), SECURITY DEFINER (owner postgres), search_path '', qualified names.
-- Public: EXECUTE revoked from public, anon, authenticated and granted to service_role only; private: no grant.
-- The actor is always p_actor, never auth.uid(). Business errors RETURN {"ok":false,"code":…}; unexpected errors
-- raise (rollback, Edge Function 500). Step order (A-11, 02 pattern): (0) invalid_request (not stored) → (1) replay →
-- (2) actor_gate → (3) authZ + input validation (not stored) → (4) idem_claim → (5) lock, state-dependent codes
-- (stored), mutation → (6) one audit row → (7) idem_complete.
-- No sequences (A-37: nothing to revoke).

-- platform.settings (platform admin; spec API → Platform settings write). invalid_value (any null or out-of-bounds
-- value; bounds = the table CHECKs) before the claim, not stored. Identical values → ok noop:true, stored, no audit
-- row, row untouched. Otherwise the row is updated under its lock with updated_by = p_actor and one
-- platform.settings_changed audit row records before/after keyed by the three column names (request_id = the key).
create function public.admin_set_platform_settings(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                   p_staff_poll_interval_ms integer, p_tv_poll_interval_ms integer,
                                                   p_tv_served_linger_s integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.platform_settings%rowtype;
  v_noop boolean;
begin
  -- (0)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  -- (3) validation (bounds = the table CHECKs)
  if p_staff_poll_interval_ms is null or p_staff_poll_interval_ms not between 1000 and 30000
     or p_tv_poll_interval_ms is null or p_tv_poll_interval_ms not between 1000 and 30000
     or p_tv_served_linger_s is null or p_tv_served_linger_s not between 0 and 600 then
    return jsonb_build_object('ok', false, 'code', 'invalid_value');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform.settings', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) lock the row; noop or update
  select * into strict v_row from public.platform_settings
   where id = '00000000-0000-4000-8000-000000000001' for update;
  v_noop := v_row.staff_poll_interval_ms = p_staff_poll_interval_ms
        and v_row.tv_poll_interval_ms = p_tv_poll_interval_ms
        and v_row.tv_served_linger_s = p_tv_served_linger_s;

  if not v_noop then
    update public.platform_settings
       set staff_poll_interval_ms = p_staff_poll_interval_ms,
           tv_poll_interval_ms = p_tv_poll_interval_ms,
           tv_served_linger_s = p_tv_served_linger_s,
           updated_by = p_actor
     where id = v_row.id;

    -- (6) audit
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, 'platform_admin', 'platform.settings_changed', 'platform_settings', v_row.id, null, null,
            jsonb_build_object('staff_poll_interval_ms', v_row.staff_poll_interval_ms,
                               'tv_poll_interval_ms', v_row.tv_poll_interval_ms,
                               'tv_served_linger_s', v_row.tv_served_linger_s),
            jsonb_build_object('staff_poll_interval_ms', p_staff_poll_interval_ms,
                               'tv_poll_interval_ms', p_tv_poll_interval_ms,
                               'tv_served_linger_s', p_tv_served_linger_s),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'noop', v_noop, 'staffPollIntervalMs', p_staff_poll_interval_ms,
                               'tvPollIntervalMs', p_tv_poll_interval_ms, 'tvServedLingerS', p_tv_served_linger_s);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)
  to service_role;

-- Part 2 (step A8): public.queue_advance_order (staff edge) and public.member_complete_tea (member "Done with tea").
-- Spec: M2 functions; AC-1–AC-4, AC-6–AC-8, AC-21. Lock order (NFR, architecture.md 05): idempotency key →
-- membership FOR UPDATE → center FOR SHARE → visit FOR UPDATE → orders FOR UPDATE (tea, then shake). Timestamps
-- (preparing_at, served_at, completed_at, shake queued_at, state_changed_at, visit ended_at) are set by the M1
-- triggers only (D-58). Responses: ok / noop {ok, noop, orderId, kind, state, visitId, visitStatus, tokenNo, teaState,
-- shakeState} (a noop carries the current values); state_changed {currentState, tokenNo, visitStatus};
-- visit_not_active {visitStatus, endReason}. Not stored: invalid_request, pin_change_required, not_found, forbidden,
-- invalid_transition. Stored after the claim: noop, state_changed, visit_not_active, center_inactive, ok.
-- One order.advanced audit row per transition (none for noops and refusals); after carries ids, kind and the token
-- only (no label, name or phone; D-23).

-- order.advance (staff / center_admin of the order's center; STAFF_NEXT_STATE edges only).
create function public.queue_advance_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid,
                                           p_expected_state public.order_state)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_order public.orders%rowtype;
  v_membership uuid;
  v_to public.order_state;
  v_active boolean;
  v_visit public.visits%rowtype;
  v_state public.order_state;
  v_tea public.order_state;
  v_shake public.order_state;
  v_unlocked boolean := false;
  v_completed boolean := false;
  v_role text;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_order_id is null or p_expected_state is null then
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

  -- (3) order (no lock), authZ, edge (not stored)
  select * into v_order from public.orders o where o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_order.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  v_to := case
            when v_order.kind = 'tea' and p_expected_state = 'queued' then 'preparing'
            when v_order.kind = 'tea' and p_expected_state = 'preparing' then 'served'
            when v_order.kind = 'tea' and p_expected_state = 'served' then 'completed'
            when v_order.kind = 'shake' and p_expected_state = 'queued' then 'preparing'
            when v_order.kind = 'shake' and p_expected_state = 'preparing' then 'served'
          end::public.order_state;
  if v_to is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_transition');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'order.advance', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit → orders), state-dependent codes (stored), mutation
  select v.membership_id into v_membership from public.visits v where v.id = v_order.visit_id;  -- immutable
  perform 1 from public.center_memberships m where m.id = v_membership for update;
  select c.is_active into v_active from public.centers c where c.id = v_order.center_id for share;
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;
  perform 1 from public.orders o where o.visit_id = v_order.visit_id order by o.kind for update;
  select o.state into v_state from public.orders o where o.id = p_order_id;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  elsif v_state <> v_to and v_state <> p_expected_state then
    v_resp := jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', v_state,
                                 'tokenNo', v_visit.token_no, 'visitStatus', v_visit.status);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  if v_state <> v_to then
    update public.orders set state = v_to where id = p_order_id;
    if v_order.kind = 'tea' and v_to = 'completed' then
      update public.orders set state = 'queued' where visit_id = v_order.visit_id and kind = 'shake' and state = 'locked';
      v_unlocked := found;
    elsif v_order.kind = 'shake' and v_to = 'served' then
      update public.visits set status = 'completed', end_reason = 'served' where id = v_order.visit_id;
      v_completed := true;
    end if;

    -- (6) audit: the actor's one active role at this center
    select ra.role::text into v_role from public.role_assignments ra
     where ra.user_id = p_actor and ra.center_id = v_order.center_id and ra.revoked_at is null
       and ra.role in ('staff', 'center_admin');
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_role, 'order.advanced', 'order', p_order_id, v_order.center_id, null,
            jsonb_build_object('state', v_state),
            jsonb_build_object('state', v_to, 'kind', v_order.kind, 'visit_id', v_order.visit_id,
                               'token_no', v_visit.token_no, 'shake_unlocked', v_unlocked,
                               'visit_completed', v_completed),
            p_request_id);
  end if;

  -- (7) complete (current values after the write; a noop reports them unchanged)
  select o.state into v_tea from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'tea';
  select o.state into v_shake from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'shake';
  select v.status into v_visit.status from public.visits v where v.id = v_order.visit_id;
  v_resp := jsonb_build_object('ok', true, 'noop', v_state = v_to, 'orderId', p_order_id, 'kind', v_order.kind,
                               'state', v_to, 'visitId', v_order.visit_id, 'visitStatus', v_visit.status,
                               'tokenNo', v_visit.token_no, 'teaState', v_tea, 'shakeState', v_shake);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)
  from public, anon, authenticated;
grant execute on function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)
  to service_role;

-- order.tea_done (the visit's own member; tea served → completed, shake unlocked; audit actor_role self).
-- A paused membership is allowed (AC-8). Step (5) order as the spec text: visit_not_active, center_inactive, noop,
-- state_changed.
create function public.member_complete_tea(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_visit public.visits%rowtype;
  v_active boolean;
  v_tea_id uuid;
  v_state public.order_state;
  v_shake public.order_state;
  v_unlocked boolean := false;
  v_noop boolean;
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

  -- (3) own visit (no lock; not stored)
  select * into v_visit from public.visits v where v.id = p_visit_id and v.user_id = p_actor;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'order.tea_done', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit → orders), state-dependent codes (stored), mutation
  perform 1 from public.center_memberships m where m.id = v_visit.membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_visit.center_id for share;
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  perform 1 from public.orders o where o.visit_id = p_visit_id order by o.kind for update;
  select o.id, o.state into v_tea_id, v_state from public.orders o where o.visit_id = p_visit_id and o.kind = 'tea';

  if v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  elsif not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_state not in ('completed', 'served') then
    v_resp := jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', v_state,
                                 'tokenNo', v_visit.token_no, 'visitStatus', v_visit.status);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  v_noop := v_state = 'completed';
  if not v_noop then
    update public.orders set state = 'completed' where id = v_tea_id;
    update public.orders set state = 'queued' where visit_id = p_visit_id and kind = 'shake' and state = 'locked';
    v_unlocked := found;

    -- (6) audit
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, 'self', 'order.advanced', 'order', v_tea_id, v_visit.center_id, null,
            jsonb_build_object('state', v_state),
            jsonb_build_object('state', 'completed', 'kind', 'tea', 'visit_id', p_visit_id,
                               'token_no', v_visit.token_no, 'shake_unlocked', v_unlocked,
                               'visit_completed', false),
            p_request_id);
  end if;

  -- (7) complete (the advance shape, for the tea order)
  select o.state into v_shake from public.orders o where o.visit_id = p_visit_id and o.kind = 'shake';
  v_resp := jsonb_build_object('ok', true, 'noop', v_noop, 'orderId', v_tea_id, 'kind', 'tea',
                               'state', 'completed', 'visitId', p_visit_id, 'visitStatus', v_visit.status,
                               'tokenNo', v_visit.token_no, 'teaState', 'completed', 'shakeState', v_shake);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.member_complete_tea(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.member_complete_tea(uuid, uuid, text, uuid) to service_role;

-- Part 3 (step A9): private.close_visit, public.queue_cancel_visit (with optional refund), public.queue_refund_visit
-- (the first refund writers; D-55, R-6 one call, R-7 served tea kept, D-41), and the D-11 replacement of
-- private.credit_ledger_refund_complete (index-keyed audit lookup; architect 8769cb2). Spec: M2 functions; AC-9–AC-11,
-- AC-21. Lock order (architecture.md, 05 queue actions): idempotency key → membership FOR UPDATE → center FOR SHARE →
-- visit FOR UPDATE → orders FOR UPDATE (tea, then shake). Not stored: invalid_request, pin_change_required, not_found,
-- forbidden, reason_required. Stored after the claim ('visit.cancel' / 'ledger.refund'): ok, center_inactive,
-- visit_not_active {visitStatus, endReason}, not_refundable {visitStatus}, already_refunded {entryId}. Responses carry
-- no balance (O-5). Cancel + refund writes exactly one audit row (visit.cancelled with after.refund_entry_id and
-- balance_after); a refund of an ended visit writes one credit.refunded row (object_type ledger_entry).

-- Ends an active visit (staff_cancelled | day_closed): open orders (locked/queued/preparing) → cancelled, a served or
-- completed tea is kept; visit → cancelled with p_reason. Timestamps come from the M1 triggers (D-58). The caller
-- already holds the membership lock. Anything unexpected is a bug: P0001.
create function private.close_visit(p_visit_id uuid, p_reason public.visit_end_reason) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits%rowtype;
  v_tea_before public.order_state;
  v_shake_before public.order_state;
  v_tea_after public.order_state;
  v_shake_after public.order_state;
begin
  if p_reason is null or p_reason not in ('staff_cancelled', 'day_closed') then
    raise exception 'close_visit: invalid reason';
  end if;
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  if not found or v_visit.status <> 'active' then
    raise exception 'close_visit: visit not active';
  end if;
  perform 1 from public.orders o where o.visit_id = p_visit_id order by o.kind for update;
  select o.state into v_tea_before from public.orders o where o.visit_id = p_visit_id and o.kind = 'tea';
  select o.state into v_shake_before from public.orders o where o.visit_id = p_visit_id and o.kind = 'shake';

  update public.orders set state = 'cancelled'
   where visit_id = p_visit_id and state in ('locked', 'queued', 'preparing');
  update public.visits set status = 'cancelled', end_reason = p_reason where id = p_visit_id;

  select o.state into v_tea_after from public.orders o where o.visit_id = p_visit_id and o.kind = 'tea';
  select o.state into v_shake_after from public.orders o where o.visit_id = p_visit_id and o.kind = 'shake';
  return jsonb_build_object('tea_before', v_tea_before, 'shake_before', v_shake_before,
                            'tea_after', v_tea_after, 'shake_after', v_shake_after,
                            'token_no', v_visit.token_no, 'service_day', v_visit.service_day,
                            'center_id', v_visit.center_id);
end;
$$;
revoke execute on function private.close_visit(uuid, public.visit_end_reason)
  from public, anon, authenticated, service_role;

-- visit.cancel (staff / center_admin of the visit's center; optional refund in the same call, R-6).
create function public.queue_cancel_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid,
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

-- ledger.refund (staff / center_admin of the visit's center; a cancelled visit with a cancelled shake and its debit:
-- staff_cancelled or day_closed; no SQL time limit; one per visit; never one's own membership, D-41).
create function public.queue_refund_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid,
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
  select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'refund';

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
    select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'refund';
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

-- D-11 (architect 8769cb2, A5 follow-up): the refund audit lookup keyed on audit_events_object (object_type,
-- object_id), an index probe instead of a scan per refund at commit. Same name, signature, trigger, error text and
-- grants as the A5 body (M1); …02.down restores the A5 body. new.visit_id is NOT NULL for every refund (CHECK).
create or replace function private.credit_ledger_refund_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not (exists (select 1 from public.credit_ledger_notes n
                   where n.entry_id = new.id
                     and n.reason is not null
                     and n.actor_role in ('staff', 'center_admin'))
          and exists (select 1 from public.audit_events a
                       where (a.object_type = 'ledger_entry' and a.object_id = new.id
                              and a.action = 'credit.refunded')
                          or (a.object_type = 'visit' and a.object_id = new.visit_id
                              and a.action = 'visit.cancelled'
                              and a.after->>'refund_entry_id' = new.id::text))) then
    raise exception 'credit_ledger: refund needs a reason, an actor and an audit row' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.credit_ledger_refund_complete() from public, anon, authenticated, service_role;

-- ===== A11 part: public.tv_board, the TV-safe read and 06's poll source (spec AC-19, AC-19a; D-57). Orders of the
-- current center-local service day on visits that are not cancelled, at an active center: open orders (queued/
-- preparing) plus orders served within platform_settings.tv_served_linger_s (strict served_at > now() - linger, so
-- linger 0 gives no served row; A21a). Open rows sort first, so the cap only ever drops served rows. Token, counter
-- (order kind), state and times only: no id, label, name, phone or balance. An unknown, malformed or inactive slug
-- gives 0 rows (slug equality, no oracle). At most 200 rows. EXECUTE service_role only in 05; 06 picks its access
-- path.
create function public.tv_board(p_center_slug text)
returns table (token_no integer, kind public.order_kind, state public.order_state, queued_at timestamptz,
               state_changed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select v.token_no, o.kind, o.state, o.queued_at, o.state_changed_at
    from public.centers c
    join public.visits v on v.center_id = c.id
    join public.orders o on o.visit_id = v.id
   where c.slug = p_center_slug
     and c.is_active
     and v.service_day = private.service_day(c.timezone, pg_catalog.now())
     and v.status <> 'cancelled'
     and (o.state in ('queued', 'preparing')
          or (o.state = 'served'
              and o.served_at > pg_catalog.now() - pg_catalog.make_interval(secs => coalesce(
                    (select s.tv_served_linger_s from public.platform_settings s), 60)::double precision)))
   order by (o.state = 'served'), o.kind, o.queued_at, v.token_no
   limit 200
$$;
revoke execute on function public.tv_board(text) from public, anon, authenticated;
grant execute on function public.tv_board(text) to service_role;

-- ===== A10 part: private.day_close_visit + the lazy close in public.member_check_in (spec AC-14, AC-16, AC-21;
-- D-54, O-1 (c), R-8; I-6). member_check_in is the only debit writer (D-45): its body below is the 04 body
-- (20261206000002) verbatim except `v_visit_day date` and the lazy-close block in step (5); the debit insert, the
-- audit row, the codes and their order are untouched. A check-in refused after the close keeps the close (R-8).

-- Ends an active visit from an earlier service day as cancelled / day_closed (open orders cancelled, debit kept, no
-- refund) and writes one visit.day_closed system audit row (actor_id null, request_id null). Callers: the lazy close
-- in member_check_in (p_source 'check_in') and the scheduled close (A13, 'schedule'); both hold the membership lock.
-- Never inserts visits (AC-16 catalog). Anything unexpected is a bug: P0001.
create function private.day_close_visit(p_visit_id uuid, p_source text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_close jsonb;
begin
  if p_source is null or p_source not in ('check_in', 'schedule') then
    raise exception 'day_close_visit: invalid source';
  end if;
  v_close := private.close_visit(p_visit_id, 'day_closed');
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (null, 'system', 'visit.day_closed', 'visit', p_visit_id, (v_close->>'center_id')::uuid, null,
          jsonb_build_object('status', 'active', 'tea_state', v_close->'tea_before',
                             'shake_state', v_close->'shake_before'),
          jsonb_build_object('status', 'cancelled', 'end_reason', 'day_closed',
                             'tea_state', v_close->'tea_after', 'shake_state', v_close->'shake_after',
                             'token_no', v_close->'token_no', 'service_day', v_close->'service_day',
                             'source', p_source),
          null);
end;
$$;
revoke execute on function private.day_close_visit(uuid, text) from public, anon, authenticated, service_role;

-- public.member_check_in (05 A10: create or replace, same signature, attributes and grants as 04). The 04 header
-- applies unchanged (steps (0)–(7), codes, stored/not stored), plus: in step (5), after the membership FOR UPDATE and
-- the center FOR SHARE and only when neither center_inactive nor membership_paused applies, an active visit from an
-- earlier service day (center-local) is closed by private.day_close_visit(…, 'check_in') before the active-visit,
-- balance and menu checks; a same-day active visit still gives active_visit_exists. The visits_one_active handler is
-- unchanged and still unreachable (05 writers only move visits out of active).
-- Lock order: idempotency key → membership FOR UPDATE → center FOR SHARE → (stale visit) visit FOR UPDATE → orders
-- FOR UPDATE → pg_advisory_xact_lock(4, hashtext(center || day)).
-- No credit_ledger_notes row for the debit (member-initiated; notes are admin context, D-36).
create or replace function public.member_check_in(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_slug text,
                                       p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid,
                                       p_shake_id uuid, p_scan_to_submit_ms integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_center public.centers%rowtype;
  v_membership uuid;
  v_m public.center_memberships%rowtype;
  v_active boolean;
  v_visit uuid;
  v_token integer;
  v_balance integer;
  v_constraint text;
  v_tea_id uuid;
  v_tea_code text;
  v_tea_label text;
  v_temp_code text;
  v_temp_label text;
  v_shake_code text;
  v_shake_label text;
  v_day date;
  v_visit_day date;
  v_now timestamptz := pg_catalog.now();
  v_ms integer;
  v_tea_order uuid;
  v_shake_order uuid;
  v_entry uuid;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay (before every state check: a stored key replays even while a PIN change is pending)
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) center, membership, order shape (not stored)
  if p_center_slug is null or char_length(p_center_slug) not between 3 and 40
     or p_center_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    return jsonb_build_object('ok', false, 'code', 'center_not_found');
  end if;
  select * into v_center from public.centers c where c.slug = p_center_slug;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'center_not_found');
  end if;
  if not v_center.is_active then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  select m.id into v_membership from public.center_memberships m
   where m.user_id = p_actor and m.center_id = v_center.id;
  if v_membership is null then
    return jsonb_build_object('ok', false, 'code', 'not_member', 'centerName', v_center.name);
  end if;
  if p_shake_id is null then
    return jsonb_build_object('ok', false, 'code', 'shake_required');
  end if;
  if p_surprise is null or p_temperature_id is null or p_surprise = (p_tea_flavor_id is not null) then
    return jsonb_build_object('ok', false, 'code', 'invalid_order');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'visit.check_in', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) membership lock, state-dependent codes (stored), mutation
  select * into v_m from public.center_memberships m where m.id = v_membership for update;
  select c.is_active into v_active from public.centers c where c.id = v_center.id for share;
  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_m.status = 'paused' then
    v_resp := jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', v_center.name);
  else
    select v.id, v.token_no, v.service_day into v_visit, v_token, v_visit_day from public.visits v
     where v.membership_id = v_membership and v.status = 'active';
    if v_visit is not null and v_visit_day < private.service_day(v_center.timezone, v_now) then
      perform private.day_close_visit(v_visit, 'check_in');   -- O-1 (c): lazy end, debit kept, no refund
      v_visit := null;
      v_token := null;
    end if;
    if v_visit is not null then
      v_resp := jsonb_build_object('ok', false, 'code', 'active_visit_exists', 'visitId', v_visit,
                                   'tokenNo', v_token, 'centerName', v_center.name);
    else
      select coalesce(sum(e.quantity), 0)::integer into v_balance
        from public.credit_ledger e where e.membership_id = v_membership;
      if v_balance < 1 then
        v_resp := jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', v_center.name,
                                     'balance', v_balance);
      end if;
    end if;
  end if;
  if v_resp is not null then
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
  v_ms := case when p_scan_to_submit_ms between 0 and 3600000 then p_scan_to_submit_ms end;

  begin
    insert into public.visits (membership_id, user_id, center_id, service_day, token_no, status, accepted_at,
                               scan_to_submit_ms, request_id)
    values (v_membership, p_actor, v_center.id, v_day, v_token, 'active', v_now, v_ms, p_request_id)
    returning id into v_visit;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'visits_one_active' then
      raise;
    end if;
    select v.id, v.token_no into v_visit, v_token from public.visits v
     where v.membership_id = v_membership and v.status = 'active';
    v_resp := jsonb_build_object('ok', false, 'code', 'active_visit_exists', 'visitId', v_visit,
                                 'tokenNo', v_token, 'centerName', v_center.name);
  end;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label, surprise)
  values (v_visit, p_actor, v_center.id, 'tea', 'queued', v_tea_id, v_tea_code, v_tea_label,
          p_temperature_id, v_temp_code, v_temp_label, p_surprise)
  returning id into v_tea_order;
  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise)
  values (v_visit, p_actor, v_center.id, 'shake', 'locked', p_shake_id, v_shake_code, v_shake_label, false)
  returning id into v_shake_order;
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
  values (v_membership, p_actor, v_center.id, 'debit', -1, v_visit)
  returning id into v_entry;
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = v_membership;

  -- (6) audit: menu codes and ids only (no name, phone, label or PIN; D-23)
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, 'self', 'visit.checked_in', 'visit', v_visit, v_center.id, null, null,
          jsonb_build_object('membership_id', v_membership, 'entry_id', v_entry, 'token_no', v_token,
                             'service_day', v_day, 'tea_code', v_tea_code, 'temperature_code', v_temp_code,
                             'shake_code', v_shake_code, 'surprise', p_surprise, 'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object(
    'ok', true, 'visitId', v_visit, 'centerId', v_center.id, 'centerName', v_center.name, 'tokenNo', v_token,
    'serviceDay', v_day, 'acceptedAt', v_now, 'balance', v_balance,
    'tea', jsonb_build_object('orderId', v_tea_order, 'state', 'queued', 'flavorId', v_tea_id, 'label', v_tea_label,
                              'temperatureLabel', v_temp_label, 'surprise', p_surprise),
    'shake', jsonb_build_object('orderId', v_shake_order, 'state', 'locked', 'shakeId', p_shake_id,
                                'label', v_shake_label));
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

revoke execute on function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer)
  to service_role;
