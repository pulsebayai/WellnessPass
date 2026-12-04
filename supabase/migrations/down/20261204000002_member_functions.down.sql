-- Rollback for M2 20261204000002_member_functions (dev/staging only; never prod). Run before 20261204000001.down.
-- Part 2 (step A6 objects): the 3 ledger functions.
drop function if exists public.admin_void_entry(uuid, uuid, text, uuid, text);
drop function if exists public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text);
drop function if exists public.admin_record_grant(uuid, uuid, text, uuid, integer, text);
-- Part 1 (step A5 objects): the 4 member functions.
drop function if exists public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text);
drop function if exists public.admin_update_member_name(uuid, uuid, text, uuid, text);
drop function if exists public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text);
drop function if exists public.admin_check_member(uuid, uuid);
