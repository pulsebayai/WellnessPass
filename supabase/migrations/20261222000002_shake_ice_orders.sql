-- 10-M2 shake ice: orders ice columns, shape, triggers, functions, views (feature 10-shake-ice, schema lock held by 10).
-- Spec 10 "Data model changes" M2 Parts 1–7; D-68 (D-46, D-56, D-66 amended). A center offers ice while it has at least
-- one active shake_ice menu item; then every new shake order (member check-in or guest) must carry one active ice item
-- of that center, otherwise ice must be absent; a violation is the stored code menu_item_unavailable. Checked in the two
-- definer writers under the center FOR SHARE lock (not a constraint: the offer changes over time; spec R-2, O-5 (a)).
-- Lock order unchanged (check-in: key → membership → center FOR SHARE → (stale close) → token class 4; guest: key →
-- center FOR SHARE → class 4; admin menu: key → center FOR SHARE → class 8 → row FOR NO KEY UPDATE).
-- No sequence (A-37: nothing to revoke), no new advisory class, no new helper, no RLS policy or grant change on orders.
-- Every function and view body below is the named source text verbatim plus only the edits the spec lists.

-- Part 1 --------------------------------------------------------------------------------------------------------------
-- Columns, FK, shape. No index on orders.ice_id (as temperature_id: menu rows are never deleted and their keys are
-- immutable, so the FK's reverse check never runs). The re-added CHECK validates existing rows (all ice null → pass).
alter table public.orders
  add column ice_id uuid,
  add column ice_code text,
  add column ice_label text,
  add constraint orders_ice_fk foreign key (ice_id, center_id)
    references public.menu_items (id, center_id) on delete restrict;
alter table public.orders drop constraint orders_shape;
alter table public.orders add constraint orders_shape check (case kind
    when 'tea' then temperature_id is not null and temperature_code is not null and temperature_label is not null
                    and ice_id is null and ice_code is null and ice_label is null
                    and state in ('queued','preparing','served','completed','cancelled')
    when 'shake' then temperature_id is null and temperature_code is null and temperature_label is null and not surprise
                    and (ice_id is null) = (ice_code is null) and (ice_id is null) = (ice_label is null)
                    and state in ('locked','queued','preparing','served','cancelled') end);

-- Part 2 --------------------------------------------------------------------------------------------------------------
-- private.orders_before_insert: 07-B body (20261215000001) plus the ice item kind check (a shake's ice_id must name a
-- shake_ice item of the order's center).
create or replace function private.orders_before_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_item_kind public.menu_item_kind;
  v_temp_kind public.menu_item_kind;
  v_ice_kind public.menu_item_kind;
begin
  select mi.kind into v_item_kind from public.menu_items mi where mi.id = new.item_id and mi.center_id = new.center_id;
  if new.temperature_id is not null then
    select mi.kind into v_temp_kind from public.menu_items mi
     where mi.id = new.temperature_id and mi.center_id = new.center_id;
  end if;
  if new.ice_id is not null then
    select mi.kind into v_ice_kind from public.menu_items mi
     where mi.id = new.ice_id and mi.center_id = new.center_id;
  end if;
  if (new.kind = 'tea' and (v_item_kind is distinct from 'tea_flavor'
                            or (new.temperature_id is not null and v_temp_kind is distinct from 'tea_temperature')))
     or (new.kind = 'shake' and (v_item_kind is distinct from 'shake'
                                 or (new.ice_id is not null and v_ice_kind is distinct from 'shake_ice'))) then
    raise exception 'orders: item kind' using errcode = '23514';
  end if;
  if (new.kind = 'tea' and new.state <> 'queued') or (new.kind = 'shake' and new.state <> 'locked') then
    raise exception 'orders: initial state' using errcode = '23514';
  end if;
  -- 07-B: an order carries its visit's user (null for a guest visit).
  if exists (select 1 from public.visits v where v.id = new.visit_id and v.user_id is distinct from new.user_id) then
    raise exception 'orders: user does not match the visit' using errcode = '23514';
  end if;
  new.created_at := pg_catalog.now();
  new.state_changed_at := pg_catalog.now();
  if new.kind = 'tea' then
    new.queued_at := pg_catalog.now();
  else
    new.queued_at := null;
  end if;
  new.preparing_at := null;
  new.served_at := null;
  new.completed_at := null;
  new.cancelled_at := null;
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated, service_role;

-- Part 3 --------------------------------------------------------------------------------------------------------------
-- private.orders_before_update: 05 body (20261210000001) plus the three ice columns in both identity tuples (frozen).
create or replace function private.orders_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.visit_id, new.user_id, new.center_id, new.kind, new.item_id, new.item_code, new.item_label,
      new.temperature_id, new.temperature_code, new.temperature_label, new.ice_id, new.ice_code, new.ice_label,
      new.surprise, new.created_at)
     is distinct from
     (old.id, old.visit_id, old.user_id, old.center_id, old.kind, old.item_id, old.item_code, old.item_label,
      old.temperature_id, old.temperature_code, old.temperature_label, old.ice_id, old.ice_code, old.ice_label,
      old.surprise, old.created_at) then
    raise exception 'orders: only state, state_changed_at and queued_at may change' using errcode = '42501';
  end if;
  if not coalesce((old.kind::text, old.state::text, new.state::text) in (
       ('tea', 'queued', 'preparing'), ('tea', 'preparing', 'served'), ('tea', 'served', 'completed'),
       ('tea', 'queued', 'cancelled'), ('tea', 'preparing', 'cancelled'),
       ('shake', 'locked', 'queued'), ('shake', 'queued', 'preparing'), ('shake', 'preparing', 'served'),
       ('shake', 'locked', 'cancelled'), ('shake', 'queued', 'cancelled'), ('shake', 'preparing', 'cancelled')),
     false) then
    raise exception 'orders: invalid transition' using errcode = '23514';
  end if;
  new.queued_at := old.queued_at;
  new.preparing_at := old.preparing_at;
  new.served_at := old.served_at;
  new.completed_at := old.completed_at;
  new.cancelled_at := old.cancelled_at;
  case new.state
    when 'queued' then new.queued_at := pg_catalog.now();
    when 'preparing' then new.preparing_at := pg_catalog.now();
    when 'served' then new.served_at := pg_catalog.now();
    when 'completed' then new.completed_at := pg_catalog.now();
    when 'cancelled' then new.cancelled_at := pg_catalog.now();
    else null;
  end case;
  new.state_changed_at := pg_catalog.now();
  return new;
end;
$$;
revoke execute on function private.orders_before_update() from public, anon, authenticated, service_role;

-- Part 4 --------------------------------------------------------------------------------------------------------------
-- public.member_check_in: signature change (drop + create, so no overload remains); 05 body (20261210000002) plus the
-- ice lookup, the "offered ⇒ required" refusal (stored menu_item_unavailable), the ice columns on the shake order, and
-- ice keys in the audit `after` (ice_code) and the 200 `shake` object (iceId, iceLabel) only when ice was chosen, so a
-- no-ice answer and audit row stay byte-identical. The trailing default keeps 9-argument callers (T7, pgTAP) working.
drop function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer);
create function public.member_check_in(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_slug text,
                                       p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid,
                                       p_shake_id uuid, p_scan_to_submit_ms integer,
                                       p_ice_id uuid default null)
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
  v_ice_code text;
  v_ice_label text;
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
  if p_ice_id is not null then
    select i.code, i.label into v_ice_code, v_ice_label from public.menu_items i
     where i.id = p_ice_id and i.center_id = v_center.id and i.kind = 'shake_ice' and i.is_active;
  end if;
  if v_tea_id is null or v_temp_code is null or v_shake_code is null
     or (p_ice_id is not null and v_ice_code is null)
     or (p_ice_id is null and exists (select 1 from public.menu_items i
                                       where i.center_id = v_center.id and i.kind = 'shake_ice' and i.is_active)) then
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
  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise,
                             ice_id, ice_code, ice_label)
  values (v_visit, p_actor, v_center.id, 'shake', 'locked', p_shake_id, v_shake_code, v_shake_label, false,
          p_ice_id, v_ice_code, v_ice_label)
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
                             'shake_code', v_shake_code, 'surprise', p_surprise, 'balance_after', v_balance)
          || case when p_ice_id is null then '{}'::jsonb else jsonb_build_object('ice_code', v_ice_code) end,
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object(
    'ok', true, 'visitId', v_visit, 'centerId', v_center.id, 'centerName', v_center.name, 'tokenNo', v_token,
    'serviceDay', v_day, 'acceptedAt', v_now, 'balance', v_balance,
    'tea', jsonb_build_object('orderId', v_tea_order, 'state', 'queued', 'flavorId', v_tea_id, 'label', v_tea_label,
                              'temperatureLabel', v_temp_label, 'surprise', p_surprise),
    'shake', jsonb_build_object('orderId', v_shake_order, 'state', 'locked', 'shakeId', p_shake_id,
                                'label', v_shake_label)
             || case when p_ice_id is null then '{}'::jsonb
                     else jsonb_build_object('iceId', p_ice_id, 'iceLabel', v_ice_label) end);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

revoke execute on function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)
  to service_role;

-- Part 5 --------------------------------------------------------------------------------------------------------------
-- public.queue_create_guest_visit: same edits as Part 4 on the 07-B body (20261215000002); drop + create.
drop function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid);
create function public.queue_create_guest_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                                p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid,
                                                p_shake_id uuid, p_ice_id uuid default null)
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
  v_ice_code text;
  v_ice_label text;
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
  if p_ice_id is not null then
    select i.code, i.label into v_ice_code, v_ice_label from public.menu_items i
     where i.id = p_ice_id and i.center_id = v_center.id and i.kind = 'shake_ice' and i.is_active;
  end if;
  if v_tea_id is null or v_temp_code is null or v_shake_code is null
     or (p_ice_id is not null and v_ice_code is null)
     or (p_ice_id is null and exists (select 1 from public.menu_items i
                                       where i.center_id = v_center.id and i.kind = 'shake_ice' and i.is_active)) then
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
  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise,
                             ice_id, ice_code, ice_label)
  values (v_visit, null, v_center.id, 'shake', 'locked', p_shake_id, v_shake_code, v_shake_label, false,
          p_ice_id, v_ice_code, v_ice_label)
  returning id into v_shake_order;

  -- (6) audit: the actor's role at the center; codes and the token only (no person, D-23)
  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_center.id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'visit.guest_created', 'visit', v_visit, v_center.id, null, null,
          jsonb_build_object('kind', 'guest', 'token_no', v_token, 'service_day', v_day, 'tea_code', v_tea_code,
                             'temperature_code', v_temp_code, 'shake_code', v_shake_code, 'surprise', p_surprise)
          || case when p_ice_id is null then '{}'::jsonb else jsonb_build_object('ice_code', v_ice_code) end,
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object(
    'ok', true, 'visitId', v_visit, 'centerId', v_center.id, 'tokenNo', v_token,
    'serviceDay', v_day, 'acceptedAt', v_now,
    'tea', jsonb_build_object('orderId', v_tea_order, 'state', 'queued', 'flavorId', v_tea_id, 'label', v_tea_label,
                              'temperatureLabel', v_temp_label, 'surprise', p_surprise),
    'shake', jsonb_build_object('orderId', v_shake_order, 'state', 'locked', 'shakeId', p_shake_id,
                                'label', v_shake_label)
             || case when p_ice_id is null then '{}'::jsonb
                     else jsonb_build_object('iceId', p_ice_id, 'iceLabel', v_ice_label) end);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

revoke execute on function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)
  to service_role;

-- Part 6 --------------------------------------------------------------------------------------------------------------
-- public.admin_set_menu_item_active: 08-B body (20261217000001) with shake_ice exempt from last_active_item
-- (deactivating the last active ice item = the center no longer offers ice). Same signature, attributes and grants.
create or replace function public.admin_set_menu_item_active(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                                  p_item_id uuid, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_check text;
  v_item public.menu_items%rowtype;
  v_active boolean;
  v_sort integer;
  v_others integer;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null or p_item_id is null or p_active is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) center authZ, item (no lock) (not stored)
  v_check := private.menu_center_check(p_actor, v_gate, p_center_id);
  if v_check <> 'ok' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_check);
  end if;
  select * into v_item from public.menu_items mi where mi.id = p_item_id;
  if not found or v_item.center_id <> p_center_id then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id,
                               case when p_active then 'menu.reactivate' else 'menu.deactivate' end, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks, re-read under the row lock, then stored refusals
  select c.is_active into v_active from public.centers c where c.id = p_center_id for share;
  perform pg_catalog.pg_advisory_xact_lock(8, pg_catalog.hashtext(p_center_id::text || ':' || v_item.kind::text));
  select * into v_item from public.menu_items mi where mi.id = p_item_id for no key update;
  if not coalesce(v_active, false) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_item.is_active = p_active then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'no_change');
  elsif not p_active
        and v_item.kind <> 'shake_ice'
        and not exists (select 1 from public.menu_items mi
                         where mi.center_id = p_center_id and mi.kind = v_item.kind and mi.id <> p_item_id
                           and mi.is_active) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'last_active_item', 'kind', v_item.kind);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) mutation + audit
  if not p_active then
    update public.menu_items mi set is_active = false where mi.id = p_item_id;
    v_sort := v_item.sort_order;
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
    values (p_actor, v_gate, 'menu.item_deactivated', 'menu_item', p_item_id, p_center_id, null,
            pg_catalog.jsonb_build_object('is_active', true),
            pg_catalog.jsonb_build_object('is_active', false, 'kind', v_item.kind, 'code', v_item.code,
                                          'label', v_item.label),
            p_request_id);
  else
    select coalesce(pg_catalog.max(mi.sort_order), -1) + 1, pg_catalog.count(*)::integer into v_sort, v_others
      from public.menu_items mi
     where mi.center_id = p_center_id and mi.kind = v_item.kind and mi.id <> p_item_id;
    if v_sort > 999 then
      update public.menu_items mi set sort_order = (r.rn - 1)::smallint
        from (select m.id, pg_catalog.row_number() over (order by m.sort_order, m.created_at, m.id) as rn
                from public.menu_items m
               where m.center_id = p_center_id and m.kind = v_item.kind and m.id <> p_item_id) r
       where mi.id = r.id and mi.sort_order <> r.rn - 1;
      v_sort := v_others;
    end if;
    update public.menu_items mi set is_active = true, sort_order = v_sort::smallint where mi.id = p_item_id;
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
    values (p_actor, v_gate, 'menu.item_reactivated', 'menu_item', p_item_id, p_center_id, null,
            pg_catalog.jsonb_build_object('is_active', false, 'sort_order', v_item.sort_order),
            pg_catalog.jsonb_build_object('is_active', true, 'kind', v_item.kind, 'code', v_item.code,
                                          'label', v_item.label, 'sort_order', v_sort),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := pg_catalog.jsonb_build_object('ok', true, 'itemId', p_item_id, 'isActive', p_active, 'sortOrder', v_sort);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean) to service_role;

-- Part 7 --------------------------------------------------------------------------------------------------------------
-- staff_queue / staff_unserved_visits (07-B text, 20261215000002) gain ice_label after visit_kind (25 columns);
-- my_visits (07-A text, 20261212000002) gains ice_label after refunded. Appended only; security_invoker and grants
-- restated; row sets unchanged.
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
       v.kind as visit_kind,
       s.ice_label as ice_label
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
       v.kind as visit_kind,
       s.ice_label as ice_label
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(true) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.status = 'cancelled'
   and v.kind = 'member'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

create or replace view public.my_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, c.name as center_name, v.token_no, v.service_day, v.status, v.accepted_at,
       t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       s.state as shake_state, s.item_label as shake_label,
       v.end_reason, v.ended_at,
       (v.service_day = (pg_catalog.now() at time zone c.timezone)::date) as is_current_day,
       exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type in ('refund', 'adjustment')) as refunded,
       s.ice_label as ice_label
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.user_id = (select auth.uid());

revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;
revoke all on public.my_visits from anon, authenticated, service_role;
grant select on public.my_visits to authenticated, service_role;
