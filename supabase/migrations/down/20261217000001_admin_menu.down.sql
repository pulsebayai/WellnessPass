-- Rollback for 08-B M 1701 (dev/staging only; never prod). Items and menu.* audit rows written through these
-- functions stay (menu_items is never deleted, D-38; audit is append-only); after the down, menus change only
-- through ops_upsert_menu_item (tooling). Idempotency keys with action menu.* expire by the 7-day prune.
drop function public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[]);
drop function public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean);
drop function public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text);
drop function public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text);
drop function private.menu_center_check(uuid, text, uuid);
drop function private.menu_label(text);
