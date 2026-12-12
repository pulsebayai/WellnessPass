-- Rollback for 06-M1 20261211000002_tv_anon_read (dev/staging only; never prod). Restores the 05 ACL of
-- public.tv_board (service_role only) and drops public.tv_settings. No data involved, so this down is safe at any
-- time (05 F1's one-way rule concerns downs that drop columns holding data). Effect on running TVs: every read is
-- refused, so boards show "Reconnecting…" (fail closed).
drop function public.tv_settings();
revoke execute on function public.tv_board(text) from public, anon, authenticated;
grant execute on function public.tv_board(text) to service_role;
