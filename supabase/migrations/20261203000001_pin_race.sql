-- 02 A-45 / D-33 (PIN reset races) and A-46 / D-34 (revoked sessions). Two service-role functions, one private
-- helper, three caller-scoped helpers redefined with unchanged signatures and grants; no table, column, policy, index
-- or sequence change, so there is no table or sequence grant to restate (A-37/D-14 apply to nothing new).
-- pin-change's compare-and-swap: store the new PIN only if the stored hash is still the one the caller verified.
create function public.complete_pin_change_checked(p_user_id uuid, p_expected_hash text, p_new_pin_hash text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_must boolean;
begin
  if p_user_id is null or p_expected_hash is null or p_new_pin_hash is null
     or p_new_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    raise exception 'complete_pin_change_checked: invalid request' using errcode = '22023';
  end if;

  update public.auth_pins
     set pin_hash = p_new_pin_hash, must_change_pin = false, failed_attempts = 0, locked_until = null,
         updated_at = pg_catalog.now()
   where user_id = p_user_id and must_change_pin and pin_hash = p_expected_hash;
  if not found then
    select ap.must_change_pin into v_must from public.auth_pins ap where ap.user_id = p_user_id;
    if coalesce(v_must, false) then
      return 'stale';         -- pending, but a reset replaced the hash the caller verified
    end if;
    return 'not_required';    -- no row, or no change pending (a concurrent change won)
  end if;

  delete from auth.sessions where user_id = p_user_id;   -- sessions minted while pending (A-44 (a))

  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_user_id, 'self', 'account.pin_changed', 'account', p_user_id, null, null,
          '{"must_change_pin": true}'::jsonb, '{"must_change_pin": false}'::jsonb, null);
  return 'ok';
end;
$$;
revoke execute on function public.complete_pin_change_checked(uuid, text, text) from public, anon, authenticated;
grant execute on function public.complete_pin_change_checked(uuid, text, text) to service_role;

-- Post-mint re-check: true only if no change is pending and the stored hash is one the caller verified or wrote.
-- FOR SHARE waits for an uncommitted admin_reset_pin (which holds FOR UPDATE on the row), so the answer reflects it.
-- Volatile (row lock); called by pin-login and pin-change after mintSession.
create function public.pin_still_current(p_user_id uuid, p_hashes text[])
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_hash text;
  v_must boolean;
begin
  if p_user_id is null or p_hashes is null or pg_catalog.cardinality(p_hashes) = 0 then
    return false;
  end if;
  select ap.pin_hash, ap.must_change_pin into v_hash, v_must
    from public.auth_pins ap where ap.user_id = p_user_id
     for share;
  if not found then
    return false;
  end if;
  return not v_must and v_hash = any (p_hashes);
end;
$$;
revoke execute on function public.pin_still_current(uuid, text[]) from public, anon, authenticated;
grant execute on function public.pin_still_current(uuid, text[]) to service_role;

-- A-46 / D-34: an access token is honoured only while its Auth session exists. Called only from the definer
-- helpers below (which run as postgres), so authenticated gets no EXECUTE (D-24 set unchanged).
create function private.session_live() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.sessions s
     where s.user_id = (select auth.uid())
       and s.id = (select case when (auth.jwt() ->> 'session_id')
                                    ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               then (auth.jwt() ->> 'session_id')::uuid end))
$$;
revoke execute on function private.session_live() from public, anon, authenticated;
grant execute on function private.session_live() to service_role;

-- true = the caller's own-row reads are gated: PIN change pending, or the token's session is gone.
create or replace function private.pin_change_pending() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_pin_pending((select auth.uid())) or not (select private.session_live())
$$;

create or replace function private.my_center_ids(p_roles public.staff_role[] default '{staff,center_admin}')
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.id
    from private.user_center_ids((select auth.uid()), p_roles) as c(id)
   where (select private.session_live())
$$;

create or replace function private.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_is_platform_admin((select auth.uid())) and (select private.session_live())
$$;
-- Grants of the three redefined helpers are kept by create or replace; restated for clarity (D-24):
revoke execute on function private.pin_change_pending() from public, anon;
revoke execute on function private.my_center_ids(public.staff_role[]) from public, anon;
revoke execute on function private.is_platform_admin() from public, anon;
grant execute on function private.pin_change_pending() to authenticated, service_role;
grant execute on function private.my_center_ids(public.staff_role[]) to authenticated, service_role;
grant execute on function private.is_platform_admin() to authenticated, service_role;

-- Option A (owner 3 Dec): the unchecked M3 function goes.
drop function public.complete_pin_change(uuid, text);
