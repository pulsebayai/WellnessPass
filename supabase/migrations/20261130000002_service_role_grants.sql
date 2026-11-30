-- 0002 explicit grants for service_role (hosted projects do not add them by default).
grant select, insert, update, delete on public.profiles to service_role;
grant select, insert, update, delete on public.auth_pins to service_role;
grant select, insert, update, delete on public.auth_rate_limits to service_role;
grant execute on function public.hit_rate_limit(text, int) to service_role;
grant usage on type public.app_role to service_role;
