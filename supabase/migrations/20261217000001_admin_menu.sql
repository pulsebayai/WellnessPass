-- 08-B M 1701 admin menu configuration (feature 08-ops-config, schema lock 08 lent to 08-B). Spec 08-B: Data model
-- changes → M 1701 §1–§7; D-66. Written in two builder passes (plan-08b P-B1, F-2): part 1 (step B2) = §1–§2 and
-- their grants; part 2 (step B3) is appended below, in spec order, without changing a line of part 1. Never applied
-- to a hosted environment before merge (plan-08b F-1).
-- No table, column, type, index, policy, view, sequence (A-37) or table grant changes; no row is written.

-- §1 private.menu_label: the menu_items.label CHECK (M 0610) as a normaliser. Trims the JS trim() set (the literal of
-- M 1202 l.188, byte for byte) and returns the label, or null when it breaks any rule of the CHECK, so a non-null
-- result never raises 23514. Security invoker, IMMUTABLE (R-T1, R-T2).
create function private.menu_label(p_label text) returns text
language sql immutable set search_path = '' as $$
  select l from (select pg_catalog.btrim(p_label, E' \t\n\r\u000B\u000C                 　﻿') as l) s
   where l is not null and pg_catalog.char_length(l) between 1 and 40
     and l !~ '[[:cntrl:]]' and l !~ '\+91[6-9][0-9]{9}|\$2[aby]\$'
$$;

-- §2 private.menu_center_check: center authZ for the menu functions. Gate center_admin → 'ok' only at a center among
-- user_center_ids(actor, '{center_admin}') (non-revoked role, active center, no pending PIN), else 'forbidden' (no
-- oracle); gate platform_admin → 'ok' / 'center_inactive' / 'not_found'; any other gate → 'forbidden'. Security
-- invoker, STABLE; runs as the calling definer's owner (R-T1, R-T2). Array form per "Top-level center filters".
create function private.menu_center_check(p_actor uuid, p_gate text, p_center_id uuid) returns text
language sql stable set search_path = '' as $$
  select case p_gate
    when 'center_admin' then
      case when p_center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}'))) then 'ok'
           else 'forbidden' end
    when 'platform_admin' then
      coalesce((select case when c.is_active then 'ok' else 'center_inactive' end
                  from public.centers c where c.id = p_center_id), 'not_found')
    else 'forbidden' end
$$;

-- §7 grants for §1–§2 (the private.actor_gate pattern, M 0103): service_role only; no D-24 helper is added.
revoke execute on function private.menu_label(text) from public, anon, authenticated;
grant execute on function private.menu_label(text) to service_role;
revoke execute on function private.menu_center_check(uuid, text, uuid) from public, anon, authenticated;
grant execute on function private.menu_center_check(uuid, text, uuid) to service_role;

-- ===================================================================================================================
-- Part 2 (step B3): SQL §3–§6, the four public definer functions, and their grants (§7). Common to all four:
-- plpgsql, SECURITY DEFINER (owner postgres), search_path '', qualified names. Step order (A-11, M 0103): (0) shape,
-- not stored → (1) idempotent_response replay → (2) actor_gate → (3) authZ + validation, not stored → (4) idem_claim →
-- (5) locks, then stored refusals → (6) mutation + one audit row → (7) idem_complete. Business refusals return
-- {"ok":false,"code":…}; unexpected errors raise (rollback; console-admin 500). Lock order (D-66): idempotency key →
-- center FOR SHARE → pg_advisory_xact_lock(8, hashtext(center_id || ':' || kind)) → menu_items rows FOR NO KEY UPDATE
-- (never a plain row-exclusive lock: check-in and guest order inserts take FOR KEY SHARE on the rows they reference).
-- Duplicate labels: ASCII case fold lower(x collate "C") on both sides (R-T5).

-- §3 public.admin_add_menu_item (console-admin menu.add). Takes no row lock (center FOR SHARE + class 8 only).
create function public.admin_add_menu_item(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                           p_kind public.menu_item_kind, p_label text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_check text;
  v_label text;
  v_active boolean;
  v_clash uuid;
  v_count integer;
  v_sort integer;
  v_base text;
  v_code text;
  v_n integer := 0;
  v_id uuid;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null or p_kind is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) center authZ, label (not stored)
  v_check := private.menu_center_check(p_actor, v_gate, p_center_id);
  if v_check <> 'ok' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_check);
  end if;
  v_label := private.menu_label(p_label);
  if v_label is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'menu.add', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks, then stored refusals
  select c.is_active into v_active from public.centers c where c.id = p_center_id for share;
  perform pg_catalog.pg_advisory_xact_lock(8, pg_catalog.hashtext(p_center_id::text || ':' || p_kind::text));
  if not coalesce(v_active, false) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'center_inactive');
  else
    select mi.id into v_clash from public.menu_items mi
     where mi.center_id = p_center_id and mi.kind = p_kind
       and pg_catalog.lower(mi.label collate "C") = pg_catalog.lower(v_label collate "C")
     order by mi.created_at, mi.id
     limit 1;
    if v_clash is not null then
      v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'name_taken', 'itemId', v_clash);
    else
      select pg_catalog.count(*)::integer into v_count from public.menu_items mi
       where mi.center_id = p_center_id and mi.kind = p_kind;
      if v_count >= 50 then
        v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'menu_full', 'kind', p_kind, 'limit', 50);
      end if;
    end if;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) mutation: sort to the end (renumber first if tooling left 999), generated code, insert
  select coalesce(pg_catalog.max(mi.sort_order), -1) + 1 into v_sort from public.menu_items mi
   where mi.center_id = p_center_id and mi.kind = p_kind;
  if v_sort > 999 then
    update public.menu_items mi set sort_order = (r.rn - 1)::smallint
      from (select m.id, pg_catalog.row_number() over (order by m.sort_order, m.created_at, m.id) as rn
              from public.menu_items m where m.center_id = p_center_id and m.kind = p_kind) r
     where mi.id = r.id and mi.sort_order <> r.rn - 1;
    v_sort := v_count;
  end if;

  v_base := pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(v_label),
                                                                                         '[^a-z0-9]+', '-', 'g'), '-'),
                                             32), '-');
  if v_base = '' then
    v_base := 'item';
  end if;
  v_code := v_base;
  while exists (select 1 from public.menu_items mi
                 where mi.center_id = p_center_id and mi.kind = p_kind and mi.code = v_code) loop
    v_n := v_n + 1;
    if v_n > 1000 then
      raise exception 'admin_add_menu_item: no free code';
    end if;
    v_code := v_base || '-' || v_n;
  end loop;

  -- a unique_violation here is not caught (unreachable under the class-8 lock; a surprise is a 500 and a rollback)
  insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
  values (p_center_id, p_kind, v_code, v_label, v_sort, true)
  returning id into v_id;

  -- (6b) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
  values (p_actor, v_gate, 'menu.item_added', 'menu_item', v_id, p_center_id, null, null,
          pg_catalog.jsonb_build_object('kind', p_kind, 'code', v_code, 'label', v_label, 'sort_order', v_sort,
                                        'is_active', true),
          p_request_id);

  -- (7) complete
  v_resp := pg_catalog.jsonb_build_object('ok', true, 'itemId', v_id, 'kind', p_kind, 'code', v_code, 'label', v_label,
                                          'sortOrder', v_sort, 'isActive', true);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

-- §4 public.admin_rename_menu_item (console-admin menu.rename). p_expected_label is compared as sent (the stored label
-- the page showed); no_change is checked before state_changed (a retry after a lost answer reads as done).
create function public.admin_rename_menu_item(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                              p_item_id uuid, p_expected_label text, p_label text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_check text;
  v_label text;
  v_item public.menu_items%rowtype;
  v_active boolean;
  v_clash uuid;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null or p_item_id is null or p_expected_label is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) center authZ, item (no lock), label (not stored)
  v_check := private.menu_center_check(p_actor, v_gate, p_center_id);
  if v_check <> 'ok' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_check);
  end if;
  select * into v_item from public.menu_items mi where mi.id = p_item_id;
  if not found or v_item.center_id <> p_center_id then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  v_label := private.menu_label(p_label);
  if v_label is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'menu.rename', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks, re-read under the row lock, then stored refusals
  select c.is_active into v_active from public.centers c where c.id = p_center_id for share;
  perform pg_catalog.pg_advisory_xact_lock(8, pg_catalog.hashtext(p_center_id::text || ':' || v_item.kind::text));
  select * into v_item from public.menu_items mi where mi.id = p_item_id for no key update;
  if not coalesce(v_active, false) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_item.label = v_label then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'no_change');
  elsif v_item.label <> p_expected_label then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'state_changed');
  else
    select mi.id into v_clash from public.menu_items mi
     where mi.center_id = p_center_id and mi.kind = v_item.kind and mi.id <> p_item_id
       and pg_catalog.lower(mi.label collate "C") = pg_catalog.lower(v_label collate "C")
     order by mi.created_at, mi.id
     limit 1;
    if v_clash is not null then
      v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'name_taken', 'itemId', v_clash);
    end if;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) mutation + audit (id, code, kind, sort_order, is_active kept)
  update public.menu_items mi set label = v_label where mi.id = p_item_id;
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
  values (p_actor, v_gate, 'menu.item_renamed', 'menu_item', p_item_id, p_center_id, null,
          pg_catalog.jsonb_build_object('label', v_item.label),
          pg_catalog.jsonb_build_object('label', v_label, 'kind', v_item.kind, 'code', v_item.code),
          p_request_id);

  -- (7) complete
  v_resp := pg_catalog.jsonb_build_object('ok', true, 'itemId', p_item_id, 'label', v_label);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

-- §5 public.admin_set_menu_item_active (console-admin menu.deactivate / menu.reactivate; one claim name each, so one
-- key cannot serve both). Deactivate keeps sort_order; reactivate moves the item to the end of its kind (DB7).
create function public.admin_set_menu_item_active(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                                  p_item_id uuid, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_check text;
  v_item public.menu_items%rowtype;
  v_active boolean;
  v_sort integer;
  v_others integer;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null or p_item_id is null or p_active is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) center authZ, item (no lock) (not stored)
  v_check := private.menu_center_check(p_actor, v_gate, p_center_id);
  if v_check <> 'ok' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_check);
  end if;
  select * into v_item from public.menu_items mi where mi.id = p_item_id;
  if not found or v_item.center_id <> p_center_id then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id,
                               case when p_active then 'menu.reactivate' else 'menu.deactivate' end, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks, re-read under the row lock, then stored refusals
  select c.is_active into v_active from public.centers c where c.id = p_center_id for share;
  perform pg_catalog.pg_advisory_xact_lock(8, pg_catalog.hashtext(p_center_id::text || ':' || v_item.kind::text));
  select * into v_item from public.menu_items mi where mi.id = p_item_id for no key update;
  if not coalesce(v_active, false) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_item.is_active = p_active then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'no_change');
  elsif not p_active
        and not exists (select 1 from public.menu_items mi
                         where mi.center_id = p_center_id and mi.kind = v_item.kind and mi.id <> p_item_id
                           and mi.is_active) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'last_active_item', 'kind', v_item.kind);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) mutation + audit
  if not p_active then
    update public.menu_items mi set is_active = false where mi.id = p_item_id;
    v_sort := v_item.sort_order;
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
    values (p_actor, v_gate, 'menu.item_deactivated', 'menu_item', p_item_id, p_center_id, null,
            pg_catalog.jsonb_build_object('is_active', true),
            pg_catalog.jsonb_build_object('is_active', false, 'kind', v_item.kind, 'code', v_item.code,
                                          'label', v_item.label),
            p_request_id);
  else
    select coalesce(pg_catalog.max(mi.sort_order), -1) + 1, pg_catalog.count(*)::integer into v_sort, v_others
      from public.menu_items mi
     where mi.center_id = p_center_id and mi.kind = v_item.kind and mi.id <> p_item_id;
    if v_sort > 999 then
      update public.menu_items mi set sort_order = (r.rn - 1)::smallint
        from (select m.id, pg_catalog.row_number() over (order by m.sort_order, m.created_at, m.id) as rn
                from public.menu_items m
               where m.center_id = p_center_id and m.kind = v_item.kind and m.id <> p_item_id) r
       where mi.id = r.id and mi.sort_order <> r.rn - 1;
      v_sort := v_others;
    end if;
    update public.menu_items mi set is_active = true, sort_order = v_sort::smallint where mi.id = p_item_id;
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
    values (p_actor, v_gate, 'menu.item_reactivated', 'menu_item', p_item_id, p_center_id, null,
            pg_catalog.jsonb_build_object('is_active', false, 'sort_order', v_item.sort_order),
            pg_catalog.jsonb_build_object('is_active', true, 'kind', v_item.kind, 'code', v_item.code,
                                          'label', v_item.label, 'sort_order', v_sort),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := pg_catalog.jsonb_build_object('ok', true, 'itemId', p_item_id, 'isActive', p_active, 'sortOrder', v_sort);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

-- §6 public.admin_reorder_menu_items (console-admin menu.reorder). p_item_ids = every item of (center, kind), inactive
-- included, in the new order; p_expected_ids = the order the page saw. Only rows whose sort_order changes are updated.
create function public.admin_reorder_menu_items(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
                                                p_kind public.menu_item_kind, p_expected_ids uuid[], p_item_ids uuid[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_check text;
  v_active boolean;
  v_before_ids uuid[];
  v_before_labels text[];
  v_before_active boolean[];
  v_aligned boolean;
  v_after_labels text[];
  v_after_active boolean[];
begin
  -- (0) request shape (not stored); dimensions first, so the element checks below only see one-dimensional arrays
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_center_id is null or p_kind is null or p_expected_ids is null or p_item_ids is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if coalesce(pg_catalog.array_ndims(p_item_ids), 0) <> 1 or coalesce(pg_catalog.array_ndims(p_expected_ids), 0) <> 1 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if pg_catalog.cardinality(p_item_ids) not between 1 and 50 or pg_catalog.cardinality(p_expected_ids) not between 1 and 50
     or pg_catalog.array_position(p_item_ids, null) is not null or pg_catalog.array_position(p_expected_ids, null) is not null
     or pg_catalog.cardinality(p_item_ids) <> (select pg_catalog.count(distinct x) from pg_catalog.unnest(p_item_ids) x)
     or pg_catalog.cardinality(p_expected_ids) <> (select pg_catalog.count(distinct x) from pg_catalog.unnest(p_expected_ids) x) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate
  v_gate := private.actor_gate(p_actor);
  if v_gate in ('pin_change_required', 'forbidden') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_gate);
  end if;

  -- (3) center authZ only (the set is checked under the lock; not stored)
  v_check := private.menu_center_check(p_actor, v_gate, p_center_id);
  if v_check <> 'ok' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', v_check);
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'menu.reorder', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (every row of the kind, in id order), read order (sort_order, id), then stored refusals
  select c.is_active into v_active from public.centers c where c.id = p_center_id for share;
  perform pg_catalog.pg_advisory_xact_lock(8, pg_catalog.hashtext(p_center_id::text || ':' || p_kind::text));
  perform 1 from public.menu_items mi where mi.center_id = p_center_id and mi.kind = p_kind order by mi.id
    for no key update;
  select coalesce(pg_catalog.array_agg(s.id order by s.rn), '{}'),
         coalesce(pg_catalog.array_agg(s.label order by s.rn), '{}'),
         coalesce(pg_catalog.array_agg(s.is_active order by s.rn), '{}'),
         coalesce(pg_catalog.bool_and(s.sort_order = s.rn - 1), true)
    into v_before_ids, v_before_labels, v_before_active, v_aligned
    from (select mi.id, mi.label, mi.is_active, mi.sort_order,
                 pg_catalog.row_number() over (order by mi.sort_order, mi.id) as rn
            from public.menu_items mi where mi.center_id = p_center_id and mi.kind = p_kind) s;
  if not coalesce(v_active, false) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_before_ids = p_item_ids and v_aligned then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'no_change');
  elsif (select pg_catalog.array_agg(x order by x) from pg_catalog.unnest(v_before_ids) x)
        is distinct from (select pg_catalog.array_agg(x order by x) from pg_catalog.unnest(p_item_ids) x) then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'state_changed');
  elsif v_before_ids <> p_expected_ids then
    v_resp := pg_catalog.jsonb_build_object('ok', false, 'code', 'state_changed');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) mutation (only rows whose position changes) + audit (old and new order, parallel labels / active arrays)
  update public.menu_items mi set sort_order = (t.ord - 1)::smallint
    from pg_catalog.unnest(p_item_ids) with ordinality t(id, ord)
   where mi.id = t.id and mi.sort_order <> t.ord - 1;
  select pg_catalog.array_agg(mi.label order by t.ord), pg_catalog.array_agg(mi.is_active order by t.ord)
    into v_after_labels, v_after_active
    from pg_catalog.unnest(p_item_ids) with ordinality t(id, ord)
    join public.menu_items mi on mi.id = t.id;
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
  values (p_actor, v_gate, 'menu.reordered', 'center', p_center_id, p_center_id, null,
          pg_catalog.jsonb_build_object('kind', p_kind, 'item_ids', pg_catalog.to_jsonb(v_before_ids),
                                        'labels', pg_catalog.to_jsonb(v_before_labels),
                                        'active', pg_catalog.to_jsonb(v_before_active)),
          pg_catalog.jsonb_build_object('kind', p_kind, 'item_ids', pg_catalog.to_jsonb(p_item_ids),
                                        'labels', pg_catalog.to_jsonb(v_after_labels),
                                        'active', pg_catalog.to_jsonb(v_after_active)),
          p_request_id);

  -- (7) complete
  v_resp := pg_catalog.jsonb_build_object('ok', true, 'kind', p_kind, 'itemIds', pg_catalog.to_jsonb(p_item_ids));
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;

-- §7 grants for §3–§6: service_role only (called by console-admin); no public definer gains anon or authenticated.
revoke execute on function public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text)
  from public, anon, authenticated;
grant execute on function public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text) to service_role;
revoke execute on function public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text) to service_role;
revoke execute on function public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean) to service_role;
revoke execute on function public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[])
  to service_role;
