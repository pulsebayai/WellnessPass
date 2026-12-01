-- M3 admin functions (feature 02-tenancy-roles, schema lock held by 02). Spec: Data model → M3.
-- Part 1 (step 7): idempotency core (private.idem_claim, private.idem_complete, public.idempotent_response),
-- private.actor_gate, public.admin_create_center, public.admin_set_center_active.
-- Part 2 (step 8): public.admin_check_assign, public.admin_create_or_attach, public.admin_remove_role.
-- Part 3 (step 9): public.admin_reset_pin, public.complete_pin_change (called by pin-change, not an admin_*).
-- Every function: plpgsql, SECURITY DEFINER (owner postgres), search_path '', qualified names; EXECUTE revoked
-- from public, anon, authenticated and granted to service_role only (called by the console-admin Edge Function).
-- The actor is always p_actor (verified by console-admin), never auth.uid().
-- Business errors RETURN {"ok":false,"code":…}; unexpected errors raise (rollback, Edge Function 500).
-- Order inside each admin_* (A-11): (0) null actor / request id / hash or malformed hash → invalid_request (not
-- stored) → (1) idempotent_response replay → (2) actor_gate → (3) authZ + validation that depends only on the
-- inputs and the actor, null id/flag parameters included (return code, no write, not stored) → (4) idem_claim →
-- (5) lock the target, decide state-dependent codes (stored by idem_complete, replayed for that key), mutate
-- (unique_violation mapped to a code, stored the same way) → (6) one audit row → (7) idem_complete.
-- Lock order is always idempotency key (4) → target (5).

-- Private helpers -------------------------------------------------------------------------------------------

-- Claims (p_actor, p_key). Inserted → null (proceed). Existing row: same action + hash → its stored response;
-- otherwise idempotency_conflict. A concurrent identical claim waits on the primary key until the first
-- transaction commits, then sees its stored response (READ COMMITTED: the follow-up select takes a new snapshot).
-- About 1% of fresh claims prune rows older than 7 days.
create function private.idem_claim(p_actor uuid, p_key uuid, p_action text, p_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.idempotency_keys%rowtype;
begin
  insert into public.idempotency_keys (actor_id, key, action, request_hash)
  values (p_actor, p_key, p_action, p_hash)
  on conflict (actor_id, key) do nothing;
  if found then
    if pg_catalog.random() < 0.01 then
      delete from public.idempotency_keys where created_at < pg_catalog.now() - interval '7 days';
    end if;
    return null;
  end if;

  select * into v_row from public.idempotency_keys where actor_id = p_actor and key = p_key;
  if v_row.action is distinct from p_action or v_row.request_hash is distinct from p_hash then
    return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
  end if;
  if v_row.response is null then
    -- Cannot happen after a commit (idem_complete runs on every path after a claim).
    raise exception 'idem_claim: claimed key has no stored response';
  end if;
  return v_row.response;
end;
$$;
revoke execute on function private.idem_claim(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function private.idem_claim(uuid, uuid, text, text) to service_role;

-- Stores the final response of a claimed key; called on every path after a successful claim, errors included.
create function private.idem_complete(p_actor uuid, p_key uuid, p_response jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.idempotency_keys set response = p_response where actor_id = p_actor and key = p_key;
  if not found then
    raise exception 'idem_complete: key was not claimed';
  end if;
end;
$$;
revoke execute on function private.idem_complete(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function private.idem_complete(uuid, uuid, jsonb) to service_role;

-- 'pin_change_required' if the actor's PIN change is pending; else 'platform_admin', or 'center_admin' for an
-- active center_admin role at an active center; else 'forbidden' (staff, members, admins of inactive centers).
create function private.actor_gate(p_actor uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if private.user_pin_pending(p_actor) then
    return 'pin_change_required';
  end if;
  if private.user_is_platform_admin(p_actor) then
    return 'platform_admin';
  end if;
  if exists (select 1 from private.user_center_ids(p_actor, '{center_admin}')) then
    return 'center_admin';
  end if;
  return 'forbidden';
end;
$$;
revoke execute on function private.actor_gate(uuid) from public, anon, authenticated;
grant execute on function private.actor_gate(uuid) to service_role;

-- Public functions ------------------------------------------------------------------------------------------

-- Replay check: stored response for (actor, key) with the same hash; idempotency_conflict for another hash;
-- null when the key is unknown for this actor (keys are per actor).
create function public.idempotent_response(p_actor uuid, p_request_id uuid, p_request_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.idempotency_keys%rowtype;
begin
  select * into v_row from public.idempotency_keys where actor_id = p_actor and key = p_request_id;
  if not found then
    return null;
  end if;
  if v_row.request_hash is distinct from p_request_hash then
    return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
  end if;
  return v_row.response;
end;
$$;
revoke execute on function public.idempotent_response(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.idempotent_response(uuid, uuid, text) to service_role;

-- center.create (platform admin). Codes: invalid_name, invalid_slug, invalid_timezone, invalid_request (before
-- the claim); slug_taken, name_taken (unique violations after the claim, stored as the key's response).
-- name / location are copied into the audit row, so text matching the audit_no_phone_or_hash patterns (M2) is
-- rejected here (A-13): name → invalid_name, location → invalid_request. The CHECK stays as the backstop.
create function public.admin_create_center(p_actor uuid, p_request_id uuid, p_request_hash text,
                                           p_name text, p_slug text, p_location text, p_timezone text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_tz text := coalesce(p_timezone, 'Asia/Kolkata');
  v_id uuid;
  v_constraint text;
  -- Exactly the audit_no_phone_or_hash patterns (M2): an Indian mobile in E.164 or a bcrypt hash prefix.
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

  -- (2) gate, (3) authZ + validation
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 2 and 80 or p_name ~ c_unsafe then
    return jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;
  if p_slug is null or char_length(p_slug) not between 3 and 40 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
     or p_slug = any (array['demo','admin','api','console','login','tv','new']) then
    return jsonb_build_object('ok', false, 'code', 'invalid_slug');
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then
    return jsonb_build_object('ok', false, 'code', 'invalid_timezone');
  end if;
  if p_location is not null and (char_length(p_location) > 200 or p_location ~ c_unsafe) then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'center.create', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) mutation
  begin
    insert into public.centers (slug, name, location, timezone)
    values (p_slug, p_name, p_location, v_tz)
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'centers_slug_key' then
      v_resp := jsonb_build_object('ok', false, 'code', 'slug_taken');
    elsif v_constraint = 'centers_name_lower_key' then
      v_resp := jsonb_build_object('ok', false, 'code', 'name_taken');
    else
      raise;
    end if;
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'center.created', 'center', v_id, v_id, null, null,
          jsonb_build_object('slug', p_slug, 'name', p_name, 'location', p_location,
                             'timezone', v_tz, 'is_active', true),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'centerId', v_id, 'slug', p_slug);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_create_center(uuid, uuid, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_create_center(uuid, uuid, text, text, text, text, text) to service_role;

-- center.deactivate / center.reactivate (platform admin; owner R2). invalid_request (null p_center_id or
-- p_active, A-12) and reason_required before the claim, not stored;
-- not_found and no_change are decided after the claim under a row lock, so two concurrent requests for the
-- same center cannot both write. Assignments are untouched; the centers trigger sets/clears deactivated_at.
create function public.admin_set_center_active(p_actor uuid, p_request_id uuid, p_request_hash text,
                                               p_center_id uuid, p_active boolean, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_action text;
  v_current boolean;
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
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_center_id is null or p_active is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  v_action := case when p_active then 'center.reactivate' else 'center.deactivate' end;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, v_action, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) mutation under a row lock
  select c.is_active into v_current from public.centers c where c.id = p_center_id for update;
  if not found then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
  elsif v_current = p_active then
    v_resp := jsonb_build_object('ok', false, 'code', 'no_change');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  update public.centers set is_active = p_active where id = p_center_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, case when p_active then 'center.reactivated' else 'center.deactivated' end,
          'center', p_center_id, p_center_id, p_reason,
          jsonb_build_object('is_active', v_current), jsonb_build_object('is_active', p_active),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'centerId', p_center_id, 'isActive', p_active);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_set_center_active(uuid, uuid, text, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.admin_set_center_active(uuid, uuid, text, uuid, boolean, text) to service_role;

-- Part 2 (step 8): public.admin_check_assign, public.admin_create_or_attach, public.admin_remove_role.

-- Read-only pre-check for account.create_or_attach (console-admin calls it before creating a GoTrue user, so a
-- forbidden call never creates one). Returns 'ok' or the code admin_create_or_attach would return at (2)/(3):
-- invalid_request (null actor, center or role), pin_change_required / forbidden (gate), invalid_role
-- (platform_admin is never assigned here), forbidden (a center admin assigns staff only, and only at centers where
-- they hold center_admin, A-15), not_found / center_inactive (platform admin, unknown or inactive center).
create function public.admin_check_assign(p_actor uuid, p_center_id uuid, p_role public.staff_role)
returns text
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
  if p_center_id is null or p_role is null then
    return 'invalid_request';
  end if;
  if p_role = 'platform_admin' then
    return 'invalid_role';
  end if;
  if v_gate = 'center_admin' then
    -- per-center authZ (A-15); an admin centre is always an existing, active one
    if p_role <> 'staff'
       or not (p_center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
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
revoke execute on function public.admin_check_assign(uuid, uuid, public.staff_role) from public, anon, authenticated;
grant execute on function public.admin_check_assign(uuid, uuid, public.staff_role) to service_role;

-- account.create_or_attach. Before the claim (not stored): the admin_check_assign codes, invalid_phone.
-- After the claim, under pg_advisory_xact_lock(hashtext(phone)) (stored, A-11): existing phone → attach (name,
-- temporary hash and p_new_user_id ignored, AC-7); new phone → invalid_name (A-17), invalid_request (missing
-- p_new_user_id or a hash not matching ^\$2[aby]\$[0-9]{2}\$.{53}$); already_assigned + currentRole (AC-9).
-- Name and phone never enter the audit row (banned keys, A-13).
create function public.admin_create_or_attach(p_actor uuid, p_request_id uuid, p_request_hash text,
                                              p_center_id uuid, p_role public.staff_role, p_phone_e164 text,
                                              p_display_name text, p_new_user_id uuid, p_temp_pin_hash text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_code text;
  v_gate text;
  v_user uuid;
  v_existing boolean;
  v_current public.staff_role;
  v_assignment uuid;
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate, (3) authZ + validation: exactly the admin_check_assign codes, then the phone
  v_code := public.admin_check_assign(p_actor, p_center_id, p_role);
  if v_code <> 'ok' then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  v_gate := private.actor_gate(p_actor);
  if p_phone_e164 is null or p_phone_e164 !~ '^\+91[6-9][0-9]{9}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_phone');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'account.create_or_attach', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) phone lock, state-dependent codes, mutation
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_phone_e164));
  select p.id into v_user from public.profiles p where p.phone_e164 = p_phone_e164;
  v_existing := found;

  if v_existing then
    select ra.role into v_current from public.role_assignments ra
     where ra.user_id = v_user and ra.center_id = p_center_id and ra.revoked_at is null;
    if found then
      v_resp := jsonb_build_object('ok', false, 'code', 'already_assigned', 'currentRole', v_current);
    end if;
  elsif p_display_name is null or char_length(btrim(p_display_name)) not between 2 and 80 then
    v_resp := jsonb_build_object('ok', false, 'code', 'invalid_name');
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
    insert into public.profiles (id, display_name, phone_e164) values (v_user, p_display_name, p_phone_e164);
    insert into public.auth_pins (user_id, pin_hash, must_change_pin) values (v_user, p_temp_pin_hash, true);
  end if;

  begin
    insert into public.role_assignments (user_id, role, center_id, created_by)
    values (v_user, p_role, p_center_id, p_actor)
    returning id into v_assignment;
  exception when unique_violation then
    -- backstop for the partial unique index (AC-9); the phone lock normally decides this above
    select ra.role into v_current from public.role_assignments ra
     where ra.user_id = v_user and ra.center_id = p_center_id and ra.revoked_at is null;
    if not found or not v_existing then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'already_assigned', 'currentRole', v_current);
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;

  -- (6) audit
  if v_existing then
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_gate, 'role.assigned', 'role_assignment', v_assignment, p_center_id, null, null,
            jsonb_build_object('user_id', v_user, 'role', p_role, 'center_id', p_center_id, 'existing_account', true),
            p_request_id);
  else
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_gate, 'account.created', 'account', v_user, p_center_id, null, null,
            jsonb_build_object('user_id', v_user, 'role', p_role, 'center_id', p_center_id, 'must_change_pin', true),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', v_user, 'assignmentId', v_assignment,
                               'existingAccount', v_existing);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_create_or_attach(uuid, uuid, text, uuid, public.staff_role, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_create_or_attach(uuid, uuid, text, uuid, public.staff_role, text, text, uuid, text)
  to service_role;

-- role.remove. Before the claim (not stored): invalid_request (null p_assignment_id), reason_required.
-- After the claim, under select … for update on the assignment (stored, A-11): not_found, cannot_remove_self
-- (every actor), forbidden (target-based: a platform_admin row always, A-16; a center admin may remove only staff
-- at centers where they hold center_admin), already_removed. The row is kept: revoked_at, revoked_by.
create function public.admin_remove_role(p_actor uuid, p_request_id uuid, p_request_hash text,
                                         p_assignment_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.role_assignments%rowtype;
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate, (3) validation
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;
  if p_assignment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'role.remove', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) target lock, state-dependent codes, mutation
  select * into v_row from public.role_assignments ra where ra.id = p_assignment_id for update;
  if not found then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
  elsif v_row.user_id = p_actor then
    v_resp := jsonb_build_object('ok', false, 'code', 'cannot_remove_self');
  elsif v_row.role = 'platform_admin'
        or (v_gate = 'center_admin'
            and (v_row.role <> 'staff'
                 or not (v_row.center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))))) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  elsif v_row.revoked_at is not null then
    v_resp := jsonb_build_object('ok', false, 'code', 'already_removed');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  update public.role_assignments set revoked_at = pg_catalog.now(), revoked_by = p_actor where id = p_assignment_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_gate, 'role.removed', 'role_assignment', p_assignment_id, v_row.center_id, p_reason,
          jsonb_build_object('user_id', v_row.user_id, 'role', v_row.role, 'center_id', v_row.center_id,
                             'revoked', false),
          '{"revoked": true}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'assignmentId', p_assignment_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_remove_role(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_remove_role(uuid, uuid, text, uuid, text) to service_role;

-- Part 3 (step 9): public.admin_reset_pin, public.complete_pin_change.

-- account.reset_pin. Before the claim (not stored): invalid_request (null p_center_id / p_user_id, temporary hash
-- not matching ^\$2[aby]\$[0-9]{2}\$.{53}$), forbidden (actor-based: a center admin only at centers where they hold
-- center_admin, A-15; resetting your own PIN), reason_required.
-- After the claim, under select … for share of the target's active non-platform assignment at p_center_id (stored,
-- A-11): not_found (no such assignment), forbidden (target-based: the target holds an active platform_admin role;
-- a center-admin actor and the target holds an active center_admin role anywhere). Target roles are read from
-- role_assignments directly (not the user_* helpers, which ignore pending users).
-- Effect: auth_pins upsert (temporary hash, must_change_pin=true, counters and lockout cleared, updated_at) and
-- the target's GoTrue sessions deleted (their refresh tokens cascade), so no old refresh token works; claims
-- already issued are denied all data by the pending-PIN gate (AC-16).
create function public.admin_reset_pin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                       p_center_id uuid, p_user_id uuid, p_temp_pin_hash text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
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

  -- (5) target lock, state-dependent codes, mutation
  perform 1 from public.role_assignments ra
   where ra.user_id = p_user_id and ra.center_id = p_center_id and ra.revoked_at is null
     and ra.role <> 'platform_admin'
     for share;
  if not found then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
  elsif exists (select 1 from public.role_assignments ra
                 where ra.user_id = p_user_id and ra.revoked_at is null and ra.role = 'platform_admin')
        or (v_gate = 'center_admin'
            and exists (select 1 from public.role_assignments ra
                         where ra.user_id = p_user_id and ra.revoked_at is null and ra.role = 'center_admin')) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_resp is not null then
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

-- Called only by the pin-change Edge Function after it verified the current (temporary) PIN. Stores the new hash,
-- clears the pending flag and the lockout counters, and writes one account.pin_changed row (actor = the user,
-- actor_role self, center null). Returns false when no change is pending (a concurrent change won; the caller maps
-- it to not_required). A null user or a malformed hash is a caller bug: it raises (22023) and writes nothing.
create function public.complete_pin_change(p_user_id uuid, p_new_pin_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_user_id is null or p_new_pin_hash is null or p_new_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    raise exception 'complete_pin_change: invalid request' using errcode = '22023';
  end if;

  update public.auth_pins
     set pin_hash = p_new_pin_hash, must_change_pin = false, failed_attempts = 0, locked_until = null,
         updated_at = pg_catalog.now()
   where user_id = p_user_id and must_change_pin;
  if not found then
    return false;
  end if;

  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_user_id, 'self', 'account.pin_changed', 'account', p_user_id, null, null,
          '{"must_change_pin": true}'::jsonb, '{"must_change_pin": false}'::jsonb, null);
  return true;
end;
$$;
revoke execute on function public.complete_pin_change(uuid, text) from public, anon, authenticated;
grant execute on function public.complete_pin_change(uuid, text) to service_role;
