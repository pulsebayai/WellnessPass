-- Rollback for M2 20261204000002_member_functions (dev/staging only; never prod). Run before 20261204000001.down.
-- Part 3 (step A7): restore the 02 admin_reset_pin verbatim (20261201000003_admin_functions.sql l.531–623)
-- with its revoke/grant.
create or replace function public.admin_reset_pin(p_actor uuid, p_request_id uuid, p_request_hash text,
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
-- Part 2 (step A6 objects): the 3 ledger functions.
drop function if exists public.admin_void_entry(uuid, uuid, text, uuid, text);
drop function if exists public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text);
drop function if exists public.admin_record_grant(uuid, uuid, text, uuid, integer, text);
-- Part 1 (step A5 objects): the 4 member functions.
drop function if exists public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text);
drop function if exists public.admin_update_member_name(uuid, uuid, text, uuid, text);
drop function if exists public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text);
drop function if exists public.admin_check_member(uuid, uuid);
