-- 06-M1 TV anon read path (06 spec "Data model changes"; owner O-2 (b), 11 Dec 2026; D-60).
-- The TV's own browser calls two definer functions through PostgREST as anon with the public anon key:
--   public.tv_board(text)   (05 M2, body and signature unchanged): token, kind, state and two times of the current
--                           service day of an active center; 0 rows for an unknown, malformed or inactive slug.
--   public.tv_settings()    (new): the TV poll interval only. anon never reads public.platform_settings.
-- Exception to the "no anon/authenticated EXECUTE on public definers" rule, limited to exactly these two functions
-- (pgTAP 0009 pins the set). No table, sequence (A-37: nothing to revoke) or data change.

-- tv_board: restate the full ACL so the result does not depend on earlier grants.
revoke execute on function public.tv_board(text) from public, authenticated;
grant execute on function public.tv_board(text) to anon, service_role;

-- tv_settings: the TV poll interval (D-59 as amended by D-60). coalesce is defensive only: platform_settings is a
-- guarded single row (05 M1); 2000 = DEFAULT_POLL_INTERVAL_MS. Returns no other setting value.
create function public.tv_settings()
returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.tv_poll_interval_ms from public.platform_settings s), 2000)
$$;
-- Hosted default privileges grant EXECUTE on new public functions to anon and authenticated (D-14): revoke first.
revoke execute on function public.tv_settings() from public, anon, authenticated;
grant execute on function public.tv_settings() to anon, service_role;
