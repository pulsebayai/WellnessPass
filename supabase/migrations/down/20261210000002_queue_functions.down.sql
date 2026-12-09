-- Rollback for M2 20261210000002_queue_functions (dev/staging only; never prod: not promoted). Run after
-- 20261210000003.down and before 20261210000001.down. Spec: Data model → Down scripts.
-- Grown per step (architect I-4): after each step this file equals the spec "Down scripts" text with the statements
-- for objects that do not exist yet removed.
-- A7 part: admin_set_platform_settings dropped. platform.settings_changed audit rows stay (append-only).
drop function public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer);
-- A11 part: tv_board dropped (read only; no data).
drop function public.tv_board(text);
-- A8 part: the two order actions dropped. order.advanced audit rows and moved order/visit states stay (append-only).
drop function public.member_complete_tea(uuid, uuid, text, uuid);
drop function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state);
-- A9 part: the A5 body of credit_ledger_refund_complete restored verbatim (D-11; same grants, the trigger is kept);
-- the two refund writers and close_visit dropped. Refund rows, their notes, visit.cancelled / credit.refunded audit
-- rows and cancelled visits stay (append-only).
create or replace function private.credit_ledger_refund_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not (exists (select 1 from public.credit_ledger_notes n
                   where n.entry_id = new.id
                     and n.reason is not null
                     and n.actor_role in ('staff', 'center_admin'))
          and exists (select 1 from public.audit_events a
                       where (a.action = 'credit.refunded' and a.object_id = new.id)
                          or (a.action = 'visit.cancelled' and a.after->>'refund_entry_id' = new.id::text))) then
    raise exception 'credit_ledger: refund needs a reason, an actor and an audit row' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.credit_ledger_refund_complete() from public, anon, authenticated, service_role;
drop function public.queue_refund_visit(uuid, uuid, text, uuid, text);
drop function public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean);
drop function private.close_visit(uuid, public.visit_end_reason);
-- A10 part: public.member_check_in restored verbatim from 20261206000002 (04 body, attributes and grants; the lazy
-- close removed) and private.day_close_visit dropped. Visits closed as day_closed and their visit.day_closed audit
-- rows stay (append-only).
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
    select v.id, v.token_no into v_visit, v_token from public.visits v
     where v.membership_id = v_membership and v.status = 'active';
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
drop function private.day_close_visit(uuid, text);
