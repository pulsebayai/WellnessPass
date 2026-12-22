-- 10 step S3 (10-M2 20261222000002_shake_ice_orders, Parts 6 and 7; D-68, D-66 amended): the Drinks-menu functions
-- with kind shake_ice, and ice_label on the three read views.
-- Spec: "Data model changes" M2 Part 6 (admin_set_menu_item_active: `and v_item.kind <> 'shake_ice'` in the
-- last_active_item branch; nothing else changes), Part 7 (staff_queue / staff_unserved_visits gain ice_label after
-- visit_kind, my_visits after refunded; security_invoker and grants re-stated); AC-12, AC-13; Test strategy §1 rows
-- AC-12 / AC-13; plan.md S3 and rule T-1 (new columns pinned by name: presence + type, never position or count —
-- position and count stay pinned by the edited exact lists in 0038 cols05 and 0029 my_visits).
-- Expected:
--   AC-12: deactivating the only active shake_ice item of a center → {ok:true, itemId, isActive:false, sortOrder} and
--     exactly one menu.item_deactivated audit row (after {is_active:false, kind:'shake_ice', code, label}); the other
--     three kinds keep last_active_item ({ok:false, code:'last_active_item', kind}). Reactivate, add, name_taken (ASCII
--     fold, trimmed), rename (state_changed on a stale expectedLabel, then ok), reorder (state_changed on a stale
--     expectedItemIds, then ok), menu_full at the 51st item and the class-8 lock key apply to shake_ice exactly as to
--     the other kinds (08-B bodies; guards, ok before and after M2).
--   AC-13: ice_label text present by name on staff_queue, staff_unserved_visits, my_visits; security_invoker; SELECT
--     authenticated + service_role, nothing for PUBLIC / anon; a no-ice visit reads ice_label null in staff_queue and
--     my_visits (row sets unchanged for no-ice data).
-- Calls run as service_role (as console-admin / member-checkin) through pg_temp.call59: any error (incl. 42883) →
-- {"raised": sqlstate, …}; view reads catch their own errors: a missing column is one not-ok line, never a file abort.
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only). pgTAP personas +91 90000 030nn (ck_user): u60
-- platform admin (no center role), u61 staff at C, u62 member at C (balance 5). Centers (fresh, "E2E I59 …", slugs
-- e2e-i59-*): A (one active item of each of the four kinds), B (50 shake_ice items, for the cap), C (no ice item).
-- Menu labels "E2E I59 …" (menu text). In-transaction, rolled back; no fixture user, center, menu or wallet is read
-- or written.
-- Red before 10-M2 (CI db): the shake_ice deactivation line (answer {ok:false, code:'last_active_item',
-- kind:'shake_ice'}, item still active, no audit row) and the reactivation line (no_change: the item never went
-- inactive); the three ice_label column lines ('missing'); the two no-ice view-row lines (raised 42703 column
-- "ice_label" does not exist). Guards (ok before and after): the three other-kind last_active_item lines, add,
-- name_taken, both rename lines, both reorder lines, menu_full, the class-8 lock line and the three view
-- security/grant lines.
begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

\ir test-utils/checkin_prelude_04.psql

-- setup (owner) -----------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('A', 'e2e-i59-a', 'E2E I59 A', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('B', 'e2e-i59-b', 'E2E I59 B', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('C', 'e2e-i59-c', 'E2E I59 C', 'Asia/Kolkata', true);
end $$;
select pg_temp.ck_item(c, 'tea', 'tea_flavor', 'e2e-i59-ginger', 'E2E I59 Ginger', true),
       pg_temp.ck_item(c, 'hot', 'tea_temperature', 'e2e-i59-hot', 'E2E I59 Hot', true),
       pg_temp.ck_item(c, 'shake', 'shake', 'e2e-i59-vanilla', 'E2E I59 Vanilla', true)
  from unnest(array['A', 'C']) as c;
select pg_temp.ck_item('A', 'ice1', 'shake_ice', 'e2e-i59-with', 'E2E I59 With ice', true);
insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
select pg_temp.ck('B'), 'shake_ice', 'e2e-i59-f-' || n, 'E2E I59 Fill ' || n, n - 1, true from generate_series(1, 50) n;
select pg_temp.ck_user(60), pg_temp.ck_user(61), pg_temp.ck_member(62, 'C', 5);
insert into public.role_assignments (user_id, role, center_id) values
  (pg_temp.ck('u60'), 'platform_admin', null),
  (pg_temp.ck('u61'), 'staff', pg_temp.ck('C'));

-- helpers -----------------------------------------------------------------------------------------------------------
-- one statement returning one jsonb, as service_role with service-role claims, then deferred checks forced and
-- deferred again (owner); any error → {"raised": sqlstate, "message": …}
create function pg_temp.call59(p_sql text) returns jsonb language plpgsql as $$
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
-- the four admin calls as u60 (platform admin) with key n
create function pg_temp.act59(p_key int, p_item text, p_active boolean) returns text language sql stable as $$
  select format('select public.admin_set_menu_item_active(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::boolean)',
                pg_temp.ck('u60'), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key),
                (select i.center_id from public.menu_items i where i.id = pg_temp.ck(p_item)), pg_temp.ck(p_item),
                p_active) $$;
create function pg_temp.add59(p_key int, p_center text, p_label text) returns text language sql stable as $$
  select format('select public.admin_add_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, ''shake_ice'', %L::text)',
                pg_temp.ck('u60'), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key), pg_temp.ck(p_center), p_label) $$;
create function pg_temp.ren59(p_key int, p_item uuid, p_expected text, p_label text) returns text language sql stable as $$
  select format('select public.admin_rename_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                pg_temp.ck('u60'), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key), pg_temp.ck('A'), p_item, p_expected,
                p_label) $$;
create function pg_temp.ord59(p_key int, p_expected uuid[], p_ids uuid[]) returns text language sql stable as $$
  select format('select public.admin_reorder_menu_items(%L::uuid, %L::uuid, %L::text, %L::uuid, ''shake_ice'', '
                '%L::uuid[], %L::uuid[])',
                pg_temp.ck('u60'), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key), pg_temp.ck('A'), p_expected, p_ids) $$;
-- A's shake_ice ids in page order (sort_order, id) and reversed
create function pg_temp.ice_ids59(p_desc boolean) returns uuid[] language sql stable as $$
  select case when p_desc
    then (select array_agg(i.id order by i.sort_order desc, i.id desc) from public.menu_items i
           where i.center_id = pg_temp.ck('A') and i.kind = 'shake_ice')
    else (select array_agg(i.id order by i.sort_order, i.id) from public.menu_items i
           where i.center_id = pg_temp.ck('A') and i.kind = 'shake_ice') end $$;
-- audit rows under key n as [{action, after}] (owner)
create function pg_temp.aud59(p_key int) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((select jsonb_agg(jsonb_build_object('action', a.action, 'after', a.after) order by a.id)
                     from public.audit_events a where a.request_id = pg_temp.ck_k(p_key)), '[]'::jsonb);
end $$;
create function pg_temp.active59(p_item uuid) returns boolean language sql stable as $$
  select i.is_active from public.menu_items i where i.id = p_item $$;
-- ice_label of the row of one visit (request key n) in a view, read as a persona; '<no row>' / '<null>' / 'raised …'
create function pg_temp.view59(p_user text, p_view text, p_key int) returns text language plpgsql as $$
declare v_visit uuid; v text; n int;
begin
  perform pg_temp.ck_owner();
  select x.id into v_visit from public.visits x where x.request_id = pg_temp.ck_k(p_key);
  perform pg_temp.ck_as(pg_temp.ck(p_user));
  begin
    execute format('select count(*)::int, max(ice_label) from public.%I where visit_id = %L', p_view, v_visit) into n, v;
  exception when others then
    perform pg_temp.ck_owner();
    return 'raised ' || sqlstate || ' ' || sqlerrm;
  end;
  perform pg_temp.ck_owner();
  return case when n = 0 then '<no row>' when n > 1 then format('rows=%s', n) else coalesce(v, '<null>') end;
end $$;
-- privilege list of one role on a relation (comma-separated, sorted)
create function pg_temp.priv59(p_rel text, p_role text) returns text language sql stable as $$
  select coalesce((select string_agg(pr, ',' order by pr collate "C")
                     from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) pr
                    where has_table_privilege(p_role, to_regclass(p_rel), pr)), '') $$;

-- AC-12 last active item: shake_ice exempt, the other kinds unchanged (5) ------------------------------------------
create temp table t59 (k text primary key, j jsonb);
insert into pg_temp.t59 values ('deact', pg_temp.call59(pg_temp.act59(1, 'A:ice1', false)));
select is(
  jsonb_build_object('r', (select j from pg_temp.t59 where k = 'deact'), 'active', pg_temp.active59(pg_temp.ck('A:ice1')),
                     'audit', pg_temp.aud59(1)),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'itemId', pg_temp.ck('A:ice1'), 'isActive', false, 'sortOrder', 1),
    'active', false,
    'audit', jsonb_build_array(jsonb_build_object('action', 'menu.item_deactivated',
               'after', jsonb_build_object('is_active', false, 'kind', 'shake_ice', 'code', 'e2e-i59-with',
                                           'label', 'E2E I59 With ice')))),
  '0059 AC-12: deactivating the only active shake_ice item → ok, item inactive, one menu.item_deactivated row (ice no longer offered)');
select is(pg_temp.call59(pg_temp.act59(1 + x.i, x.item, false)),
  jsonb_build_object('ok', false, 'code', 'last_active_item', 'kind', x.kind),
  format('guard 0059 AC-12: deactivating the only active %s item still → last_active_item', x.kind))
  from (values (1, 'A:tea', 'tea_flavor'), (2, 'A:hot', 'tea_temperature'), (3, 'A:shake', 'shake')) as x(i, item, kind)
 order by x.i;
select is(pg_temp.call59(pg_temp.act59(5, 'A:ice1', true)),
  jsonb_build_object('ok', true, 'itemId', pg_temp.ck('A:ice1'), 'isActive', true, 'sortOrder', 0),
  '0059 AC-12: reactivating the shake_ice item → ok, to the end of its kind (sortOrder 0: no other ice item yet)');

-- AC-12 the 08-B rules on shake_ice (guards) (8) ---------------------------------------------------------------------
insert into pg_temp.t59 values ('add', pg_temp.call59(pg_temp.add59(6, 'A', 'E2E I59 Lots of ice')));
select is(
  jsonb_build_object('r', (select j - 'itemId' - 'sortOrder' from pg_temp.t59 where k = 'add'),
                     'audit', (select jsonb_agg(jsonb_build_object('action', e ->> 'action', 'kind', e -> 'after' ->> 'kind'))
                                 from jsonb_array_elements(pg_temp.aud59(6)) e)),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'kind', 'shake_ice', 'code', 'e2e-i59-lots-of-ice', 'label', 'E2E I59 Lots of ice',
                            'isActive', true),
    'audit', jsonb_build_array(jsonb_build_object('action', 'menu.item_added', 'kind', 'shake_ice'))),
  'guard 0059 AC-12: menu.add kind shake_ice → ok (generated code; sortOrder not pinned here: it follows the reactivation above), one menu.item_added row');
select is(pg_temp.call59(pg_temp.add59(7, 'A', ' e2e i59 LOTS OF ICE ')) ->> 'code', 'name_taken',
  'guard 0059 AC-12: adding the same shake_ice label in another ASCII case (trimmed) → name_taken');
select is(pg_temp.call59(pg_temp.ren59(8, ((select j from pg_temp.t59 where k = 'add') ->> 'itemId')::uuid,
                                        'E2E I59 Stale', 'E2E I59 Extra ice')) ->> 'code', 'state_changed',
  'guard 0059 AC-12: renaming a shake_ice item with a stale expectedLabel → state_changed');
select is(pg_temp.call59(pg_temp.ren59(9, ((select j from pg_temp.t59 where k = 'add') ->> 'itemId')::uuid,
                                        'E2E I59 Lots of ice', 'E2E I59 Extra ice')) ->> 'ok', 'true',
  'guard 0059 AC-12: renaming a shake_ice item with the label the page saw → ok');
select is(pg_temp.call59(pg_temp.ord59(10, pg_temp.ice_ids59(true), pg_temp.ice_ids59(true))) ->> 'code', 'state_changed',
  'guard 0059 AC-12: reordering shake_ice with a stale expectedItemIds → state_changed');
select is(pg_temp.call59(pg_temp.ord59(11, pg_temp.ice_ids59(false), pg_temp.ice_ids59(true))) ->> 'ok', 'true',
  'guard 0059 AC-12: reordering shake_ice with the order the page saw → ok');
select is(pg_temp.call59(pg_temp.add59(12, 'B', 'E2E I59 Fill 51')),
  jsonb_build_object('ok', false, 'code', 'menu_full', 'kind', 'shake_ice', 'limit', 50),
  'guard 0059 AC-12: the 51st shake_ice item of a center → menu_full (cap 50 per kind, inactive included)');
select is(
  format('held=%s disjoint=%s',
         exists (select 1 from pg_locks l
                  where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.classid = 8 and l.objsubid = 2
                    and l.objid = hashtext(pg_temp.ck('A')::text || ':shake_ice')::oid)::text,
         (hashtext(pg_temp.ck('A')::text || ':shake_ice') <> hashtext(pg_temp.ck('A')::text || ':shake'))::text),
  'held=true disjoint=true',
  'guard 0059 AC-12: shake_ice writes take the class-8 key of (center, shake_ice), disjoint from the shake key');

-- AC-13 ice_label on the three views, by name (rule T-1) (3) ---------------------------------------------------------
select is(
  coalesce((select regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', '')
              from pg_attribute a
             where a.attrelid = to_regclass('public.' || x.v) and a.attname = 'ice_label' and a.attnum > 0
               and not a.attisdropped), 'missing'),
  'text',
  format('0059 AC-13: %s has a column ice_label of type text (presence by name)', x.v))
  from (values (1, 'staff_queue'), (2, 'staff_unserved_visits'), (3, 'my_visits')) as x(i, v)
 order by x.i;

-- AC-13 security_invoker and grants re-stated (guards) (3) -----------------------------------------------------------
select is(
  format('security_invoker=%s public={%s} anon={%s} authenticated={%s} service_role={%s}',
         coalesce((select ('security_invoker=true' = any (coalesce(c.reloptions, '{}')))::text
                     from pg_class c where c.oid = to_regclass('public.' || x.v)), 'missing'),
         pg_temp.priv59('public.' || x.v, 'public'), pg_temp.priv59('public.' || x.v, 'anon'),
         pg_temp.priv59('public.' || x.v, 'authenticated'), pg_temp.priv59('public.' || x.v, 'service_role')),
  'security_invoker=true public={} anon={} authenticated={SELECT} service_role={SELECT}',
  format('guard 0059 AC-13: %s security_invoker, SELECT authenticated + service_role only', x.v))
  from (values (1, 'staff_queue'), (2, 'staff_unserved_visits'), (3, 'my_visits')) as x(i, v)
 order by x.i;

-- AC-13 a no-ice visit reads ice_label null (2) ----------------------------------------------------------------------
insert into pg_temp.t59 values ('ci', pg_temp.call59(pg_temp.ck_ci('u62', 20, 'C', 'tea', 'hot', 'shake')));
select is(pg_temp.view59('u61', 'staff_queue', 20), '<null>',
  '0059 AC-13: staff_queue (staff at C) lists the no-ice visit once, ice_label null');
select is(pg_temp.view59('u62', 'my_visits', 20), '<null>',
  '0059 AC-13: my_visits (the member) lists the no-ice visit once, ice_label null');

select * from finish();
rollback;
