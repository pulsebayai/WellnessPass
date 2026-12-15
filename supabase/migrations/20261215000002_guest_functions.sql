-- 07-M5 guest functions (feature 07-admin-override-guest, schema lock held by 07). Spec 07-B: Data model → M5; D-65.
-- Grown in place across B3–B5 (plan P-B1: never `db push`ed to a persistent DB before merge; the parts present
-- always follow the spec part order 1–6).
-- Part 1 (step B3): public.queue_create_guest_visit (definer, service_role only) behind queue-action action `guest`
-- (D-22: authZ, mutation, exactly one audit row, idempotency, one transaction). The menu resolution, token and order
-- blocks are copied from member_check_in (20261210000002) with user_id null and no ledger insert.
-- Lock order: idempotency key → center (share) → pg_advisory_xact_lock(4, hashtext(center || day)) → inserts.
-- No sequence (A-37), no new advisory-lock class, no new private helper, no new trigger function.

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
