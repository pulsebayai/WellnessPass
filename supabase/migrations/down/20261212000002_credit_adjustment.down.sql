-- Rollback for 07-M2 20261212000002_credit_adjustment (dev/staging only; never prod: not promoted). Run after
-- 20261212000003.down, before 20261212000001.down. Spec: Data model → Down scripts. One-way once an environment holds
-- 07 data (05 F1): fix forward instead.
-- Grown per step (architect A-R3 (a)): this file keeps the spec's down order at every pass; later passes insert their
-- statements above the earlier ones (A4 restores, then A3's drop function, then A2's part).
-- A3 part: public.admin_adjust_credits dropped.
-- A2 part: the constraint trigger credit_ledger_adjustment_complete and its function dropped;
-- credit_ledger_reserved_types restored verbatim (from 20261210000001); index credit_ledger_one_credit_back_per_visit
-- dropped; audit_reason_required restored to the 05 form; credit_ledger_shape re-added in the 05 form `not valid`.
-- Adjustment rows and credit.adjusted audit rows stay (append-only, D-38); they carry a reason, so the 05 audit form
-- holds; the 05 shape's coalesce(…, false) refuses every new adjustment (AC-16).

-- function (A3):
drop function public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid);

-- trigger:
drop trigger credit_ledger_adjustment_complete on public.credit_ledger;
drop function private.credit_ledger_adjustment_complete();

-- trigger function (05 verbatim from 20261210000001):
create or replace function private.credit_ledger_reserved_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.entry_type = 'refund' then
    if new.visit_id is null
       or new.quantity <> 1
       or not exists (
         select 1
           from public.visits v
           join public.centers c on c.id = v.center_id
          where v.id = new.visit_id
            and v.membership_id = new.membership_id
            and v.status = 'cancelled'
            and exists (select 1 from public.orders o
                         where o.visit_id = v.id and o.kind = 'shake' and o.state = 'cancelled')
            and exists (select 1 from public.credit_ledger d
                         where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = v.id
                           and d.membership_id = new.membership_id)
            and c.is_active) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
  end if;
  if new.entry_type = 'debit' then
    if new.visit_id is null
       or new.quantity <> -1
       or not exists (
         select 1
           from public.visits v
           join public.center_memberships m on m.id = v.membership_id
           join public.centers c on c.id = v.center_id
          where v.id = new.visit_id
            and v.membership_id = new.membership_id
            and v.status = 'active'
            and v.accepted_at = pg_catalog.now()
            and m.status = 'active'
            and c.is_active) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated, service_role;

-- ledger (adjustment rows stay):
drop index public.credit_ledger_one_credit_back_per_visit;

-- audit (05 form verbatim from 20261210000001; credit.adjusted rows stay and carry a reason):
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded') or reason is not null);

-- shape (05 form verbatim from 20261210000001, `not valid`: existing adjustment rows fail it, new ones are refused):
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (coalesce(case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0
  when 'refund' then quantity = 1 and visit_id is not null and subscription_id is null and voids_entry_id is null and order_ref is null end, false)) not valid;
