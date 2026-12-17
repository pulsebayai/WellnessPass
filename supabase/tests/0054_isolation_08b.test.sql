-- 08-B isolation, snapshots and phone reads for the audited menu functions (M 1701 §3–§6, D-66; step B3). Spec:
-- spec-08b.md AC-B9 (who: the permission matrix × the four functions), AC-B11 (the menu.* rows in console_audit_events:
-- category menu, CA@A sees A's, CB none of A's, PA all), AC-B13 (snapshots, D-46: existing orders keep their labels in
-- orders, staff_queue, my_visits and the audit log; tv_board unchanged; an order after a rename carries the new label),
-- AC-B14 (the phone's menu read loses a deactivated item and follows a reorder; member_check_in and
-- queue_create_guest_visit naming a deactivated item answer menu_item_unavailable), AC-B15 (RLS reads of the console
-- list: CA@A every item of A incl. inactive and none of B; PA all); Test strategy §3 rows B9, B11, B13, B14, B15;
-- plan-08b.md B3 "tests first".
-- Personas (pgTAP +91 90000 030nn, checkin_prelude_04.psql ck_user): CA = u60 (center admin at A and C), CB = u61
-- (center admin at B), S = u62 (staff at A and C), M = u63 (member at A and C, no role), PA = u64 (platform admin, no
-- center role), CX = u65 (center admin at the inactive X), CR = u66 (center admin at A, revoked), CP = u67 (center
-- admin at A, PIN change pending), M2 = u68 / M3 = u69 (members at C). Centers (fresh, "E2E M54 …", slugs e2e-m54-*):
-- A, B, C active, X inactive; menus "E2E"-free short labels, codes e2e-m54-*. In-transaction, rolled back. No fixture
-- user, center, menu or wallet is read or written.
-- Calls as service_role with service-role claims (as console-admin / member-checkin / queue-action), then H-4 as the
-- owner; reads as authenticated with real session claims (pg_temp.ck_as) or as anon. Any error (incl. 42883) →
-- {"raised": sqlstate, "message": …}: a missing function is one not-ok line, never a file abort.
-- Row deltas per call: [Δmenu_items, Δaudit_events, Δidempotency_keys, Δvisits, Δorders]; m = 'same' when no
-- menu_items row of A, B, C or X changed (xmin included).
-- Red before B3 (SQL §3–§6 absent; CI db): every AC-B9 cell (its call raises 42883 `function
--   public.admin_add_menu_item(uuid, uuid, text, uuid, menu_item_kind, text) does not exist`, resp. the rename,
--   set_active and reorder signatures); the "same key succeeds once authorised" lines; the AC-B11 lines (owner guard
--   0/0 instead of 10/4); the AC-B13 menu-write line and every AC-B13 line (each carries the menu state, still
--   'Ginger,Hot,Vanilla:t'); the post-rename check-in (label 'Ginger', not 'Ginger lemon'); the AC-B14 lines (the item
--   is still active: the phone read still lists it, the check-in and the guest visit are accepted).
-- Green on arrival (listed, not red evidence; RLS and the 04/07-B writers are unchanged by B3): the AC-B13 seed line
--   (member check-in + guest visit accepted) and the two AC-B15 RLS lines.
begin;
create extension if not exists pgtap with schema extensions;
select plan(74);

\ir test-utils/checkin_prelude_04.psql

-- helpers -----------------------------------------------------------------------------------------------------------
create temp table t54_who (p text primary key, l text not null);
insert into pg_temp.t54_who (p, l) values
  ('CA', 'u60'), ('CB', 'u61'), ('S', 'u62'), ('M', 'u63'), ('PA', 'u64'), ('CX', 'u65'), ('CR', 'u66'), ('CP', 'u67'),
  ('M2', 'u68'), ('M3', 'u69');
grant select on pg_temp.t54_who to public;
-- persona / label → id, null-safe ('UNKNOWN' → an id nothing has)
create function pg_temp.fx54(p_label text) returns uuid language sql stable as $$
  select case when p_label is null then null
              when p_label = 'UNKNOWN' then '00000000-0000-4000-8000-0000000c54fe'::uuid
              else (select f.id from pg_temp.ck_fx f
                     where f.label = coalesce((select w.l from pg_temp.t54_who w where w.p = p_label), p_label)) end $$;
create function pg_temp.k54(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9054-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h54(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-m54-request-' || p_n, 'UTF8')), 'hex') $$;
create function pg_temp.mi54(p_center text, p_key text, p_kind text, p_label text, p_sort int, p_active boolean)
returns uuid language plpgsql as $$
declare v uuid := md5('e2e-m54-item-' || p_center || ':' || p_key)::uuid;
begin
  perform pg_temp.ck_owner();
  insert into public.menu_items (id, center_id, kind, code, label, sort_order, is_active)
  values (v, pg_temp.ck(p_center), p_kind::public.menu_item_kind, 'e2e-m54-' || p_key, p_label, p_sort, p_active);
  insert into pg_temp.ck_fx (label, id) values (p_center || ':' || p_key, v);
  return v;
end $$;
-- current label of an item and current read order (sort_order, id) of (center, kind) (owner)
create function pg_temp.lbl54(p_id uuid) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select mi.label into v from public.menu_items mi where mi.id = p_id;
  return v;
end $$;
create function pg_temp.cur54(p_center uuid, p_kind text) returns uuid[] language plpgsql as $$
declare v uuid[];
begin
  perform pg_temp.ck_owner();
  select array(select mi.id from public.menu_items mi where mi.center_id = p_center and mi.kind::text = p_kind
                order by mi.sort_order, mi.id) into v;
  return v;
end $$;

-- SQL text of one call of fn ('add' | 'rename' | 'active' | 'reorder') by persona p at center c, with key n
--   add: kind tea_flavor, label 'M54 add <n>'; rename: item i, expectedLabel = its current label, label 'M54 ren <n>';
--   active: item i to p_active; reorder: tea_temperature of A (or of c when c is A, B or C), expected = the current
--   order, itemIds = the current order reversed
create function pg_temp.q54(p_fn text, p_persona text, p_n int, p_center text, p_item text, p_active boolean)
returns text language plpgsql as $$
declare v_cur uuid[]; v_rev uuid[]; v_kc uuid;
begin
  if p_fn = 'add' then
    return format('select public.admin_add_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, ''tea_flavor''::public.menu_item_kind, %L::text)',
                  pg_temp.fx54(p_persona), pg_temp.k54(p_n), pg_temp.h54(p_n), pg_temp.fx54(p_center), 'M54 add ' || p_n);
  elsif p_fn = 'rename' then
    return format('select public.admin_rename_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                  pg_temp.fx54(p_persona), pg_temp.k54(p_n), pg_temp.h54(p_n), pg_temp.fx54(p_center), pg_temp.fx54(p_item),
                  pg_temp.lbl54(pg_temp.fx54(p_item)), 'M54 ren ' || p_n);
  elsif p_fn = 'active' then
    return format('select public.admin_set_menu_item_active(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::boolean)',
                  pg_temp.fx54(p_persona), pg_temp.k54(p_n), pg_temp.h54(p_n), pg_temp.fx54(p_center), pg_temp.fx54(p_item),
                  p_active);
  else
    v_kc := case when p_center in ('A', 'B', 'C') then pg_temp.fx54(p_center) else pg_temp.fx54('A') end;
    v_cur := pg_temp.cur54(v_kc, 'tea_temperature');
    v_rev := array(select x from unnest(v_cur) with ordinality as u(x, o) order by u.o desc);
    return format('select public.admin_reorder_menu_items(%L::uuid, %L::uuid, %L::text, %L::uuid, ''tea_temperature''::public.menu_item_kind, %L::uuid[], %L::uuid[])',
                  pg_temp.fx54(p_persona), pg_temp.k54(p_n), pg_temp.h54(p_n), pg_temp.fx54(p_center), v_cur, v_rev);
  end if;
end $$;

-- one statement returning one jsonb, as service_role with service-role claims, then H-4 as the owner
create function pg_temp.call54(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'none', true);
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform pg_temp.ck_owner();
  return r;
end $$;
create function pg_temp.counts54() returns int[] language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return array[(select count(*) from public.menu_items)::int, (select count(*) from public.audit_events)::int,
               (select count(*) from public.idempotency_keys)::int, (select count(*) from public.visits)::int,
               (select count(*) from public.orders)::int];
end $$;
create function pg_temp.snap54() returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((select jsonb_agg(jsonb_build_array(mi.id, mi.label, mi.sort_order, mi.is_active, mi.xmin::text)
                                    order by mi.id)
                     from public.menu_items mi
                    where mi.center_id in (select pg_temp.fx54(c) from unnest(array['A', 'B', 'C', 'X']) c)), '[]'::jsonb);
end $$;
create function pg_temp.run54(p_sql text) returns jsonb language plpgsql as $$
declare b int[]; a int[]; r jsonb; s0 jsonb; s1 jsonb;
begin
  b := pg_temp.counts54();
  s0 := pg_temp.snap54();
  r := pg_temp.call54(p_sql);
  a := pg_temp.counts54();
  s1 := pg_temp.snap54();
  return jsonb_build_object('r', r, 'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]),
                            'm', case when s0 = s1 then 'same' else 'changed' end);
end $$;
create temp table t54_r (name text primary key, j jsonb);
create function pg_temp.save54(p_name text, p_sql text) returns void language plpgsql as $$
begin
  insert into pg_temp.t54_r (name, j) values (p_name, pg_temp.run54(p_sql));
end $$;
create function pg_temp.r54(p_name text) returns jsonb language sql stable as $$
  select j -> 'r' from pg_temp.t54_r where name = p_name $$;
-- one key of a response as text; the whole response when the key is absent (a red line shows the raise)
create function pg_temp.rv54(p_name text, p_key text) returns text language sql stable as $$
  select coalesce((select coalesce(j -> 'r' ->> p_key, (j -> 'r')::text) from pg_temp.t54_r where name = p_name), '<not run>') $$;
-- a matrix cell: 'ok d=…' for an accepted call, else 'r=<body> d=… m=…'
create function pg_temp.cell54(p_name text) returns text language sql stable as $$
  select coalesce((select case when j -> 'r' ->> 'ok' = 'true' then format('ok d=%s', j -> 'd')
                               else format('r=%s d=%s m=%s', j -> 'r', j -> 'd', j ->> 'm') end
                     from pg_temp.t54_r where name = p_name), '<not run>') $$;
create function pg_temp.refused54(p_code text) returns text language sql immutable as $$
  select format('r=%s d=%s m=same', jsonb_build_object('ok', false, 'code', p_code), '[0,0,0,0,0]'::jsonb) $$;
create function pg_temp.accepted54(p_fn text) returns text language sql immutable as $$
  select format('ok d=%s', (case when p_fn = 'add' then '[1,1,1,0,0]' else '[0,1,1,0,0]' end)::jsonb) $$;

-- one read as persona p (authenticated with session claims; 'anon' → role anon) → text; errors → 'raised <sqlstate>'
create function pg_temp.read54(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  begin
    if p_persona = 'anon' then
      perform set_config('role', 'anon', true);
    elsif p_persona <> 'owner' then
      perform pg_temp.ck_as(pg_temp.fx54(p_persona));
    end if;
    execute p_sql into v;
  exception when others then
    v := 'raised ' || sqlstate;
  end;
  perform pg_temp.ck_owner();
  return coalesce(v, '<null>');
end $$;
-- the C menu state (owner): '<tea flavors>,<temperatures>,<shakes>' as label[:f when inactive] in read order
create function pg_temp.cstate54() returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return (select string_agg(mi.label || case when mi.is_active then '' else ':f' end, ',' order by mi.kind, mi.sort_order, mi.id)
            from public.menu_items mi where mi.center_id = pg_temp.fx54('C') and mi.code in ('e2e-m54-tea', 'e2e-m54-hot', 'e2e-m54-van'));
end $$;

-- setup (owner) -----------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('A', 'e2e-m54-a', 'E2E M54 A', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('B', 'e2e-m54-b', 'E2E M54 B', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('C', 'e2e-m54-c', 'E2E M54 C', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('X', 'e2e-m54-x', 'E2E M54 X', 'Asia/Kolkata', false);
  perform pg_temp.ck_user(n) from generate_series(60, 69) n;
end $$;
insert into public.role_assignments (user_id, role, center_id) values
  (pg_temp.ck('u60'), 'center_admin', pg_temp.ck('A')),
  (pg_temp.ck('u60'), 'center_admin', pg_temp.ck('C')),
  (pg_temp.ck('u61'), 'center_admin', pg_temp.ck('B')),
  (pg_temp.ck('u62'), 'staff', pg_temp.ck('A')),
  (pg_temp.ck('u62'), 'staff', pg_temp.ck('C')),
  (pg_temp.ck('u64'), 'platform_admin', null),
  (pg_temp.ck('u65'), 'center_admin', pg_temp.ck('X')),
  (pg_temp.ck('u66'), 'center_admin', pg_temp.ck('A')),
  (pg_temp.ck('u67'), 'center_admin', pg_temp.ck('A'));
update public.role_assignments set revoked_at = now() where user_id = pg_temp.ck('u66');
update public.auth_pins set must_change_pin = true where user_id = pg_temp.ck('u67');
do $$
declare c text;
begin
  foreach c in array array['A', 'B'] loop
    perform pg_temp.mi54(c, 't1', 'tea_flavor', 'Ginger', 0, true);
    perform pg_temp.mi54(c, 't2', 'tea_flavor', 'Lemon', 1, true);
    perform pg_temp.mi54(c, 'old', 'tea_flavor', 'Old', 2, false);
    perform pg_temp.mi54(c, 'hot', 'tea_temperature', 'Hot', 0, true);
    perform pg_temp.mi54(c, 'cold', 'tea_temperature', 'Cold', 1, true);
    perform pg_temp.mi54(c, 'van', 'shake', 'Vanilla', 0, true);
  end loop;
  perform pg_temp.mi54('X', 't1', 'tea_flavor', 'Ginger', 0, true);
  perform pg_temp.mi54('X', 't2', 'tea_flavor', 'Lemon', 1, true);
  perform pg_temp.mi54('C', 'tea', 'tea_flavor', 'Ginger', 0, true);
  perform pg_temp.mi54('C', 'lemon', 'tea_flavor', 'Lemon', 1, true);
  perform pg_temp.mi54('C', 'hot', 'tea_temperature', 'Hot', 0, true);
  perform pg_temp.mi54('C', 'cold', 'tea_temperature', 'Cold', 1, true);
  perform pg_temp.mi54('C', 'van', 'shake', 'Vanilla', 0, true);
  perform pg_temp.mi54('C', 'straw', 'shake', 'Strawberry', 1, true);
end $$;
do $$
begin
  perform pg_temp.ck_member(63, 'A', 5);
  perform pg_temp.ck_member(63, 'C', 5);
  perform pg_temp.ck_member(68, 'C', 5);
  perform pg_temp.ck_member(69, 'C', 5);
end $$;

-- =====================================================================================================================
-- AC-B9 matrix × the four functions (53 + 2) -------------------------------------------------------------------------
-- rows run in ord order; accepted rows change the menu, so later rows build their SQL from the state at that moment
create temp table t54_case (ord int primary key, fn text not null, persona text not null, center text, item text,
                            active boolean, want text not null, d text not null);
insert into pg_temp.t54_case (ord, fn, persona, center, item, active, want, d) values
  -- add
  (1,  'add', 'CA', 'A', null, null, 'ok', 'CA@A at A'),
  (2,  'add', 'CA', 'B', null, null, 'forbidden', 'CA@A naming B'),
  (3,  'add', 'CA', 'UNKNOWN', null, null, 'forbidden', 'CA@A naming an unknown center (same body as B: no oracle)'),
  (4,  'add', 'S', 'A', null, null, 'forbidden', 'S@A (staff)'),
  (5,  'add', 'M', 'A', null, null, 'forbidden', 'M@A (member)'),
  (6,  'add', 'PA', 'A', null, null, 'ok', 'PA (no center role) at A'),
  (7,  'add', 'PA', 'B', null, null, 'ok', 'PA at B'),
  (8,  'add', 'PA', 'X', null, null, 'center_inactive', 'PA at the inactive X (not stored)'),
  (9,  'add', 'PA', 'UNKNOWN', null, null, 'not_found', 'PA at an unknown center'),
  (10, 'add', 'CX', 'X', null, null, 'forbidden', 'CA@X (inactive center)'),
  (11, 'add', 'CR', 'A', null, null, 'forbidden', 'revoked CA@A'),
  (12, 'add', 'CP', 'A', null, null, 'pin_change_required', 'CA@A with a pending PIN change'),
  (13, 'add', 'CB', 'A', null, null, 'forbidden', 'CA@B naming A'),
  -- rename
  (21, 'rename', 'CA', 'A', 'A:t1', null, 'ok', 'CA@A at A'),
  (22, 'rename', 'CA', 'B', 'B:t1', null, 'forbidden', 'CA@A naming B with B''s item (center check first, no probe)'),
  (23, 'rename', 'CA', 'UNKNOWN', 'A:t1', null, 'forbidden', 'CA@A naming an unknown center'),
  (24, 'rename', 'S', 'A', 'A:t1', null, 'forbidden', 'S@A'),
  (25, 'rename', 'M', 'A', 'A:t1', null, 'forbidden', 'M@A'),
  (26, 'rename', 'PA', 'A', 'A:t1', null, 'ok', 'PA at A'),
  (27, 'rename', 'PA', 'B', 'B:t1', null, 'ok', 'PA at B'),
  (28, 'rename', 'PA', 'X', 'X:t1', null, 'center_inactive', 'PA at the inactive X'),
  (29, 'rename', 'PA', 'UNKNOWN', 'A:t1', null, 'not_found', 'PA at an unknown center'),
  (30, 'rename', 'CX', 'X', 'X:t1', null, 'forbidden', 'CA@X'),
  (31, 'rename', 'CR', 'A', 'A:t1', null, 'forbidden', 'revoked CA@A'),
  (32, 'rename', 'CP', 'A', 'A:t1', null, 'pin_change_required', 'CA@A with a pending PIN change'),
  (33, 'rename', 'CA', 'A', 'B:t1', null, 'not_found', 'CA@A naming A with B''s item'),
  (34, 'rename', 'PA', 'A', 'B:t1', null, 'not_found', 'PA naming A with B''s item'),
  -- set active
  (41, 'active', 'CA', 'A', 'A:t2', false, 'ok', 'CA@A at A (deactivate)'),
  (42, 'active', 'CA', 'B', 'B:t2', false, 'forbidden', 'CA@A naming B with B''s item'),
  (43, 'active', 'CA', 'UNKNOWN', 'A:t2', true, 'forbidden', 'CA@A naming an unknown center'),
  (44, 'active', 'S', 'A', 'A:t2', true, 'forbidden', 'S@A'),
  (45, 'active', 'M', 'A', 'A:t2', true, 'forbidden', 'M@A'),
  (46, 'active', 'PA', 'A', 'A:t2', true, 'ok', 'PA at A (reactivate)'),
  (47, 'active', 'PA', 'B', 'B:t2', false, 'ok', 'PA at B (deactivate)'),
  (48, 'active', 'PA', 'X', 'X:t2', false, 'center_inactive', 'PA at the inactive X'),
  (49, 'active', 'PA', 'UNKNOWN', 'A:t2', false, 'not_found', 'PA at an unknown center'),
  (50, 'active', 'CX', 'X', 'X:t2', false, 'forbidden', 'CA@X'),
  (51, 'active', 'CR', 'A', 'A:t2', false, 'forbidden', 'revoked CA@A'),
  (52, 'active', 'CP', 'A', 'A:t2', false, 'pin_change_required', 'CA@A with a pending PIN change'),
  (53, 'active', 'CA', 'A', 'B:old', true, 'not_found', 'CA@A naming A with B''s item'),
  (54, 'active', 'PA', 'A', 'B:old', true, 'not_found', 'PA naming A with B''s item'),
  -- reorder (tea_temperature)
  (61, 'reorder', 'CA', 'A', null, null, 'ok', 'CA@A at A'),
  (62, 'reorder', 'CA', 'B', null, null, 'forbidden', 'CA@A naming B'),
  (63, 'reorder', 'CA', 'UNKNOWN', null, null, 'forbidden', 'CA@A naming an unknown center'),
  (64, 'reorder', 'S', 'A', null, null, 'forbidden', 'S@A'),
  (65, 'reorder', 'M', 'A', null, null, 'forbidden', 'M@A'),
  (66, 'reorder', 'PA', 'A', null, null, 'ok', 'PA at A'),
  (67, 'reorder', 'PA', 'B', null, null, 'ok', 'PA at B'),
  (68, 'reorder', 'PA', 'X', null, null, 'center_inactive', 'PA at the inactive X'),
  (69, 'reorder', 'PA', 'UNKNOWN', null, null, 'not_found', 'PA at an unknown center'),
  (70, 'reorder', 'CX', 'X', null, null, 'forbidden', 'CA@X'),
  (71, 'reorder', 'CR', 'A', null, null, 'forbidden', 'revoked CA@A'),
  (72, 'reorder', 'CP', 'A', null, null, 'pin_change_required', 'CA@A with a pending PIN change');
grant select on pg_temp.t54_case to public;

do $$
declare c record;
begin
  for c in select * from pg_temp.t54_case order by ord loop
    perform pg_temp.save54('m' || c.ord, pg_temp.q54(c.fn, c.persona, c.ord, c.center, c.item, c.active));
  end loop;
end $$;
select is(pg_temp.cell54('m' || c.ord),
          case when c.want = 'ok' then pg_temp.accepted54(c.fn) else pg_temp.refused54(c.want) end,
          format('AC-B9 0054 %s: %s → %s%s', c.fn, c.d, case when c.want = 'ok' then '200 ok' else c.want end,
                 case when c.want = 'ok' then '' else ' (not stored, nothing written)' end))
  from pg_temp.t54_case c order by c.ord;

select is((select count(*)::int from public.idempotency_keys i
            where i.key in (select pg_temp.k54(c.ord) from pg_temp.t54_case c where c.want <> 'ok'))
          || '/' || (select count(*) from public.idempotency_keys i
                      where i.key in (select pg_temp.k54(c.ord) from pg_temp.t54_case c where c.want = 'ok')),
  '0/12',
  'AC-B9 0054: no idempotency key is stored for any refused matrix cell; the 12 accepted cells stored theirs');

-- not stored: the same key then succeeds once the request is authorised (same actor, other body)
select pg_temp.save54('ns1', replace(pg_temp.q54('add', 'CA', 2, 'A', null, null), pg_temp.h54(2), pg_temp.h54(1002)));
select pg_temp.save54('ns2', replace(pg_temp.q54('rename', 'CA', 33, 'A', 'A:t1', null), pg_temp.h54(33), pg_temp.h54(1033)));
select is(format('%s | %s', pg_temp.rv54('ns1', 'ok'), pg_temp.rv54('ns2', 'ok')), 'true | true',
  'AC-B9/B12 0054: a forbidden (CA@A at B) and a not_found (B''s item named at A) refusal leave no key: the same key at A with A''s item then succeeds');
-- AC-B11 the menu.* audit rows in console_audit_events (4) ----------------------------------------------------------
-- owner guard: A holds 10 menu.* rows (add 2, rename 2, active 2, reorder 2, ns1, ns2), B 4
create function pg_temp.mcount54() returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return format('%s/%s', (select count(*) from public.audit_events a where a.action like 'menu.%' and a.center_id = pg_temp.fx54('A')),
                         (select count(*) from public.audit_events a where a.action like 'menu.%' and a.center_id = pg_temp.fx54('B')));
end $$;
create function pg_temp.vsql54() returns text language sql immutable as $q$
  select $s$ select format('A=%s B=%s cat=%s',
                           count(*) filter (where v.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'A')),
                           count(*) filter (where v.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'B')),
                           coalesce(string_agg(distinct v.category, ','), '-'))
               from public.console_audit_events v where v.action like 'menu.%' $s$ $q$;
select is(format('owner=%s %s', pg_temp.mcount54(), pg_temp.read54(x.p, pg_temp.vsql54())),
          format('owner=10/4 %s', x.want), format('AC-B11 0054 console_audit_events as %s: %s', x.p, x.d))
  from (values
    (1, 'CA', 'A=10 B=0 cat=menu', 'A''s menu rows, category menu, none of B'),
    (2, 'CB', 'A=0 B=4 cat=menu', 'none of A''s rows (CA@B sees none)'),
    (3, 'PA', 'A=10 B=4 cat=menu', 'all menu rows'),
    (4, 'S', 'A=0 B=0 cat=-', 'staff read no audit rows')
  ) as x(i, p, want, d)
 order by x.i;

-- AC-B15 RLS reads of the console list (green on arrival) (2) -------------------------------------------------------
create function pg_temp.lsql54() returns text language sql immutable as $q$
  select $s$ select format('A=%s/%s inactive=%s B=%s/%s',
                           count(*) filter (where m.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'A')),
                           (select count(*) from pg_temp.t54_own o where o.c = 'A'),
                           count(*) filter (where m.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'A') and not m.is_active),
                           count(*) filter (where m.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'B')),
                           (select count(*) from pg_temp.t54_own o where o.c = 'B'))
               from public.menu_items m $s$ $q$;
create temp table t54_own (c text, id uuid);
grant select on pg_temp.t54_own to public;
insert into pg_temp.t54_own (c, id)
select c, mi.id from unnest(array['A', 'B']) c join public.menu_items mi on mi.center_id = pg_temp.ck(c);
select is(pg_temp.read54('CA', pg_temp.lsql54()),
  format('A=%s/%s inactive=%s B=0/%s', (select count(*) from pg_temp.t54_own where c = 'A'),
         (select count(*) from pg_temp.t54_own where c = 'A'),
         (select count(*) from public.menu_items mi where mi.center_id = pg_temp.ck('A') and not mi.is_active),
         (select count(*) from pg_temp.t54_own where c = 'B')),
  'AC-B15 0054 RLS: CA@A reads every item of A (inactive included) and none of B');
select is(pg_temp.read54('PA', pg_temp.lsql54()),
  format('A=%s/%s inactive=%s B=%s/%s', (select count(*) from pg_temp.t54_own where c = 'A'),
         (select count(*) from pg_temp.t54_own where c = 'A'),
         (select count(*) from public.menu_items mi where mi.center_id = pg_temp.ck('A') and not mi.is_active),
         (select count(*) from pg_temp.t54_own where c = 'B'), (select count(*) from pg_temp.t54_own where c = 'B')),
  'AC-B15 0054 RLS: PA reads every item of A and B');

-- AC-B13 snapshots over a member and a guest visit at C (1 + 1 + 6) -------------------------------------------------
select pg_temp.save54('c-member', pg_temp.ck_ci('u63', 5401, 'C', 'tea', 'hot', 'van'));
select pg_temp.save54('c-guest', format(
  'select public.queue_create_guest_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, false, %L::uuid, %L::uuid)',
  pg_temp.fx54('S'), pg_temp.k54(5402), pg_temp.h54(5402), pg_temp.fx54('C'), pg_temp.fx54('C:tea'), pg_temp.fx54('C:hot'),
  pg_temp.fx54('C:van')));
select is(format('%s/%s', pg_temp.rv54('c-member', 'ok'), pg_temp.rv54('c-guest', 'ok')), 'true/true',
  'AC-B13 0054 seed (green on arrival): a member check-in and a guest visit at C with Ginger / Hot / Vanilla');
create temp table t54_snap (name text primary key, before text, after text);
grant select, insert, update on pg_temp.t54_snap to public;
create function pg_temp.visits54() returns uuid[] language sql stable as $$
  select array[(pg_temp.r54('c-member') ->> 'visitId')::uuid, (pg_temp.r54('c-guest') ->> 'visitId')::uuid] $$;
-- the reads compared before / after the menu writes
create function pg_temp.reads54() returns table (name text, v text) language plpgsql as $$
declare v_ids text := format('%L::uuid[]', pg_temp.visits54());
begin
  name := 'orders';
  v := pg_temp.read54('owner', format($s$
         select string_agg(format('%%s/%%s/%%s', o.kind, o.item_label, coalesce(o.temperature_label, '-')), ',' order by o.visit_id = (%s)[1] desc, o.kind)
           from public.orders o where o.visit_id = any (%s) $s$, v_ids, v_ids));
  return next;
  name := 'staff_queue (S)';
  v := pg_temp.read54('S', format($s$
         select string_agg(format('%%s/%%s/%%s', q.tea_label, q.temperature_label, q.shake_label), ',' order by q.visit_kind)
           from public.staff_queue q where q.visit_id = any (%s) $s$, v_ids));
  return next;
  name := 'my_visits (M)';
  v := pg_temp.read54('M', format($s$
         select string_agg(format('%%s/%%s/%%s', m.tea_label, m.temperature_label, m.shake_label), ',')
           from public.my_visits m where m.visit_id = any (%s) $s$, v_ids));
  return next;
  name := 'console_audit_events (CA)';
  v := pg_temp.read54('CA', format($s$
         select string_agg(format('%%s/%%s/%%s/%%s', a.action, a.after ->> 'tea_code', a.after ->> 'temperature_code', a.after ->> 'shake_code'), ',' order by a.action)
           from public.console_audit_events a where a.object_id = any (%s) $s$, v_ids));
  return next;
  name := 'tv_board (anon)';
  v := pg_temp.read54('anon', $s$ select string_agg(format('%s:%s:%s:%s:%s', t.token_no, t.kind, t.state, t.queued_at, t.state_changed_at), ',' order by t.token_no, t.kind)
                                    from public.tv_board('e2e-m54-c') t $s$);
  return next;
end $$;
insert into pg_temp.t54_snap (name, before) select r.name, r.v from pg_temp.reads54() r;

-- CA renames Ginger → 'Ginger lemon', Hot → 'Warm', deactivates Vanilla
select pg_temp.save54('c-r1', format('select public.admin_rename_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, ''Ginger'', ''Ginger lemon'')',
  pg_temp.fx54('CA'), pg_temp.k54(5411), pg_temp.h54(5411), pg_temp.fx54('C'), pg_temp.fx54('C:tea')));
select pg_temp.save54('c-r2', format('select public.admin_rename_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, ''Hot'', ''Warm'')',
  pg_temp.fx54('CA'), pg_temp.k54(5412), pg_temp.h54(5412), pg_temp.fx54('C'), pg_temp.fx54('C:hot')));
select pg_temp.save54('c-d1', pg_temp.q54('active', 'CA', 5413, 'C', 'C:van', false));
select is(format('%s,%s,%s | %s', pg_temp.rv54('c-r1', 'ok'), pg_temp.rv54('c-r2', 'ok'), pg_temp.rv54('c-d1', 'ok'), pg_temp.cstate54()),
  'true,true,true | Ginger lemon,Warm,Vanilla:f',
  'AC-B13 0054: CA renames Ginger → Ginger lemon and Hot → Warm, deactivates Vanilla at C');
update pg_temp.t54_snap s set after = r.v from pg_temp.reads54() r where r.name = s.name;
select is(format('%s | menu=%s', s.after, pg_temp.cstate54()),
          format('%s | menu=Ginger lemon,Warm,Vanilla:f', x.want),
          format('AC-B13 0054 %s after the rename / deactivation: the old labels (D-46 snapshot)', s.name))
  from pg_temp.t54_snap s
  join (values
    ('orders', 'tea/Ginger/Hot,shake/Vanilla/-,tea/Ginger/Hot,shake/Vanilla/-'),
    ('staff_queue (S)', 'Ginger/Hot/Vanilla,Ginger/Hot/Vanilla'),
    ('my_visits (M)', 'Ginger/Hot/Vanilla'),
    ('console_audit_events (CA)', 'visit.checked_in/e2e-m54-tea/e2e-m54-hot/e2e-m54-van,visit.guest_created/e2e-m54-tea/e2e-m54-hot/e2e-m54-van')
  ) as x(name, want) on x.name = s.name
 order by s.name;
select is(format('same=%s rows=%s | menu=%s', (s.after = s.before)::text, (s.after <> '<null>')::text, pg_temp.cstate54()),
  'same=true rows=true | menu=Ginger lemon,Warm,Vanilla:f',
  'AC-B13 0054 tv_board (anon): output identical before and after the menu writes (no labels on the TV)')
  from pg_temp.t54_snap s where s.name = 'tv_board (anon)';
select pg_temp.save54('c-member2', pg_temp.ck_ci('u68', 5421, 'C', 'tea', 'hot', 'straw'));
select is(format('%s/%s/%s', pg_temp.rv54('c-member2', 'ok'), pg_temp.r54('c-member2') -> 'tea' ->> 'label',
                 pg_temp.r54('c-member2') -> 'tea' ->> 'temperatureLabel'),
  'true/Ginger lemon/Warm',
  'AC-B13 0054: an order accepted after the rename carries the new labels (Ginger lemon, Warm)');

-- AC-B14 the phone's menu read and the writers at C (5) -------------------------------------------------------------
-- the exact query of apps/mobile/src/lib/menu.ts (active items of the center, order by kind, sort_order), as M
create function pg_temp.phone54() returns text language sql immutable as $q$
  select $s$ select string_agg(m.kind || ':' || m.label, ',' order by m.kind, m.sort_order)
               from public.menu_items m where m.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'C') and m.is_active $s$ $q$;
select is(pg_temp.read54('M', pg_temp.phone54()),
  'tea_flavor:Ginger lemon,tea_flavor:Lemon,tea_temperature:Warm,tea_temperature:Cold,shake:Strawberry',
  'AC-B14 0054: as M, the phone''s menu read no longer returns the deactivated Vanilla (and shows the renames)');
select pg_temp.save54('c-o1', format('select public.admin_reorder_menu_items(%L::uuid, %L::uuid, %L::text, %L::uuid, ''tea_flavor''::public.menu_item_kind, %L::uuid[], %L::uuid[])',
  pg_temp.fx54('CA'), pg_temp.k54(5431), pg_temp.h54(5431), pg_temp.fx54('C'), array[pg_temp.fx54('C:tea'), pg_temp.fx54('C:lemon')],
  array[pg_temp.fx54('C:lemon'), pg_temp.fx54('C:tea')]));
select is(format('%s | %s', pg_temp.rv54('c-o1', 'ok'), pg_temp.read54('M', pg_temp.phone54())),
  'true | tea_flavor:Lemon,tea_flavor:Ginger lemon,tea_temperature:Warm,tea_temperature:Cold,shake:Strawberry',
  'AC-B14 0054: after CA moves Lemon up, the phone''s read returns the new order');
select pg_temp.save54('c-member3', pg_temp.ck_ci('u69', 5441, 'C', 'lemon', 'cold', 'van'));
select is(pg_temp.cell54('c-member3'), format('r=%s d=%s m=same', '{"ok": false, "code": "menu_item_unavailable"}'::jsonb, '[0,0,1,0,0]'::jsonb),
  'AC-B14 0054: member_check_in naming the deactivated Vanilla → menu_item_unavailable (existing code), no visit');
select pg_temp.save54('c-guest2', format(
  'select public.queue_create_guest_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, false, %L::uuid, %L::uuid)',
  pg_temp.fx54('S'), pg_temp.k54(5442), pg_temp.h54(5442), pg_temp.fx54('C'), pg_temp.fx54('C:lemon'), pg_temp.fx54('C:cold'),
  pg_temp.fx54('C:van')));
select is(pg_temp.cell54('c-guest2'), format('r=%s d=%s m=same', '{"ok": false, "code": "menu_item_unavailable"}'::jsonb, '[0,0,1,0,0]'::jsonb),
  'AC-B14 0054: queue_create_guest_visit naming the deactivated Vanilla → menu_item_unavailable, no visit');
select is(format('%s | %s', pg_temp.rv54('c-d1', 'ok'),
                 pg_temp.read54('S', $s$ select string_agg(m.label, ',' order by m.sort_order) from public.menu_items m
                                         where m.center_id = (select f.id from pg_temp.ck_fx f where f.label = 'C')
                                           and m.kind = 'shake' and m.is_active $s$)),
  'true | Strawberry',
  'AC-B14 0054: the staff app''s menu read (same query, as S) lists only Strawberry among shakes');

select * from finish();
rollback;
