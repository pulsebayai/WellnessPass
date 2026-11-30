-- Rollback for 0002 (dev/staging only)
revoke all on public.profiles, public.auth_pins, public.auth_rate_limits from service_role;
revoke execute on function public.hit_rate_limit(text, int) from service_role;
