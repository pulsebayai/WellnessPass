-- Rollback for M1 20261206000001_visits_orders (dev/staging only; never prod: not promoted). Run after
-- 20261206000002.down. Spec: Data model → Down scripts.
-- Grown per step (I-5 as amended 6 Dec): A4 part (ledger restores) then A3 part (types, tables, row triggers).
-- A5 prepends the views.
-- WARNING: dropping these tables DESTROYS VISITS, ORDERS AND MENUS. The append-only guards fire on
-- DELETE/TRUNCATE, not on DROP. private.history_immutable() belongs to 03 and stays.
-- A4 part: 03 reserved-types rule restored verbatim (from 20261204000001); one-debit index, visit FK, 03 shape,
-- visit_id dropped. DEBIT ROWS STAY in the ledger (append-only; valid under the 03 shape; balances unchanged).
create or replace function private.credit_ledger_reserved_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.entry_type in ('debit', 'refund') then
    raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated;
drop index public.credit_ledger_one_debit_per_visit;
alter table public.credit_ledger drop constraint credit_ledger_visit_fk;
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null
  when 'debit' then quantity < 0
  when 'refund' then quantity > 0 end);
alter table public.credit_ledger drop column visit_id;

-- A3 part:
drop table public.orders;
drop table public.visits;
drop table public.menu_items;
drop function private.orders_before_update();
drop function private.orders_before_insert();
drop function private.visits_check_complete();
drop function private.visits_before_update();
drop function private.menu_items_before_update();
drop type public.visit_status;
drop type public.order_state;
drop type public.order_kind;
drop type public.menu_item_kind;
