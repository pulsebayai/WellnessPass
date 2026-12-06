-- Rollback for M2 20261206000002_checkin_functions (dev/staging only; never prod). Run before
-- 20261206000001_visits_orders.down. Spec "Down scripts" restricted to the objects that exist (I-5 amended):
-- A6 part (ops_upsert_menu_item, service_day); A7 adds member_check_in (full spec text).
drop function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer);
drop function public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean);
drop function private.service_day(text, timestamptz);
