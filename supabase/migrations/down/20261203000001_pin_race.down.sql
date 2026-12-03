-- Rollback for 20261203000001_pin_race (dev/staging only; never prod). Reopens the PIN reset races (A-45) and the
-- old-token tail (A-46).
drop function public.pin_still_current(uuid, text[]);
drop function public.complete_pin_change_checked(uuid, text, text);

-- M3 (20261201000003) complete_pin_change, verbatim.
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

-- M1 (20261201000001) helpers, verbatim.
create or replace function private.pin_change_pending() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_pin_pending((select auth.uid()))
$$;
revoke execute on function private.pin_change_pending() from public, anon, authenticated;
grant execute on function private.pin_change_pending() to authenticated, service_role;

create or replace function private.my_center_ids(p_roles public.staff_role[] default '{staff,center_admin}')
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select private.user_center_ids((select auth.uid()), p_roles)
$$;
revoke execute on function private.my_center_ids(public.staff_role[]) from public, anon, authenticated;
grant execute on function private.my_center_ids(public.staff_role[]) to authenticated, service_role;

create or replace function private.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_is_platform_admin((select auth.uid()))
$$;
revoke execute on function private.is_platform_admin() from public, anon, authenticated;
grant execute on function private.is_platform_admin() to authenticated, service_role;

drop function private.session_live();
