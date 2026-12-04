-- M2 member functions (feature 03-members-wallet, schema lock held by 03). Spec: Data model → M2 functions.
-- Part 1 (step A5): public.admin_check_member, public.admin_create_or_attach_member,
-- public.admin_update_member_name, public.admin_set_membership_status.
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
