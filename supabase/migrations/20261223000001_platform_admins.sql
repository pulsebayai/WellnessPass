-- 12-M1 platform admins (feature 12-platform-admins, schema lock held by 12). Spec: Data model changes. D-69.
-- Adds dedicated service-role definers to add, remove and PIN-reset platform admins; the 02 functions keep refusing
-- platform_admin (02 AC-8). Every write takes the class-12 advisory lock pg_advisory_xact_lock(12, 0), then re-checks
-- the actor and counts active platform admins under it (never zero, at most 3; pending-PIN admins count).
-- Lock order: add: idempotency key -> phone lock (one-bigint hashtext(phone)) -> class 12 -> rows;
-- remove: idempotency key -> class 12 -> target row FOR UPDATE; reset: idempotency key -> class 12 -> target platform
-- row FOR SHARE -> auth_pins FOR UPDATE -> auth.sessions delete.
-- No table, column, index, policy, view or sequence change (A-37: nothing to revoke). EXECUTE: service_role only.
-- Step order inside each function follows 02 A-11: (0) invalid_request -> (1) replay -> (2) gate -> (3) input codes
-- (not stored) -> (4) claim -> (5) locks, state codes (stored), mutation -> (6) one audit row -> (7) complete.

-- Part 1: audit reason (07 list + the four 12 actions).
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded','credit.adjusted',
                 'role.platform_admin_added','account.platform_admin_created',
                 'role.platform_admin_removed','account.platform_admin_pin_reset') or reason is not null);

-- Part 2: private helper. True iff p_actor holds an active platform_admin row and has no pending PIN change.
-- Volatile on purpose: called after the class-12 lock, it must read a fresh snapshot.
create function private.platform_admin_actor_live(p_actor uuid) returns boolean
language sql volatile security definer set search_path = '' as $$
  select exists (select 1 from public.role_assignments ra
                  where ra.user_id = p_actor and ra.role = 'platform_admin' and ra.revoked_at is null)
         and not private.user_pin_pending(p_actor)
$$;
revoke execute on function private.platform_admin_actor_live(uuid) from public, anon, authenticated;
grant execute on function private.platform_admin_actor_live(uuid) to service_role;

-- Part 3: read-only pre-check for platform_admin.add (console-admin calls it before creating a GoTrue user).
-- 'ok' | 'invalid_request' (null actor) | 'pin_change_required' | 'forbidden' (not a platform admin) |
-- 'platform_admin_cap' (3 or more active; advisory here, decided again under the lock in admin_add_platform_admin).
create function public.admin_check_platform_admin_add(p_actor uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_gate text;
begin
  if p_actor is null then
    return 'invalid_request';
  end if;
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return v_gate;
  end if;
  if v_gate <> 'platform_admin' then
    return 'forbidden';
  end if;
  if (select count(*) from public.role_assignments ra
       where ra.role = 'platform_admin' and ra.revoked_at is null) >= 3 then
    return 'platform_admin_cap';
  end if;
  return 'ok';
end;
$$;
revoke execute on function public.admin_check_platform_admin_add(uuid) from public, anon, authenticated;
grant execute on function public.admin_check_platform_admin_add(uuid) to service_role;

-- Part 4: platform_admin.add. Before the claim (not stored): invalid_request, pin_change_required, forbidden,
-- reason_required, invalid_phone. After the claim, under the phone lock and class 12 (stored): forbidden (actor no
-- longer a live platform admin), platform_admin_cap, already_platform_admin, invalid_name / invalid_request (new
-- phone only). Existing phone -> attach (name, hash and p_new_user_id ignored); new phone -> profile + auth_pins
-- (temporary hash, must_change_pin) + role. Name and phone never enter the audit row.
create function public.admin_add_platform_admin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                p_reason text, p_display_name text, p_phone_e164 text,
                                                p_new_user_id uuid, p_temp_pin_hash text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_code text;
  v_user uuid;
  v_existing boolean;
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

  -- (2) gate (the pre-check's cap answer is not decisive here: decided under the lock below)
  v_code := public.admin_check_platform_admin_add(p_actor);
  if v_code in ('invalid_request', 'pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  -- (3) input codes
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if p_phone_e164 is null or p_phone_e164 !~ '^\+91[6-9][0-9]{9}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_phone');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform_admin.add', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks, state-dependent codes, mutation
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_phone_e164));
  perform pg_catalog.pg_advisory_xact_lock(12, 0);

  select p.id into v_user from public.profiles p where p.phone_e164 = p_phone_e164;
  v_existing := found;

  if not private.platform_admin_actor_live(p_actor) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  elsif (select count(*) from public.role_assignments ra
          where ra.role = 'platform_admin' and ra.revoked_at is null) >= 3 then
    v_resp := jsonb_build_object('ok', false, 'code', 'platform_admin_cap');
  elsif v_existing then
    if exists (select 1 from public.role_assignments ra
                where ra.user_id = v_user and ra.role = 'platform_admin' and ra.revoked_at is null) then
      v_resp := jsonb_build_object('ok', false, 'code', 'already_platform_admin');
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

  -- role_assignments_one_active_platform is the backstop; under class 12 the check above already decided it, so a
  -- unique violation here is a bug and raises (rollback, 500).
  insert into public.role_assignments (user_id, role, center_id, created_by)
  values (v_user, 'platform_admin', null, p_actor)
  returning id into v_assignment;

  -- (6) audit
  if v_existing then
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, 'platform_admin', 'role.platform_admin_added', 'role_assignment', v_assignment, null,
            p_reason, null,
            jsonb_build_object('user_id', v_user, 'role', 'platform_admin', 'center_id', null,
                               'existing_account', true),
            p_request_id);
  else
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, 'platform_admin', 'account.platform_admin_created', 'account', v_user, null,
            p_reason, null,
            jsonb_build_object('user_id', v_user, 'role', 'platform_admin', 'center_id', null,
                               'must_change_pin', true),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', v_user, 'assignmentId', v_assignment,
                               'existingAccount', v_existing);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)
  to service_role;

-- Part 5: platform_admin.remove. Before the claim (not stored): invalid_request, pin_change_required, forbidden,
-- reason_required. After the claim, under class 12 and the target row lock (stored): forbidden (actor no longer a
-- live platform admin), not_found (unknown id or not a platform_admin row), cannot_remove_self, already_removed,
-- last_platform_admin (backstop). The row is kept: revoked_at, revoked_by.
create function public.admin_remove_platform_admin(p_actor uuid, p_request_id uuid, p_request_hash text,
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

  -- (2) gate, (3) input codes
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_assignment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform_admin.remove', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) class 12, actor re-check, target lock, state codes, mutation
  perform pg_catalog.pg_advisory_xact_lock(12, 0);
  if not private.platform_admin_actor_live(p_actor) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  else
    select * into v_row from public.role_assignments ra where ra.id = p_assignment_id for update;
    if not found or v_row.role <> 'platform_admin' then
      v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
    elsif v_row.user_id = p_actor then
      v_resp := jsonb_build_object('ok', false, 'code', 'cannot_remove_self');
    elsif v_row.revoked_at is not null then
      v_resp := jsonb_build_object('ok', false, 'code', 'already_removed');
    elsif (select count(*) from public.role_assignments ra
            where ra.role = 'platform_admin' and ra.revoked_at is null) <= 1 then
      v_resp := jsonb_build_object('ok', false, 'code', 'last_platform_admin');
    end if;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  update public.role_assignments set revoked_at = pg_catalog.now(), revoked_by = p_actor where id = p_assignment_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, 'platform_admin', 'role.platform_admin_removed', 'role_assignment', p_assignment_id, null,
          p_reason,
          jsonb_build_object('user_id', v_row.user_id, 'role', 'platform_admin', 'center_id', null,
                             'revoked', false),
          '{"revoked": true}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'assignmentId', p_assignment_id, 'userId', v_row.user_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_remove_platform_admin(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_remove_platform_admin(uuid, uuid, text, uuid, text) to service_role;

-- Part 6: platform_admin.reset_pin. Before the claim (not stored): invalid_request (null user, malformed hash),
-- pin_change_required, forbidden, cannot_reset_self, reason_required. After the claim, under class 12 (stored):
-- forbidden (actor no longer a live platform admin), not_found (target holds no active platform_admin row).
-- Effect as admin_reset_pin (D-33/D-34): temporary hash, must_change_pin, lockout cleared, sessions deleted.
create function public.admin_reset_platform_admin_pin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                      p_user_id uuid, p_temp_pin_hash text, p_reason text)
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

  -- (2) gate, (3) input codes
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'cannot_reset_self');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if p_temp_pin_hash is null or p_temp_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform_admin.reset_pin', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) class 12, actor re-check, target lock, mutation
  perform pg_catalog.pg_advisory_xact_lock(12, 0);
  if not private.platform_admin_actor_live(p_actor) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  else
    perform 1 from public.role_assignments ra
     where ra.user_id = p_user_id and ra.role = 'platform_admin' and ra.revoked_at is null
       for share;
    if not found then
      v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
    end if;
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
  values (p_actor, 'platform_admin', 'account.platform_admin_pin_reset', 'account', p_user_id, null, p_reason,
          jsonb_build_object('must_change_pin', coalesce(v_must, false), 'locked', coalesce(v_locked, false)),
          '{"must_change_pin": true, "locked": false}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', p_user_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text) to service_role;
