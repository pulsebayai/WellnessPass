-- Rollback for M1 20261204000001_memberships_ledger (dev/staging only; never prod). Run after 20261204000002.down.
-- WARNING: dropping these tables DESTROYS MEMBERSHIPS AND WALLET HISTORY. The append-only guards fire on
-- DELETE/TRUNCATE, not on DROP.
-- Part 2 (step A4 objects) first: views, policies (incl. centers_select_member, auth_pins_select_members on 02
-- tables), helpers after the policies that use them; then the 02 audit_reason_required (4 actions; 03 audit rows
-- still satisfy it).
drop view if exists public.member_reset_permission;
drop view if exists public.ledger_history;
drop view if exists public.my_memberships;
drop view if exists public.member_roster;
drop policy if exists centers_select_member on public.centers;
drop policy if exists auth_pins_select_members on public.auth_pins;
drop policy if exists center_memberships_select on public.center_memberships;
drop policy if exists credit_ledger_select on public.credit_ledger;
drop policy if exists subscriptions_select on public.subscriptions;
drop policy if exists credit_ledger_notes_select on public.credit_ledger_notes;
drop policy if exists membership_status_changes_select on public.membership_status_changes;
drop function if exists private.can_reset_pin(uuid, uuid);
drop function if exists private.reset_pin_decision(uuid, uuid, uuid);
drop function if exists private.my_member_center_ids();
alter table public.audit_events
  drop constraint audit_reason_required,
  add constraint audit_reason_required check (
    action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset') or reason is not null);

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
