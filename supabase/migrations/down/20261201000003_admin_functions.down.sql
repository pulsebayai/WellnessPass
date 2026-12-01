-- Rollback for M3 20261201000003_admin_functions (dev/staging only; never prod). Run after 04.down, before 02.down.
-- Drops every M3 function (no data is stored by M3 itself).
drop function if exists public.complete_pin_change(uuid, text);
drop function if exists public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text);
drop function if exists public.admin_remove_role(uuid, uuid, text, uuid, text);
drop function if exists public.admin_create_or_attach(uuid, uuid, text, uuid, public.staff_role, text, text, uuid, text);
drop function if exists public.admin_check_assign(uuid, uuid, public.staff_role);
drop function if exists public.admin_set_center_active(uuid, uuid, text, uuid, boolean, text);
drop function if exists public.admin_create_center(uuid, uuid, text, text, text, text, text);
drop function if exists public.idempotent_response(uuid, uuid, text);
drop function if exists private.actor_gate(uuid);
drop function if exists private.idem_complete(uuid, uuid, jsonb);
drop function if exists private.idem_claim(uuid, uuid, text, text);
