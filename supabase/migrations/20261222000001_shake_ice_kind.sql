-- 10-M1: menu item kind 'shake_ice' (10 spec, intent Q-1 (a), owner 22 Dec 2026). Own file: the value must be committed
-- before M2 uses it (trigger and function bodies). No data, no grant change (USAGE on the type is unchanged).
-- `if not exists`: the M1 down cannot drop the value, so 02_app_role.test.sh (downs, then `supabase migration up`)
-- re-applies this file over a type that still holds 'shake_ice' (07-M1 A-R1 precedent).
alter type public.menu_item_kind add value if not exists 'shake_ice';
