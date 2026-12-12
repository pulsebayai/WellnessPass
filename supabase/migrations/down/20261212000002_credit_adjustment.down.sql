-- Rollback for 07-M2 20261212000002_credit_adjustment (dev/staging only; never prod: not promoted). Run after
-- 20261212000003.down, before 20261212000001.down. Spec: Data model → Down scripts. One-way once an environment holds
-- 07 data (05 F1): fix forward instead.
-- Grown per step (architect A-R3 (a)): this file keeps the spec's down order at every pass; later passes insert their
-- statements above the earlier ones (A4 restores, then A3's drop function, then A2's part).
-- A4 part: my_visits, queue_visit_extras, visit_refunded and queue_refund_visit restored verbatim from 05;
-- ledger_history dropped and recreated in the 04 form (20261206000001) with its grants.
-- A3 part: public.admin_adjust_credits dropped.
-- A2 part: the constraint trigger credit_ledger_adjustment_complete and its function dropped;
-- credit_ledger_reserved_types restored verbatim (from 20261210000001); index credit_ledger_one_credit_back_per_visit
-- dropped; audit_reason_required restored to the 05 form; credit_ledger_shape re-added in the 05 form `not valid`.
-- Adjustment rows and credit.adjusted audit rows stay (append-only, D-38); they carry a reason, so the 05 audit form
-- holds; the 05 shape's coalesce(…, false) refuses every new adjustment (AC-16).

-- restores (A4), 05 verbatim with grants and security_invoker:
-- my_visits (from 20261210000001):
create or replace view public.my_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, c.name as center_name, v.token_no, v.service_day, v.status, v.accepted_at,
       t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       s.state as shake_state, s.item_label as shake_label,
       v.end_reason, v.ended_at,
       (v.service_day = (pg_catalog.now() at time zone c.timezone)::date) as is_current_day,
       exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'refund') as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.user_id = (select auth.uid());
revoke all on public.my_visits from anon, authenticated, service_role;
grant select on public.my_visits to authenticated, service_role;

-- queue_visit_extras (05-M4, from 20261211000001):
create or replace function private.queue_visit_extras(p_unserved boolean)
returns table (visit_id uuid, member_name text, refunded boolean)
language sql stable security definer set search_path = '' rows 200 as $$
  select v.id, m.display_name,
         exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'refund')
    from public.visits v
    join public.centers c on c.id = v.center_id
    join public.center_memberships m on m.id = v.membership_id
   where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
     and case when p_unserved
              then v.status = 'cancelled' and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7
              else v.service_day = (pg_catalog.now() at time zone c.timezone)::date end
$$;
revoke execute on function private.queue_visit_extras(boolean) from public, anon, authenticated;
grant execute on function private.queue_visit_extras(boolean) to authenticated, service_role;

-- visit_refunded (from 20261210000001):
create or replace function private.visit_refunded(p_visit_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.credit_ledger e join public.visits v on v.id = e.visit_id
                  where e.visit_id = p_visit_id and e.entry_type = 'refund'
                    and v.center_id in (select private.my_center_ids('{staff,center_admin}')))
$$;
revoke execute on function private.visit_refunded(uuid) from public, anon, authenticated;
grant execute on function private.visit_refunded(uuid) to authenticated, service_role;

-- queue_refund_visit (from 20261210000002):
create or replace function public.queue_refund_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid,
                                          p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_visit public.visits%rowtype;
  v_active boolean;
  v_reason text;
  v_role text;
  v_entry uuid;
  v_existing uuid;
  v_debit uuid;
  v_balance integer;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_visit_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) visit (no lock), authZ, D-41, reason (not stored)
  select * into v_visit from public.visits v where v.id = p_visit_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_visit.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if v_visit.user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  v_reason := pg_catalog.btrim(p_reason, E' \t\n\r\u000B\u000C                 　﻿');  -- JS trim() set (spec M2 "Reason trim")
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'ledger.refund', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit), state-dependent codes (stored), mutation
  perform 1 from public.center_memberships m where m.id = v_visit.membership_id for update;
  select c.is_active into v_active from public.centers c where c.id = v_visit.center_id for share;
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'refund';

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'cancelled' then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', v_visit.status);
  elsif v_existing is not null then
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_visit.center_id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');

  begin
    insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
    values (v_visit.membership_id, v_visit.user_id, v_visit.center_id, 'refund', 1, p_visit_id)
    returning id into v_entry;
  exception when unique_violation then
    -- defensive (unreachable under the membership lock)
    select e.id into v_existing from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'refund';
    if v_existing is null then
      raise;
    end if;
    v_resp := jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', v_existing);
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end;
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  values (v_entry, v_visit.user_id, v_visit.center_id, v_reason, p_actor, v_role, p_request_id);
  select coalesce(sum(e.quantity), 0)::integer into v_balance
    from public.credit_ledger e where e.membership_id = v_visit.membership_id;
  select e.id into v_debit from public.credit_ledger e where e.visit_id = p_visit_id and e.entry_type = 'debit';

  -- (6) audit: one credit.refunded row naming the refund entry (D-11)
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'credit.refunded', 'ledger_entry', v_entry, v_visit.center_id, v_reason,
          null,
          jsonb_build_object('membership_id', v_visit.membership_id, 'visit_id', p_visit_id,
                             'debit_entry_id', v_debit, 'token_no', v_visit.token_no, 'quantity', 1,
                             'balance_after', v_balance),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'entryId', v_entry, 'visitId', p_visit_id, 'tokenNo', v_visit.token_no);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_refund_visit(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.queue_refund_visit(uuid, uuid, text, uuid, text) to service_role;

-- ledger_history back to the 04 definition (from 20261206000001): create or replace cannot drop view columns, so
-- drop and recreate with its grants (nothing depends on the view).
drop view public.ledger_history;
create view public.ledger_history with (security_invoker = true) as
select e.id, e.membership_id, e.user_id, e.center_id, e.entry_type, e.quantity, e.order_ref, e.voids_entry_id,
       v.id as voided_by_entry_id, v.created_at as voided_at, e.created_at,
       e.visit_id, vi.token_no as visit_token_no
  from public.credit_ledger e
  left join public.credit_ledger v on v.voids_entry_id = e.id
  left join public.visits vi on vi.id = e.visit_id;
revoke all on public.ledger_history from anon, authenticated, service_role;
grant select on public.ledger_history to authenticated, service_role;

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
