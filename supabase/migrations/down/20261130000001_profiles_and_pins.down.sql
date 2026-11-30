-- Rollback for 0001 (dev/staging only; never prod)
drop function if exists public.hit_rate_limit(text, int);
drop table if exists public.auth_rate_limits;
drop table if exists public.auth_pins;
drop table if exists public.profiles;
drop type if exists public.app_role;
