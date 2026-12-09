-- M2 queue functions (feature 05-staff-queue, schema lock held by 05). Spec: Data model → M2 functions; API.
-- Grown in place across A7–A11 (plan Migrations table; architect N-6: never `db push`ed to a persistent DB before A21).
-- Part 1 (step A7): public.admin_set_platform_settings (AC-19b, AC-21; D-59), called by console-admin action
-- `platform.settings`.
-- Later parts (A8 queue_advance_order / member_complete_tea, A9 close_visit / queue_cancel_visit / queue_refund_visit,
-- A10 day_close_visit / member_check_in lazy close, A11 tv_board) are added at their place in the spec order.
-- Every function: plpgsql, SECURITY DEFINER (owner postgres), search_path '', qualified names. Public: EXECUTE
-- revoked from public, anon, authenticated and granted to service_role only; private: no grant.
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
