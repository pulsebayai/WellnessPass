-- Rollback for M1 20261206000001_visits_orders (dev/staging only; never prod: not promoted). Run after
-- 20261206000002.down. Spec: Data model → Down scripts.
-- Grown per step (I-5 as amended 6 Dec): this is the A3 part (types, tables, row triggers). A4 prepends the
-- ledger restores, A5 the views.
-- WARNING: dropping these tables DESTROYS VISITS, ORDERS AND MENUS. The append-only guards fire on
-- DELETE/TRUNCATE, not on DROP. private.history_immutable() belongs to 03 and stays.
drop table public.orders;
drop table public.visits;
drop table public.menu_items;
drop function private.orders_before_update();
drop function private.orders_before_insert();
drop function private.visits_before_update();
drop function private.menu_items_before_update();
drop type public.visit_status;
drop type public.order_state;
drop type public.order_kind;
drop type public.menu_item_kind;
