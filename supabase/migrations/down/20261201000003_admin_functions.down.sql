-- Rollback for M3 20261201000003_admin_functions (dev/staging only; never prod). Run after 04.down, before 02.down.
-- Drops every M3 function (no data is stored by M3 itself).
drop function if exists public.admin_set_center_active(uuid, uuid, text, uuid, boolean, text);
drop function if exists public.admin_create_center(uuid, uuid, text, text, text, text, text);
drop function if exists public.idempotent_response(uuid, uuid, text);
drop function if exists private.actor_gate(uuid);
drop function if exists private.idem_complete(uuid, uuid, jsonb);
drop function if exists private.idem_claim(uuid, uuid, text, text);
