-- 07-M2 credit adjustment (feature 07-admin-override-guest, schema lock held by 07). Spec: Data model → M2; D-63.
-- Grown in place across A2–A4 (plan P-1, architect A-R3: never `db push`ed to a persistent DB before merge; the parts
-- present always follow the spec part order 1–9).
-- Parts 1–5 (step A2): credit_ledger_shape with an adjustment branch (coalesce fail closed); unique index
-- credit_ledger_one_credit_back_per_visit (one refund or adjustment per visit); audit_reason_required + credit.adjusted;
-- credit_ledger_reserved_types adjustment branch (create or replace); new private.credit_ledger_adjustment_complete
-- behind the deferred constraint trigger credit_ledger_adjustment_complete (AC-7).
-- Part 6 (step A3): public.admin_adjust_credits (definer, service_role only) behind console-admin ledger.adjust.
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

-- Part 6: public.admin_adjust_credits (console-admin ledger.adjust; D-22, D-30 explicit centerId, D-41, D-63).
-- Steps (03/05 order): (0) request shape → invalid_request (not stored); (1) replay; (2) actor_gate; (3) before the
-- claim, not stored, in this order: membership (no lock) not found or at another center → not_found; CA not admin of
-- p_center_id → forbidden; PA and center inactive → center_inactive; own membership → forbidden (D-41); quantity
-- null, 0 or outside −100…100 → invalid_quantity; reason (05 JS-trim set) null or not 3–200 → reason_required; with a
-- visit: quantity <> 1 → invalid_quantity, visit unknown or of another membership → invalid_visit; (4) claim
-- 'ledger.adjust'; (5) locks membership FOR UPDATE → center FOR SHARE (the visit is read, stable under the membership
-- lock), stored codes center_inactive, not_refundable {visitStatus}, already_refunded {entryId},
-- would_go_negative {balance}; insert ledger + notes; (6) one credit.adjusted audit row; (7) complete.
create function public.admin_adjust_credits(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                            p_membership_id uuid, p_quantity integer, p_reason text, p_visit_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.center_memberships%rowtype;
  v_active boolean;
  v_reason text;
  v_visit public.visits%rowtype;
  v_existing uuid;
  v_before integer;
  v_entry uuid;
  v_balance integer;
  v_constraint text;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null or p_membership_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) membership (no lock), authZ, D-41, validation (not stored)
  select * into v_row from public.center_memberships m where m.id = p_membership_id;
  if not found or v_row.center_id <> p_center_id then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_gate = 'center_admin'
     and not (p_center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}')))) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_gate = 'platform_admin'
     and not coalesce((select c.is_active from public.centers c where c.id = p_center_id), false) then
    return jsonb_build_object('ok', false, 'code', 'center_inactive');
  end if;
  if v_row.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_quantity is null or p_quantity = 0 or p_quantity not between -100 and 100 then
    return jsonb_build_object('ok', false, 'code', 'invalid_quantity');
  end if;
  v_reason := pg_catalog.btrim(p_reason, E' \t\n\r\u000B\u000C                 　﻿');  -- JS trim() set (spec M2 "Reason trim")
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if p_visit_id is not null then
    if p_quantity <> 1 then
      return jsonb_build_object('ok', false, 'code', 'invalid_quantity');
    end if;
    select * into v_visit from public.visits v where v.id = p_visit_id;
    if not found or v_visit.membership_id is distinct from p_membership_id then
      return jsonb_build_object('ok', false, 'code', 'invalid_visit');
    end if;
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'ledger.adjust', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center), state-dependent codes (stored), mutation
  perform 1 from public.center_memberships m where m.id = p_membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = p_center_id for share;
  select coalesce(sum(e.quantity), 0)::integer into v_before
    from public.credit_ledger e where e.membership_id = p_membership_id;
  if p_visit_id is not null then
    select * into v_visit from public.visits v where v.id = p_visit_id;
    select e.id into v_existing from public.credit_ledger e
     where e.visit_id = p_visit_id and e.entry_type in ('refund', 'adjustment');
  end if;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif p_visit_id is not null and v_visit.status = 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', v_visit.status);
  elsif v_existing is not null then
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
  elsif v_before + p_quantity < 0 then
    v_resp := jsonb_build_object('ok', false, 'code', 'would_go_negative', 'balance', v_before);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  begin
    insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
    values (v_row.id, v_row.user_id, v_row.center_id, 'adjustment', p_quantity, p_visit_id)
    returning id into v_entry;
  exception when unique_violation then
    -- defensive (unreachable under the membership lock)
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'credit_ledger_one_credit_back_per_visit' then
      raise;
    end if;
    select e.id into v_existing from public.credit_ledger e
     where e.visit_id = p_visit_id and e.entry_type in ('refund', 'adjustment');
    if v_existing is null then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  values (v_entry, v_row.user_id, v_row.center_id, v_reason, p_actor, v_gate, p_request_id);
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = p_membership_id;

  -- (6) audit: one credit.adjusted row naming the entry (no name, phone or PIN, D-23)
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
  values (p_actor, v_gate, 'credit.adjusted', 'ledger_entry', v_entry, v_row.center_id, v_reason,
          jsonb_build_object('balance', v_before),
          jsonb_build_object('membership_id', v_row.id, 'entry_type', 'adjustment', 'quantity', p_quantity,
                             'visit_id', p_visit_id, 'token_no', v_visit.token_no, 'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'entryId', v_entry, 'balance', v_balance, 'visitId', p_visit_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)
  from public, anon, authenticated;
grant execute on function public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid) to service_role;
