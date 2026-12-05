-- M2 member functions (feature 03-members-wallet, schema lock held by 03). Spec: Data model → M2 functions.
-- Part 1 (step A5): public.admin_check_member, public.admin_create_or_attach_member,
-- public.admin_update_member_name, public.admin_set_membership_status.
-- Part 2 (step A6): public.admin_record_grant, public.admin_record_opening_balance, public.admin_void_entry.
-- Part 3 (step A7): create or replace public.admin_reset_pin (O-2).
-- Every function: plpgsql, SECURITY DEFINER (owner postgres), search_path '', qualified names; EXECUTE revoked
-- from public, anon, authenticated and granted to service_role only (called by the console-admin Edge Function).
-- The actor is always p_actor (verified by console-admin), never auth.uid().
-- 02 order (0)–(7) and A-11 (20261201000003_admin_functions.sql): (0) invalid_request → (1) replay → (2) gate →
-- (3) authZ + validation (not stored) → (4) idem_claim → (5) lock, state-dependent codes (stored), mutation →
-- (6) exactly one audit row (no name, phone or PIN, D-23) → (7) idem_complete.
-- Membership-addressed writes share step (3): null id → invalid_request; membership read without lock →
-- not_found; center admin not admin at its center → forbidden; platform admin and center inactive →
-- center_inactive; own membership → forbidden (D-41, before any no_change); then input validation. At (5) the
-- membership is locked FOR UPDATE and centers.is_active re-read (inactive → center_inactive, stored).
-- Lock order: idempotency key (4) → membership (5) (D-35).

-- Part 1 (step A5) -------------------------------------------------------------------------------------------

-- Read-only pre-check for member.create_or_attach (console-admin calls it before creating a GoTrue user, so a
-- forbidden call never creates one). Returns 'ok' or the code admin_create_or_attach_member returns at (2)/(3):
-- invalid_request (null actor or center), pin_change_required / forbidden (gate), forbidden (a center admin only
-- at centers where they hold center_admin), not_found / center_inactive (platform admin).
create function public.admin_check_member(p_actor uuid, p_center_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_gate text;
  v_active boolean;
begin
  if p_actor is null then
    return 'invalid_request';
  end if;
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return v_gate;
  end if;
  if p_center_id is null then
    return 'invalid_request';
  end if;
  if v_gate = 'center_admin' then
    if not (p_center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
      return 'forbidden';
    end if;
    return 'ok';
  end if;
  select c.is_active into v_active from public.centers c where c.id = p_center_id;
  if not found then
    return 'not_found';
  end if;
  if not v_active then
    return 'center_inactive';
  end if;
  return 'ok';
end;
$$;
revoke execute on function public.admin_check_member(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_check_member(uuid, uuid) to service_role;

-- member.create_or_attach. Before the claim (not stored): the admin_check_member codes, invalid_phone,
-- invalid_name (new and existing accounts), consent_required (p_consent is not true), invalid_request (notice
-- version null or not matching the column regex). After the claim, under pg_advisory_xact_lock(hashtext(phone))
-- (same key as 02, stored, A-11): existing profile → already_member + membershipId when it has a membership at
-- p_center_id, else attach (profile, PIN, lockout, p_new_user_id and the temporary hash untouched, O-1);
-- new phone → invalid_request (null p_new_user_id, null or non-bcrypt-shaped hash), else profile + auth_pins
-- (must_change_pin) + membership. The membership records consent (now(), actor, gate role, notice version, D-42).
create function public.admin_create_or_attach_member(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                     p_center_id uuid, p_phone_e164 text, p_display_name text,
                                                     p_consent boolean, p_notice_version text, p_new_user_id uuid,
                                                     p_temp_pin_hash text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_code text;
  v_gate text;
  v_name text;
  v_user uuid;
  v_phone text;
  v_existing boolean;
  v_membership uuid;
  -- Exactly the audit_no_phone_or_hash patterns (02 M2, A-13).
  c_unsafe constant text := '\+91[6-9][0-9]{9}|\$2[aby]\$';
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate, (3) authZ + validation: exactly the admin_check_member codes, then the inputs
  v_code := public.admin_check_member(p_actor, p_center_id);
  if v_code <> 'ok' then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  v_gate := private.actor_gate(p_actor);
  if p_phone_e164 is null or p_phone_e164 !~ '^\+91[6-9][0-9]{9}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_phone');
  end if;
  if p_display_name is null or char_length(pg_catalog.btrim(p_display_name)) not between 2 and 80
     or p_display_name ~ c_unsafe then
    return jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;
  v_name := pg_catalog.btrim(p_display_name);
  if p_consent is not true then
    return jsonb_build_object('ok', false, 'code', 'consent_required');
  end if;
  if p_notice_version is null or p_notice_version !~ '^[a-z0-9][a-z0-9.-]{0,31}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'member.create_or_attach', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) phone lock, state-dependent codes, mutation
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_phone_e164));
  select p.id, p.phone_e164 into v_user, v_phone from public.profiles p where p.phone_e164 = p_phone_e164;
  v_existing := found;

  if v_existing then
    select m.id into v_membership from public.center_memberships m
     where m.user_id = v_user and m.center_id = p_center_id;
    if found then
      v_resp := jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', v_membership);
    end if;
  elsif p_new_user_id is null or p_temp_pin_hash is null
        or p_temp_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    v_resp := jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  if not v_existing then
    v_user := p_new_user_id;
    v_phone := p_phone_e164;
    insert into public.profiles (id, display_name, phone_e164) values (v_user, v_name, v_phone);
    insert into public.auth_pins (user_id, pin_hash, must_change_pin) values (v_user, p_temp_pin_hash, true);
  end if;

  begin
    insert into public.center_memberships (user_id, center_id, phone_e164, display_name, status,
                                           consent_confirmed_at, consent_confirmed_by, consent_actor_role,
                                           consent_notice_version, created_by)
    values (v_user, p_center_id, v_phone, v_name, 'active',
            pg_catalog.now(), p_actor, v_gate, p_notice_version, p_actor)
    returning id into v_membership;
  exception when unique_violation then
    -- backstop for center_memberships_one_per_center; the phone lock normally decides this above
    select m.id into v_membership from public.center_memberships m
     where m.user_id = v_user and m.center_id = p_center_id;
    if not found or not v_existing then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', v_membership);
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;

  -- (6) audit (no name, phone or PIN, D-23; consent recorded, O-7)
  if v_existing then
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_gate, 'member.attached', 'membership', v_membership, p_center_id, null, null,
            jsonb_build_object('user_id', v_user, 'center_id', p_center_id, 'status', 'active',
                               'existing_account', true, 'consent_confirmed', true,
                               'notice_version', p_notice_version),
            p_request_id);
  else
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_gate, 'member.created', 'membership', v_membership, p_center_id, null, null,
            jsonb_build_object('user_id', v_user, 'center_id', p_center_id, 'status', 'active',
                               'new_account', true, 'must_change_pin', true, 'consent_confirmed', true,
                               'notice_version', p_notice_version),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', v_user, 'membershipId', v_membership,
                               'existingAccount', v_existing);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text)
  to service_role;

-- member.update_name. Before the claim (not stored): shared step (3), invalid_name. After the claim, under
-- select … for update on the membership (stored): center_inactive, no_change (same trimmed name). Only
-- center_memberships.display_name changes (O-1); the audit row names the changed field, never the name (D-23).
create function public.admin_update_member_name(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                p_membership_id uuid, p_display_name text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_name text;
  v_row public.center_memberships%rowtype;
  v_active boolean;
  c_unsafe constant text := '\+91[6-9][0-9]{9}|\$2[aby]\$';
begin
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
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) shared membership step, then validation
  if p_membership_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v_row from public.center_memberships m where m.id = p_membership_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_gate = 'center_admin'
     and not (v_row.center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_gate = 'platform_admin'
     and not coalesce((select c.is_active from public.centers c where c.id = v_row.center_id), false) then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  if v_row.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_display_name is null or char_length(pg_catalog.btrim(p_display_name)) not between 2 and 80
     or p_display_name ~ c_unsafe then
    return jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;
  v_name := pg_catalog.btrim(p_display_name);

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'member.update_name', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) membership lock, state-dependent codes, mutation
  select * into v_row from public.center_memberships m where m.id = p_membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_row.center_id;
  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_row.display_name = v_name then
    v_resp := jsonb_build_object('ok', false, 'code', 'no_change');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  update public.center_memberships set display_name = v_name where id = p_membership_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'member.renamed', 'membership', p_membership_id, v_row.center_id, null, null,
          '{"changed": ["display_name"]}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'membershipId', p_membership_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_update_member_name(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_update_member_name(uuid, uuid, text, uuid, text) to service_role;

-- member.pause / member.resume (D-17, O-5). Before the claim (not stored): shared step (3), invalid_request (null
-- status), reason_required. After the claim, under select … for update on the membership (stored):
-- center_inactive, no_change (already in that state). Sets status + status_changed_at, writes one
-- membership_status_changes row (reason, actor; admin-only, D-36) and one member.paused / member.resumed row with
-- the reason. Credits are untouched.
create function public.admin_set_membership_status(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                   p_membership_id uuid, p_status public.membership_status,
                                                   p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.center_memberships%rowtype;
  v_active boolean;
begin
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
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) shared membership step, then validation
  if p_membership_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v_row from public.center_memberships m where m.id = p_membership_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_gate = 'center_admin'
     and not (v_row.center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_gate = 'platform_admin'
     and not coalesce((select c.is_active from public.centers c where c.id = v_row.center_id), false) then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  if v_row.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_status is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_reason is null or char_length(pg_catalog.btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id,
                               case when p_status = 'paused' then 'member.pause' else 'member.resume' end,
                               p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) membership lock, state-dependent codes, mutation
  select * into v_row from public.center_memberships m where m.id = p_membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_row.center_id;
  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_row.status = p_status then
    v_resp := jsonb_build_object('ok', false, 'code', 'no_change');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  update public.center_memberships set status = p_status, status_changed_at = pg_catalog.now()
   where id = p_membership_id;
  insert into public.membership_status_changes (membership_id, user_id, center_id, status, reason, actor_id,
                                                actor_role, request_id)
  values (p_membership_id, v_row.user_id, v_row.center_id, p_status, p_reason, p_actor, v_gate, p_request_id);

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, case when p_status = 'paused' then 'member.paused' else 'member.resumed' end,
          'membership', p_membership_id, v_row.center_id, p_reason,
          jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'membershipId', p_membership_id, 'status', p_status);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text)
  from public, anon, authenticated;
grant execute on function public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text)
  to service_role;

-- Part 2 (step A6) -------------------------------------------------------------------------------------------
-- Ledger writes (D-35, D-36). Lock order: idempotency key (4) → membership FOR UPDATE (5) → subscription (void of
-- a grant). The credit_ledger triggers and the unique indexes stay the DB backstop: the functions pre-check under
-- the same membership lock, so a trigger error here is a bug and raises (500). Only the live order-ID index
-- (subscriptions_order_live) is mapped to a code (order_id_taken), because the index decides concurrent grants
-- at other memberships of the same center. Each ledger row gets one credit_ledger_notes row (reason, actor, gate
-- role, request_id = p_request_id) and one audit row with object_id = the entry id (AC-17). The balance in the
-- response and in audit after.balance_after is SUM(credit_ledger.quantity) under the lock, after the insert.

-- ledger.grant (D-05, O-3, O-5: active or paused). Before the claim (not stored): shared step (3),
-- invalid_quantity (null or not 1–100), invalid_order_id (btrim null/empty, > 64 chars, control characters or the
-- A-13 pattern). After the claim, under the membership lock (stored): center_inactive, order_id_taken + orderId
-- (trimmed input; live order ID at the same center, case-insensitive).
create function public.admin_record_grant(p_actor uuid, p_request_id uuid, p_request_hash text,
                                          p_membership_id uuid, p_credits integer, p_order_ref text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.center_memberships%rowtype;
  v_active boolean;
  v_order text;
  v_sub uuid;
  v_entry uuid;
  v_balance integer;
  v_constraint text;
  c_unsafe constant text := '\+91[6-9][0-9]{9}|\$2[aby]\$';
begin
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
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) shared membership step, then validation
  if p_membership_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v_row from public.center_memberships m where m.id = p_membership_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_gate = 'center_admin'
     and not (v_row.center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_gate = 'platform_admin'
     and not coalesce((select c.is_active from public.centers c where c.id = v_row.center_id), false) then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  if v_row.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_credits is null or p_credits not between 1 and 100 then
    return jsonb_build_object('ok', false, 'code', 'invalid_quantity');
  end if;
  v_order := pg_catalog.btrim(p_order_ref);
  if v_order is null or v_order = '' or char_length(v_order) > 64 or v_order ~ '[[:cntrl:]]'
     or v_order ~ c_unsafe then
    return jsonb_build_object('ok', false, 'code', 'invalid_order_id');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'ledger.grant', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) membership lock, state-dependent codes, mutation
  select * into v_row from public.center_memberships m where m.id = p_membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_row.center_id;
  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  begin
    insert into public.subscriptions (membership_id, user_id, center_id, source, order_ref, credits, created_by)
    values (p_membership_id, v_row.user_id, v_row.center_id, 'external', v_order, p_credits, p_actor)
    returning id into v_sub;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'subscriptions_order_live' then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'order_id_taken', 'orderId', v_order);
  end;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id,
                                    order_ref)
  values (p_membership_id, v_row.user_id, v_row.center_id, 'grant', p_credits, v_sub, v_order)
  returning id into v_entry;
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  values (v_entry, v_row.user_id, v_row.center_id, null, p_actor, v_gate, p_request_id);
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = p_membership_id;

  -- (6) audit (order ID passed the A-13 check; no name, phone or PIN, D-23)
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'credit.granted', 'ledger_entry', v_entry, v_row.center_id, null, null,
          jsonb_build_object('membership_id', p_membership_id, 'subscription_id', v_sub, 'entry_type', 'grant',
                             'quantity', p_credits, 'order_ref', v_order, 'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'entryId', v_entry, 'subscriptionId', v_sub, 'balance', v_balance);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_record_grant(uuid, uuid, text, uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.admin_record_grant(uuid, uuid, text, uuid, integer, text) to service_role;

-- ledger.opening_balance (O-4, O-5: active or paused). Before the claim (not stored): shared step (3),
-- invalid_quantity (null or not 1–200), reason_required. After the claim, under the membership lock (stored):
-- center_inactive, opening_balance_exists (a live, i.e. not voided, opening balance).
create function public.admin_record_opening_balance(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                    p_membership_id uuid, p_credits integer, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.center_memberships%rowtype;
  v_active boolean;
  v_entry uuid;
  v_balance integer;
begin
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
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) shared membership step, then validation
  if p_membership_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v_row from public.center_memberships m where m.id = p_membership_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_gate = 'center_admin'
     and not (v_row.center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_gate = 'platform_admin'
     and not coalesce((select c.is_active from public.centers c where c.id = v_row.center_id), false) then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  if v_row.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_credits is null or p_credits not between 1 and 200 then
    return jsonb_build_object('ok', false, 'code', 'invalid_quantity');
  end if;
  if p_reason is null or char_length(pg_catalog.btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'ledger.opening_balance', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) membership lock, state-dependent codes, mutation
  select * into v_row from public.center_memberships m where m.id = p_membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_row.center_id;
  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif exists (select 1 from public.credit_ledger o
                 where o.membership_id = p_membership_id and o.entry_type = 'opening_balance'
                   and not exists (select 1 from public.credit_ledger v where v.voids_entry_id = o.id)) then
    v_resp := jsonb_build_object('ok', false, 'code', 'opening_balance_exists');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity)
  values (p_membership_id, v_row.user_id, v_row.center_id, 'opening_balance', p_credits)
  returning id into v_entry;
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  values (v_entry, v_row.user_id, v_row.center_id, p_reason, p_actor, v_gate, p_request_id);
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = p_membership_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'credit.opening_balance', 'ledger_entry', v_entry, v_row.center_id, p_reason, null,
          jsonb_build_object('membership_id', p_membership_id, 'entry_type', 'opening_balance',
                             'quantity', p_credits, 'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'entryId', v_entry, 'balance', v_balance);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text) to service_role;

-- ledger.void (O-4): whole entry, once, by a compensating entry of exactly −quantity; the original row is never
-- touched. Before the claim (not stored): shared step (3) via the entry (its membership's center and user),
-- not_voidable (type not grant / opening_balance), reason_required. After the claim, under the membership lock and
-- then (grant) the subscription lock (stored): center_inactive, already_voided, would_go_negative + balance.
-- A voided grant's subscription gets voided_at / voided_by, which frees its order ID (AC-11).
create function public.admin_void_entry(p_actor uuid, p_request_id uuid, p_request_hash text,
                                        p_entry_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_entry public.credit_ledger%rowtype;
  v_active boolean;
  v_void_type public.ledger_entry_type;
  v_void uuid;
  v_balance integer;
begin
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
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) shared membership step via the entry (its membership_id, user_id, center_id never change), then validation
  if p_entry_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v_entry from public.credit_ledger e where e.id = p_entry_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_gate = 'center_admin'
     and not (v_entry.center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_gate = 'platform_admin'
     and not coalesce((select c.is_active from public.centers c where c.id = v_entry.center_id), false) then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  if v_entry.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_entry.entry_type not in ('grant', 'opening_balance') then
    return jsonb_build_object('ok', false, 'code', 'not_voidable');
  end if;
  if p_reason is null or char_length(pg_catalog.btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  v_void_type := case v_entry.entry_type when 'grant' then 'grant_void' else 'opening_balance_void' end;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'ledger.void', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) membership lock, then the subscription (grant), state-dependent codes, mutation
  perform 1 from public.center_memberships m where m.id = v_entry.membership_id for update;
  if v_entry.entry_type = 'grant' then
    perform 1 from public.subscriptions s where s.id = v_entry.subscription_id for update;
  end if;
  select c.is_active into v_active from public.centers c where c.id = v_entry.center_id;
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = v_entry.membership_id;
  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif exists (select 1 from public.credit_ledger v where v.voids_entry_id = p_entry_id) then
    v_resp := jsonb_build_object('ok', false, 'code', 'already_voided');
  elsif v_balance - v_entry.quantity < 0 then
    v_resp := jsonb_build_object('ok', false, 'code', 'would_go_negative', 'balance', v_balance);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id,
                                    voids_entry_id)
  values (v_entry.membership_id, v_entry.user_id, v_entry.center_id, v_void_type, -v_entry.quantity,
          v_entry.subscription_id, p_entry_id)
  returning id into v_void;
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  values (v_void, v_entry.user_id, v_entry.center_id, p_reason, p_actor, v_gate, p_request_id);
  if v_entry.entry_type = 'grant' then
    update public.subscriptions set voided_at = pg_catalog.now(), voided_by = p_actor
     where id = v_entry.subscription_id;
  end if;
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = v_entry.membership_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'credit.voided', 'ledger_entry', v_void, v_entry.center_id, p_reason,
          jsonb_build_object('entry_id', p_entry_id, 'entry_type', v_entry.entry_type,
                             'quantity', v_entry.quantity),
          jsonb_build_object('void_entry_id', v_void, 'entry_type', v_void_type, 'quantity', -v_entry.quantity,
                             'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'entryId', v_void, 'voidedEntryId', p_entry_id, 'balance', v_balance);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_void_entry(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_void_entry(uuid, uuid, text, uuid, text) to service_role;

-- Part 3 (step A7) -------------------------------------------------------------------------------------------

-- admin_reset_pin replaced (O-2, D-39; signature, grants and 02 steps (0)–(4), (6), (7) unchanged). Step (5): the
-- 02 role FOR SHARE statement verbatim; only if no role row, the target's membership at p_center_id FOR SHARE;
-- then reset_pin_decision decides (not_found / forbidden stored as in 02). Lock order (D-35): idempotency key →
-- role or membership FOR SHARE → auth_pins FOR UPDATE. Effect and audit as 02 (D-33): temporary hash,
-- must_change_pin, lockout cleared, sessions deleted, one account.pin_reset row. Down restores the 02 body.
create or replace function public.admin_reset_pin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                  p_center_id uuid, p_user_id uuid, p_temp_pin_hash text,
                                                  p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_code text;
  v_must boolean;
  v_locked boolean;
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate, (3) authZ + validation
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;
  if p_center_id is null or p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if v_gate = 'center_admin'
     and not (p_center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if p_temp_pin_hash is null or p_temp_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'account.reset_pin', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) target lock (role row, else membership), decision (stored), mutation
  perform 1 from public.role_assignments ra
   where ra.user_id = p_user_id and ra.center_id = p_center_id and ra.revoked_at is null
     and ra.role <> 'platform_admin'
     for share;
  if not found then
    perform 1 from public.center_memberships m
     where m.user_id = p_user_id and m.center_id = p_center_id
       for share;
  end if;
  v_code := private.reset_pin_decision(p_actor, p_user_id, p_center_id);
  if v_code is distinct from 'ok' then
    v_resp := jsonb_build_object('ok', false, 'code', coalesce(v_code, 'forbidden'));
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  select ap.must_change_pin, coalesce(ap.locked_until > pg_catalog.now(), false)
    into v_must, v_locked
    from public.auth_pins ap where ap.user_id = p_user_id for update;
  insert into public.auth_pins (user_id, pin_hash, must_change_pin, failed_attempts, locked_until, updated_at)
  values (p_user_id, p_temp_pin_hash, true, 0, null, pg_catalog.now())
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, must_change_pin = true, failed_attempts = 0, locked_until = null,
        updated_at = pg_catalog.now();
  delete from auth.sessions where user_id = p_user_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'account.pin_reset', 'account', p_user_id, p_center_id, p_reason,
          jsonb_build_object('must_change_pin', coalesce(v_must, false), 'locked', coalesce(v_locked, false)),
          '{"must_change_pin": true, "locked": false}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', p_user_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text) to service_role;
