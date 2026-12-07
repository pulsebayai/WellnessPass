-- M2 check-in functions (feature 04-checkin-order, schema lock held by 04). Spec: Data model → M2 functions.
-- Part 1 (step A6): private.service_day, public.ops_upsert_menu_item. Part 2 (step A7, appended below):
-- public.member_check_in.
-- Every function: SECURITY DEFINER (owner postgres), search_path '', qualified names; EXECUTE revoked from
-- public, anon, authenticated and granted to service_role only (AC-14). No sequences (A-37: nothing to revoke).

-- private.service_day: center-local date of an instant (N-1: language sql, stable). Used by member_check_in for
-- the token day; service_role only, so the private authenticated EXECUTE set (D-24) is unchanged.
create function private.service_day(p_timezone text, p_at timestamptz)
returns date
language sql stable security definer set search_path = '' as $$
  select (p_at at time zone p_timezone)::date
$$;

revoke execute on function private.service_day(text, timestamptz) from public, anon, authenticated;
grant execute on function private.service_day(text, timestamptz) to service_role;

-- public.ops_upsert_menu_item: tooling only (fixture/volume seeds, scripts/seed-center-menu.ts; 08 adds audited
-- admin functions). Upsert on (center_id, kind, code); label/code/sort_order checks are the menu_items
-- constraints (violations raise 23514). No audit, ledger, visit or order row (menu config).
create function public.ops_upsert_menu_item(p_center_id uuid, p_kind public.menu_item_kind, p_code text,
                                            p_label text, p_sort_order integer, p_is_active boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
  values (p_center_id, p_kind, p_code, p_label, p_sort_order, p_is_active)
  on conflict (center_id, kind, code) do update
    set label = excluded.label, sort_order = excluded.sort_order, is_active = excluded.is_active
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)
  to service_role;

-- public.member_check_in (part 2, step A7): the member's combined tea + shake check-in (spec M2 steps 0–7; D-22:
-- authZ, mutation, exactly one audit row and idempotency in one transaction; D-03: exactly one −1 debit).
-- Called by the member-checkin Edge Function as service_role; the actor is always p_actor (the verified JWT user),
-- never auth.uid(). Business refusals RETURN {"ok":false,"code":…[, centerName, balance, visitId, tokenNo]};
-- unexpected errors raise (rollback, Edge Function 500), incl. the 9999 token cap (visits token_no check, 23514).
-- Order (architect A7 ruling): (0) invalid_request → (1) replay → (2) pin_change_required → (3) center_not_found,
-- center_inactive, not_member, shake_required, invalid_order (none stored) → (4) idem_claim 'visit.check_in' →
-- (5) under the membership lock (stored): center_inactive, membership_paused, active_visit_exists, no_credits,
-- menu_item_unavailable; then the token (advisory lock per center + service day), visit, tea order (queued),
-- shake order (locked), debit −1 → (6) one visit.checked_in audit row (actor_role self, O-9) → (7) idem_complete.
-- Lock order: idempotency key → membership FOR UPDATE → center FOR SHARE → pg_advisory_xact_lock(4, hashtext(center || day)).
-- No credit_ledger_notes row for the debit (member-initiated; notes are admin context, D-36).
create function public.member_check_in(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_slug text,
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
