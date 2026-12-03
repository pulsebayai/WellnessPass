-- Rollback for M1 20261204000001_memberships_ledger (dev/staging only; never prod). Run after 20261204000002.down.
-- WARNING: dropping these tables DESTROYS MEMBERSHIPS AND WALLET HISTORY. The append-only guards fire on
-- DELETE/TRUNCATE, not on DROP.
-- Part 1 (step A3 objects): tables, trigger functions, types, profiles_id_phone_key.
drop table if exists public.credit_ledger_notes;
drop table if exists public.credit_ledger;
drop table if exists public.membership_status_changes;
drop table if exists public.subscriptions;
drop table if exists public.center_memberships;
drop function if exists private.credit_ledger_before_insert();
drop function if exists private.credit_ledger_reserved_types();
drop function if exists private.subscriptions_before_update();
drop function if exists private.center_memberships_before_update();
drop function if exists private.history_immutable();
drop type if exists public.ledger_entry_type;
drop type if exists public.membership_status;
alter table public.profiles drop constraint if exists profiles_id_phone_key;
