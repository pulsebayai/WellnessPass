-- Rollback for 08-B M 1701 (dev/staging only; never prod). Items and menu.* audit rows written through these
-- functions stay (menu_items is never deleted, D-38; audit is append-only); after the down, menus change only
-- through ops_upsert_menu_item (tooling). Idempotency keys with action menu.* expire by the 7-day prune.
drop function private.menu_center_check(uuid, text, uuid);
drop function private.menu_label(text);
