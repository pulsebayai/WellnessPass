-- 0003 (review B1, B2, C12): atomic PIN attempt accounting, rate-limit pruning, no anon grant on profiles.

-- Records one PIN attempt under a row lock so concurrent requests cannot exceed the attempt limit.
-- p_ok = result of the bcrypt comparison done by pin-login. Returns 'ok' | 'invalid' | 'locked'.
create function public.pin_attempt(p_user_id uuid, p_ok boolean)
returns table (result text, retry_after_min int)
language plpgsql security definer set search_path = public as $$
declare
  r public.auth_pins%rowtype;
  failed int;
begin
  select * into r from public.auth_pins where user_id = p_user_id for update;
  if not found then
    return query select 'invalid'::text, null::int;
    return;
  end if;
  if r.locked_until is not null and r.locked_until > now() then
    return query select 'locked'::text, ceil(extract(epoch from (r.locked_until - now())) / 60)::int;
    return;
  end if;
  if p_ok then
    update public.auth_pins set failed_attempts = 0, locked_until = null, updated_at = now() where user_id = p_user_id;
    return query select 'ok'::text, null::int;
    return;
  end if;
  failed := case when r.locked_until is not null then 1 else r.failed_attempts + 1 end; -- expired lock: start over
  update public.auth_pins
     set failed_attempts = failed,
         locked_until = case when failed >= 5 then now() + interval '15 minutes' else null end,
         updated_at = now()
   where user_id = p_user_id;
  return query select 'invalid'::text, null::int;
end;
$$;
revoke execute on function public.pin_attempt(uuid, boolean) from public, anon, authenticated;
grant execute on function public.pin_attempt(uuid, boolean) to service_role;

-- Prune stale rate-limit buckets (about 1% of calls) so the table stays small.
create or replace function public.hit_rate_limit(p_key text, p_window_seconds int)
returns int language plpgsql security definer set search_path = public as $$
declare c int;
begin
  if random() < 0.01 then
    delete from public.auth_rate_limits where window_start < now() - interval '1 day';
  end if;
  insert into public.auth_rate_limits as r (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    count = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning count into c;
  return c;
end;
$$;
revoke execute on function public.hit_rate_limit(text, int) from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text, int) to service_role;

revoke select on public.profiles from anon;
