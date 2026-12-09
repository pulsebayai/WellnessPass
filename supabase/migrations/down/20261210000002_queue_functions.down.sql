-- Rollback for M2 20261210000002_queue_functions (dev/staging only; never prod: not promoted). Run after
-- 20261210000003.down and before 20261210000001.down. Spec: Data model → Down scripts.
-- Grown per step (architect I-4): after each step this file equals the spec "Down scripts" text with the statements
-- for objects that do not exist yet removed.
-- A7 part: admin_set_platform_settings dropped. platform.settings_changed audit rows stay (append-only).
drop function public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer);
-- A8 part: the two order actions dropped. order.advanced audit rows and moved order/visit states stay (append-only).
drop function public.member_complete_tea(uuid, uuid, text, uuid);
drop function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state);
-- A9 part: the A5 body of credit_ledger_refund_complete restored verbatim (D-11; same grants, the trigger is kept);
-- the two refund writers and close_visit dropped. Refund rows, their notes, visit.cancelled / credit.refunded audit
-- rows and cancelled visits stay (append-only).
create or replace function private.credit_ledger_refund_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not (exists (select 1 from public.credit_ledger_notes n
                   where n.entry_id = new.id
                     and n.reason is not null
                     and n.actor_role in ('staff', 'center_admin'))
          and exists (select 1 from public.audit_events a
                       where (a.action = 'credit.refunded' and a.object_id = new.id)
                          or (a.action = 'visit.cancelled' and a.after->>'refund_entry_id' = new.id::text))) then
    raise exception 'credit_ledger: refund needs a reason, an actor and an audit row' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.credit_ledger_refund_complete() from public, anon, authenticated, service_role;
drop function public.queue_refund_visit(uuid, uuid, text, uuid, text);
drop function public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean);
drop function private.close_visit(uuid, public.visit_end_reason);
