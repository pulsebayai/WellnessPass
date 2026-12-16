-- 07-M4 guest visits (07-B spec addendum "Data model"; D-65). A visit is a member visit (membership + user, the
-- 04 model) or a guest visit (no membership, no user, no ledger row). Existing rows become 'member' by the default
-- (no rewrite: constant default). No sequence (A-37), no grant change on tables.

create type public.visit_kind as enum ('member', 'guest');
grant usage on type public.visit_kind to authenticated, service_role;

alter table public.visits add column kind public.visit_kind not null default 'member';
alter table public.visits alter column membership_id drop not null, alter column user_id drop not null;
alter table public.orders alter column user_id drop not null;

-- member ⇔ membership + user; guest ⇔ neither (the 04 membership FK is MATCH SIMPLE, so it is skipped for guests).
alter table public.visits add constraint visits_kind_shape check (
  (kind = 'member') = (membership_id is not null) and (membership_id is null) = (user_id is null));
-- The center was enforced only through the membership FK (M 0610 l.41–42); a guest visit needs its own.
alter table public.visits add constraint visits_center_fk foreign key (center_id)
  references public.centers (id) on delete restrict;
alter table public.visits add constraint visits_center_ident unique (id, center_id);
-- The 04 order FK (visit_id, user_id, center_id) is skipped for a null user_id; this one ties every order to its
-- visit and center.
alter table public.orders add constraint orders_visit_center_fk foreign key (visit_id, center_id)
  references public.visits (id, center_id) on delete restrict;

create or replace function private.visits_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.membership_id, new.user_id, new.center_id, new.service_day, new.token_no, new.accepted_at,
      new.scan_to_submit_ms, new.request_id, new.kind)
     is distinct from
     (old.id, old.membership_id, old.user_id, old.center_id, old.service_day, old.token_no, old.accepted_at,
      old.scan_to_submit_ms, old.request_id, old.kind) then
    raise exception 'visits: only status, ended_at and end_reason may change' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if not (old.status = 'active' and new.status in ('completed', 'cancelled')) then
      raise exception 'visits: invalid status change' using errcode = '23514';
    end if;
    new.ended_at := pg_catalog.now();
  else
    new.ended_at := old.ended_at;
    if new.end_reason is distinct from old.end_reason then
      raise exception 'visits: invalid status change' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.visits_before_update() from public, anon, authenticated, service_role;

create or replace function private.orders_before_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_item_kind public.menu_item_kind;
  v_temp_kind public.menu_item_kind;
begin
  select mi.kind into v_item_kind from public.menu_items mi where mi.id = new.item_id and mi.center_id = new.center_id;
  if new.temperature_id is not null then
    select mi.kind into v_temp_kind from public.menu_items mi
     where mi.id = new.temperature_id and mi.center_id = new.center_id;
  end if;
  if (new.kind = 'tea' and (v_item_kind is distinct from 'tea_flavor'
                            or (new.temperature_id is not null and v_temp_kind is distinct from 'tea_temperature')))
     or (new.kind = 'shake' and v_item_kind is distinct from 'shake') then
    raise exception 'orders: item kind' using errcode = '23514';
  end if;
  if (new.kind = 'tea' and new.state <> 'queued') or (new.kind = 'shake' and new.state <> 'locked') then
    raise exception 'orders: initial state' using errcode = '23514';
  end if;
  -- 07-B: an order carries its visit's user (null for a guest visit).
  if exists (select 1 from public.visits v where v.id = new.visit_id and v.user_id is distinct from new.user_id) then
    raise exception 'orders: user does not match the visit' using errcode = '23514';
  end if;
  new.created_at := pg_catalog.now();
  new.state_changed_at := pg_catalog.now();
  if new.kind = 'tea' then
    new.queued_at := pg_catalog.now();
  else
    new.queued_at := null;
  end if;
  new.preparing_at := null;
  new.served_at := null;
  new.completed_at := null;
  new.cancelled_at := null;
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated, service_role;

create or replace function private.visits_check_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  -- 07-B guest visit: one tea, one shake, no ledger row and its creation audit row (D-65).
  if new.kind = 'guest' then
    if (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'tea') <> 1
       or (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'shake') <> 1
       or exists (select 1 from public.credit_ledger e where e.visit_id = new.id)
       or not exists (select 1 from public.audit_events a
                       where a.object_type = 'visit' and a.object_id = new.id
                         and a.action = 'visit.guest_created') then
      raise exception 'visits: a guest visit needs one tea, one shake, no ledger row and its audit row'
        using errcode = '23514';
    end if;
    return null;
  end if;
  -- member visit: the 04 rule verbatim (M 0610 l.253–260)
  if (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'tea') <> 1
     or (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'shake') <> 1
     or (select count(*) from public.credit_ledger e
          where e.visit_id = new.id and e.entry_type = 'debit' and e.quantity = -1
            and e.membership_id = new.membership_id) <> 1 then
    raise exception 'visits: a visit needs one tea, one shake and one debit' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.visits_check_complete() from public, anon, authenticated, service_role;
