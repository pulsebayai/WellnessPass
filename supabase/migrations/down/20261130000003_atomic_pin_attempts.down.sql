-- Rollback for 0003 (dev/staging only)
drop function if exists public.pin_attempt(uuid, boolean);
grant select on public.profiles to anon;
