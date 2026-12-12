-- 07-M2 credit adjustment (feature 07-admin-override-guest, schema lock held by 07). Spec: Data model → M2; D-63.
-- Grown in place across A2–A4 (plan P-1, architect A-R3: never `db push`ed to a persistent DB before merge; the parts
-- present always follow the spec part order 1–9).
-- Parts 1–5 (step A2): credit_ledger_shape with an adjustment branch (coalesce fail closed); unique index
-- credit_ledger_one_credit_back_per_visit (one refund or adjustment per visit); audit_reason_required + credit.adjusted;
-- credit_ledger_reserved_types adjustment branch (create or replace); new private.credit_ledger_adjustment_complete
-- behind the deferred constraint trigger credit_ledger_adjustment_complete (AC-7).
-- No adjustment row and no credit.adjusted audit row exists yet (05 refused the value), so every existing row
-- satisfies the new constraints. No sequences (A-37: nothing to revoke). No grant change.

-- Part 1: shape (05 form verbatim + the adjustment branch; fail closed stays).
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (coalesce(case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0
  when 'refund' then quantity = 1 and visit_id is not null and subscription_id is null and voids_entry_id is null and order_ref is null
  when 'adjustment' then quantity between -100 and 100 and subscription_id is null and voids_entry_id is null and order_ref is null
                         and (visit_id is null or quantity = 1) end, false));

-- Part 2: index (O-2 (b)). credit_ledger_one_refund_per_visit (05) stays.
create unique index credit_ledger_one_credit_back_per_visit on public.credit_ledger (visit_id)
  where entry_type in ('refund', 'adjustment');

-- Part 3: audit reason (05 list + credit.adjusted).
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded','credit.adjusted') or reason is not null);

-- Part 4: create or replace: the trigger credit_ledger_reserved_types is unchanged and still fires after
-- credit_ledger_before_insert by name (N1), so the 03 lock / void / non-negative rules run first.
-- The 05 body verbatim (from 20261210000001) with the 07 adjustment block appended before `return new;`.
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
  -- 07 (D-63): adjustment at an active center only; a visit link only as +1 for a completed or cancelled visit of
  -- the same membership that has its own −1 debit. The membership status is not checked (paused allowed, O-1).
  if new.entry_type = 'adjustment' then
    if not exists (select 1 from public.centers c where c.id = new.center_id and c.is_active)
       or (new.visit_id is not null and (
             new.quantity <> 1
             or not exists (
               select 1 from public.visits v
                where v.id = new.visit_id
                  and v.membership_id = new.membership_id
                  and v.status in ('completed', 'cancelled')
                  and exists (select 1 from public.credit_ledger d
                               where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = v.id
                                 and d.membership_id = new.membership_id)))) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated, service_role;

-- Part 5: deferred adjustment check (D-55 pattern; index-keyed audit lookup as 05 D-11). Checked at commit for every
-- adjustment: a credit_ledger_notes row with a reason by a center admin or platform admin who is not the member, and
-- a credit.adjusted audit row naming the entry.
create function private.credit_ledger_adjustment_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not (exists (select 1 from public.credit_ledger_notes n
                   where n.entry_id = new.id
                     and n.reason is not null
                     and n.actor_role in ('center_admin', 'platform_admin')
                     and n.actor_id <> new.user_id)
          and exists (select 1 from public.audit_events a
                       where a.object_type = 'ledger_entry' and a.object_id = new.id
                         and a.action = 'credit.adjusted')) then
    raise exception 'credit_ledger: adjustment needs a reason, an admin actor and an audit row' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.credit_ledger_adjustment_complete() from public, anon, authenticated, service_role;

create constraint trigger credit_ledger_adjustment_complete after insert on public.credit_ledger
  deferrable initially deferred
  for each row when (new.entry_type = 'adjustment') execute function private.credit_ledger_adjustment_complete();
