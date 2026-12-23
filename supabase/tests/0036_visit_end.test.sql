-- 05 visit end (D-54, owner R-1 / R-8). Spec: AC-14 (lazy end in check-in), AC-16 (04 behaviour unchanged; catalog
-- half), AC-21 (the visit.day_closed system row), Data model → "M2 functions" (private.day_close_visit, the
-- member_check_in lazy-close block), Test strategy §1 rows 14 and 21. Built up across steps:
--   part 1 (A10, this part): public.member_check_in closes an `active` visit of an earlier service day of the same
--     membership before the 04 accept; private.day_close_visit(uuid, text) called directly by the owner;
--     catalog: among the functions of public/private only member_check_in inserts into public.visits.
--   part 2 (A13): private.close_stale_visits() (scheduled close, AC-15), appended at the end with its own header
--     (25 lines; plan 42 → 67).
-- Stale visit V1 (H-5, plan A10): an owner insert in this transaction with service_day =
-- private.service_day(center timezone, now()) − 1 plus its tea order, shake order and −1 debit (the D-45 debit rule
-- allows it: active visit inserted in the same transaction, active membership, active center), then walked through
-- allowed 05 edges for the tea-completed / tea-served shapes. One scenario uses the timezone trick instead (Test
-- strategy §8): a real check-in at a Pacific/Pago_Pago (UTC−11) center, then, as owner, the center timezone set to
-- Pacific/Kiritimati (UTC+14), so the real 04 visit's day is before the center's current day. No fake clock: now() is
-- fixed for the transaction, so "yesterday" never flips mid-file.
-- Expected (spec AC-14, M2):
--   * the check-in closes V1 under the membership lock (after the center FOR SHARE, before the token lock): open
--     orders (locked/queued/preparing) → cancelled with cancelled_at, a served / completed tea kept, V1 cancelled with
--     end_reason day_closed and ended_at; one audit row {actor_id null, actor_role system, action visit.day_closed,
--     object_type visit, object_id V1, center_id, reason null, request_id null, before {status:'active', tea_state,
--     shake_state}, after {status:'cancelled', end_reason:'day_closed', tea_state, shake_state, token_no,
--     service_day, source:'check_in'}} (exact jsonb); then exactly the 04 accept: new visit, today's token, 1 debit,
--     balance SUM − 1, 1 visit.checked_in row; V1's debit kept, 0 refund rows (D-03). Row deltas [visits, orders,
--     credit_ledger, audit_events, idempotency_keys] of the call: [1,2,1,2,1].
--   * refused after the close (no_credits, menu_item_unavailable): V1 closed + 1 day_closed row + the stored refusal:
--     [0,0,0,1,1] (R-8).
--   * same-day active visit → active_visit_exists (04), nothing closed: [0,0,0,0,1]; paused membership →
--     membership_paused [0,0,0,0,1], inactive center → center_inactive (step 3, not stored) [0,0,0,0,0]; V1 still
--     active in both.
--   * private.day_close_visit(p_visit_id, p_source): p_source 'check_in' | 'schedule', anything else raises and writes
--     nothing; 'schedule' writes after.source 'schedule'.
-- Calls run as service_role with service-role claims (pg_temp.call36, as member-checkin), then H-4: every deferred
-- check forced (`set constraints all immediate`) and deferred again, so a broken visit/order/debit shape fails on that
-- line. Any error → {"raised": sqlstate, "message": …} with the call's effects rolled back: no case aborts the file
-- (tester A-5), a missing function is a not-ok line.
-- 11 A5 (E-5): the tea-served / tea-done walks set an owner at the start and pass `ready` (stale36, seed36); the
-- AC-18 ready/owner cases of the closers are in 0064.
-- Fixtures: test-utils/checkin_prelude_04.psql only (helpers; it writes nothing on load). pgTAP personas
-- +91 90000 03060–03069 (ck_user 60–69), centers "E2E Vend G/H/P" (e2e-vend-*), menus "E2E Vend …"; in-transaction,
-- rolled back (H-1). No fixture user, center or wallet is read or written.
-- Red before A10 (A9 built; CI db): the stale-visit check-ins return the 04 code active_visit_exists {visitId = V1,
--   tokenNo, centerName} (stored, [0,0,0,0,1]) instead of closing V1: every accept / no_credits /
--   menu_item_unavailable / timezone-trick line and their V1-row, audit, ledger and stored-response lines are not ok
--   (V1 stays active, 0 day_closed rows); the day_close_visit existence line (to_regprocedure null) and the two
--   direct-call lines (42883 `function private.day_close_visit(uuid, text) does not exist`).
-- Guards (green before A10): the same-day active_visit_exists case, the paused and inactive-center cases (V1 still
--   active), the two setup accepts, the timezone-trick day guard, the AC-16 catalog line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(67);

\ir test-utils/checkin_prelude_04.psql

-- helpers -----------------------------------------------------------------------------------------------------------
-- one statement returning one jsonb, as service_role with service-role claims, then H-4 as the owner. Any error →
-- {"raised": sqlstate, "message": …}, the call's effects rolled back (never an abort).
create function pg_temp.call36(p_sql text) returns jsonb language plpgsql as $$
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

-- {"r": response, "d": [Δvisits, Δorders, Δcredit_ledger, Δaudit_events, Δidempotency_keys]}
create function pg_temp.run36(p_sql text) returns jsonb language plpgsql as $$
declare b int[]; a int[]; r jsonb;
begin
  perform pg_temp.ck_owner();
  b := pg_temp.ck_counts();
  r := pg_temp.call36(p_sql);
  a := pg_temp.ck_counts();
  return jsonb_build_object('r', r, 'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]));
end $$;

-- results by name
create temp table t36_r (name text primary key, j jsonb);
create function pg_temp.r36(p_name text) returns jsonb language sql stable as $$
  select j -> 'r' from pg_temp.t36_r where name = p_name $$;
create function pg_temp.d36(p_name text) returns jsonb language sql stable as $$
  select j -> 'd' from pg_temp.t36_r where name = p_name $$;
create function pg_temp.save36(p_name text, p_sql text) returns void language plpgsql as $$
begin
  insert into pg_temp.t36_r (name, j) values (p_name, pg_temp.run36(p_sql));
end $$;
-- {r, d} with the response minus acceptedAt (null unless an object)
create function pg_temp.rd36(p_name text) returns jsonb language sql stable as $$
  select jsonb_build_object('r', case when jsonb_typeof(j -> 'r') = 'object' then (j -> 'r') - 'acceptedAt' end,
                            'd', j -> 'd')
    from pg_temp.t36_r where name = p_name $$;
create function pg_temp.exp36(p_r jsonb, p_d text) returns jsonb language sql immutable as $$
  select jsonb_build_object('r', p_r, 'd', p_d::jsonb) $$;

-- tea flavor 'tea', temperature 'hot', shake given (key of the center's items), Surprise me off
create function pg_temp.ci36(p_user int, p_key int, p_center text, p_shake text default 'shake') returns text
language sql stable as $$
  select pg_temp.ck_ci('u' || p_user, p_key, p_center, 'tea', 'hot', p_shake, false, 1000, null) $$;

-- stale visit V1 of member n at a center (owner insert; service day = center-local today − 1; token p_token) with
-- tea queued + shake locked + its −1 debit, then walked through allowed edges:
--   'fresh'  tea queued, shake locked · 'tea_served' tea served, shake locked · 'tea_done' tea completed, shake queued
-- labels: v:<label>, o:<label>:tea, o:<label>:shake, e:<label>
create function pg_temp.stale36(p_label text, p_n int, p_center text, p_token int, p_shape text) returns uuid
language plpgsql as $$
declare
  v_m uuid := pg_temp.ck('m' || p_n || '@' || p_center);
  v_u uuid := pg_temp.ck('u' || p_n);
  v_c uuid := pg_temp.ck(p_center);
  v_v uuid := md5('e2e-vend-visit-' || p_label)::uuid;
  v_t uuid := md5('e2e-vend-tea-' || p_label)::uuid;
  v_s uuid := md5('e2e-vend-shake-' || p_label)::uuid;
  v_e uuid := md5('e2e-vend-debit-' || p_label)::uuid;
  v_tz text;
begin
  perform pg_temp.ck_owner();
  select c.timezone into v_tz from public.centers c where c.id = v_c;
  insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id)
  values (v_v, v_m, v_u, v_c, private.service_day(v_tz, now()) - 1, p_token, gen_random_uuid());
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label)
  select v_t, v_v, v_u, v_c, 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label
    from public.menu_items f, public.menu_items t
   where f.id = pg_temp.ck(p_center || ':tea') and t.id = pg_temp.ck(p_center || ':hot');
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label)
  select v_s, v_v, v_u, v_c, 'shake', 'locked', s.id, s.code, s.label
    from public.menu_items s where s.id = pg_temp.ck(p_center || ':shake');
  insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, visit_id)
  values (v_e, v_m, v_u, v_c, 'debit', -1, v_v);
  if p_shape in ('tea_served', 'tea_done') then
    -- 11 A5 (E-5): the start sets an owner (orders: owner required) and the tea passes `ready`; the pre-11 walk is
    -- taken only while the A5 cut-over is absent (marker: CHECK orders_owner_shape), so the setup never aborts the file
    update public.orders set state = 'preparing', owner_id = gen_random_uuid() where id = v_t;
    if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
      update public.orders set state = 'ready' where id = v_t;
    end if;
    update public.orders set state = 'served' where id = v_t;
  end if;
  if p_shape = 'tea_done' then
    update public.orders set state = 'completed' where id = v_t;
    update public.orders set state = 'queued' where id = v_s;
  end if;
  insert into pg_temp.ck_fx (label, id) values
    ('v:' || p_label, v_v), ('o:' || p_label || ':tea', v_t), ('o:' || p_label || ':shake', v_s),
    ('e:' || p_label, v_e);
  -- H-4: the seeded visit must already be complete and consistent
  set constraints all immediate;
  set constraints all deferred;
  return v_v;
end $$;

-- safe uuid cast (a malformed field is a failed case, not an aborted file)
create function pg_temp.uuid36(p text) returns uuid language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;

create function pg_temp.tsn36(p timestamptz) returns text language sql stable as $$
  select case when p is null then 'null' when p = now() then 'now' else 'old' end $$;

-- a visit's state (owner): orders, cancelled_at of each order, status / end_reason / ended_at
create function pg_temp.vrow36(p_visit uuid) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select format('tea=%s shake=%s visit=%s/%s ended=%s tea_cx=%s shake_cx=%s',
                t.state, s.state, x.status, coalesce(x.end_reason::text, 'null'), pg_temp.tsn36(x.ended_at),
                pg_temp.tsn36(t.cancelled_at), pg_temp.tsn36(s.cancelled_at))
    into v
    from public.visits x
    left join public.orders t on t.visit_id = x.id and t.kind = 'tea'
    left join public.orders s on s.visit_id = x.id and s.kind = 'shake'
   where x.id = p_visit;
  return coalesce(v, '<no visit>');
end $$;

-- the visit.day_closed audit rows of a visit (owner), as a jsonb array of their audited columns
create function pg_temp.aud36(p_visit uuid) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                        'object_type', a.object_type, 'object_id', a.object_id,
                                        'center_id', a.center_id, 'reason', a.reason, 'request_id', a.request_id,
                                        'before', a.before, 'after', a.after) order by a.id)
      from public.audit_events a where a.action = 'visit.day_closed' and a.object_id = p_visit), '[]'::jsonb);
end $$;

-- the expected one-row array (spec M2 day_close_visit): before/after from the given states, token and day from V1
create function pg_temp.expaud36(p_visit uuid, p_tea_before text, p_shake_before text, p_tea_after text,
                                 p_shake_after text, p_source text) returns jsonb language plpgsql as $$
declare x record;
begin
  perform pg_temp.ck_owner();
  select v.center_id, v.token_no, v.service_day into x from public.visits v where v.id = p_visit;
  return jsonb_build_array(jsonb_build_object(
    'actor_id', null, 'actor_role', 'system', 'action', 'visit.day_closed', 'object_type', 'visit',
    'object_id', p_visit, 'center_id', x.center_id, 'reason', null, 'request_id', null,
    'before', jsonb_build_object('status', 'active', 'tea_state', p_tea_before, 'shake_state', p_shake_before),
    'after', jsonb_build_object('status', 'cancelled', 'end_reason', 'day_closed', 'tea_state', p_tea_after,
                                'shake_state', p_shake_after, 'token_no', x.token_no, 'service_day', x.service_day,
                                'source', p_source)));
end $$;

-- ledger of a membership: SUM, debits on V1, debits on other visits, refund rows
create function pg_temp.led36(p_n int, p_center text, p_visit uuid) returns text language plpgsql as $$
declare v_m uuid := pg_temp.ck('m' || p_n || '@' || p_center);
begin
  perform pg_temp.ck_owner();
  return format('sum=%s v1_debits=%s other_debits=%s refunds=%s',
    pg_temp.ck_balance(v_m),
    (select count(*) from public.credit_ledger e where e.membership_id = v_m and e.entry_type = 'debit' and e.visit_id = p_visit),
    (select count(*) from public.credit_ledger e where e.membership_id = v_m and e.entry_type = 'debit' and e.visit_id <> p_visit),
    (select count(*) from public.credit_ledger e where e.membership_id = v_m and e.entry_type = 'refund'));
end $$;

-- the membership's visit other than V1 (the new one), or null
create function pg_temp.new36(p_n int, p_center text, p_visit uuid) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.ck_owner();
  select x.id into v from public.visits x
   where x.membership_id = pg_temp.ck('m' || p_n || '@' || p_center) and x.id <> p_visit
   order by x.token_no desc limit 1;
  return v;
end $$;

-- stored idempotency response of (user n, key n)
create function pg_temp.stored36(p_n int, p_key int) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.ck_owner();
  select i.response into v from public.idempotency_keys i
   where i.actor_id = pg_temp.ck('u' || p_n) and i.key = pg_temp.ck_k(p_key) and i.request_hash = pg_temp.ck_h(p_key);
  return v;
end $$;

-- direct owner call of private.day_close_visit: 'ok' | 'raised <sqlstate>' (effects of a raise rolled back)
create function pg_temp.dcv36(p_visit uuid, p_source text) returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  begin
    execute format('select private.day_close_visit(%L::uuid, %L::text)', p_visit, p_source);
    set constraints all immediate;
    set constraints all deferred;
    return 'ok';
  exception when others then
    return 'raised ' || sqlstate;
  end;
end $$;

-- setup (owner) ------------------------------------------------------------------------------------------------------
do $$
declare v_m66 uuid; v_h uuid;
begin
  perform pg_temp.ck_center('G', 'e2e-vend-g', 'E2E Vend G', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('H', 'e2e-vend-h', 'E2E Vend H', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('P', 'e2e-vend-p', 'E2E Vend P', 'Pacific/Pago_Pago', true);   -- UTC−11
  perform pg_temp.ck_item('G', 'tea',      'tea_flavor',      'e2e-vend-ginger',  'E2E Vend Ginger',  true);
  perform pg_temp.ck_item('G', 'hot',      'tea_temperature', 'e2e-vend-warm',    'E2E Vend Warm',    true);
  perform pg_temp.ck_item('G', 'shake',    'shake',           'e2e-vend-vanilla', 'E2E Vend Vanilla', true);
  perform pg_temp.ck_item('G', 'shakeoff', 'shake',           'e2e-vend-mango',   'E2E Vend Mango',   false);
  perform pg_temp.ck_item('H', 'tea',      'tea_flavor',      'e2e-vend-ginger',  'E2E Vend Ginger H',  true);
  perform pg_temp.ck_item('H', 'hot',      'tea_temperature', 'e2e-vend-warm',    'E2E Vend Warm H',    true);
  perform pg_temp.ck_item('H', 'shake',    'shake',           'e2e-vend-vanilla', 'E2E Vend Vanilla H', true);
  perform pg_temp.ck_item('P', 'tea',      'tea_flavor',      'e2e-vend-ginger',  'E2E Vend Ginger P',  true);
  perform pg_temp.ck_item('P', 'hot',      'tea_temperature', 'e2e-vend-warm',    'E2E Vend Warm P',    true);
  perform pg_temp.ck_item('P', 'shake',    'shake',           'e2e-vend-vanilla', 'E2E Vend Vanilla P', true);
  perform pg_temp.ck_member(60, 'G', 3);   -- accept after close (fresh V1)
  perform pg_temp.ck_member(61, 'G', 3);   -- accept after close (tea completed, shake queued)
  perform pg_temp.ck_member(62, 'G', 3);   -- accept after close (tea served, shake locked)
  perform pg_temp.ck_member(63, 'G', 1);   -- V1's debit leaves 0 → no_credits after close
  perform pg_temp.ck_member(64, 'G', 5);   -- menu_item_unavailable after close
  perform pg_temp.ck_member(65, 'G', 5);   -- same-day active visit
  perform pg_temp.ck_member(66, 'G', 5);   -- paused after V1
  perform pg_temp.ck_member(67, 'H', 5);   -- H deactivated after V1
  perform pg_temp.ck_member(68, 'P', 5);   -- timezone trick
  perform pg_temp.ck_member(69, 'G', 5);   -- direct day_close_visit
  perform pg_temp.stale36('60', 60, 'G', 7, 'fresh');
  perform pg_temp.stale36('61', 61, 'G', 8, 'tea_done');
  perform pg_temp.stale36('62', 62, 'G', 9, 'tea_served');
  perform pg_temp.stale36('63', 63, 'G', 10, 'fresh');
  perform pg_temp.stale36('64', 64, 'G', 11, 'fresh');
  perform pg_temp.stale36('66', 66, 'G', 12, 'fresh');
  perform pg_temp.stale36('67', 67, 'H', 1, 'fresh');
  perform pg_temp.stale36('69a', 69, 'G', 13, 'fresh');
  -- ids read into variables first (a pg_temp lookup inside an UPDATE's WHERE is not used here; 05 A4 note)
  v_m66 := pg_temp.ck('m66@G');
  v_h := pg_temp.ck('H');
  update public.center_memberships set status = 'paused', status_changed_at = now() where id = v_m66;
  update public.centers set is_active = false where id = v_h;
end $$;

-- AC-14: accept after the lazy close (fresh V1: tea queued, shake locked) -------------------------------------------
select pg_temp.save36('a60', pg_temp.ci36(60, 6001, 'G'));
select is(pg_temp.rd36('a60'),
  pg_temp.exp36(pg_temp.ck_expect_ok(pg_temp.new36(60, 'G', pg_temp.ck('v:60'))), '[1,2,1,2,1]'),
  'AC-14 stale V1 (tea queued, shake locked) → check-in accepted exactly as 04 (ok body of the new visit), deltas [1,2,1,2,1] (+1 day_closed, +1 checked_in audit)');
select is(pg_temp.vrow36(pg_temp.ck('v:60')),
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now',
  'AC-14 V1 closed: tea and shake cancelled (cancelled_at set), visit cancelled / day_closed, ended_at set');
select is(pg_temp.aud36(pg_temp.ck('v:60')),
  pg_temp.expaud36(pg_temp.ck('v:60'), 'queued', 'locked', 'cancelled', 'cancelled', 'check_in'),
  'AC-14/AC-21 exactly one visit.day_closed row: system actor (null id), null reason and request, before/after exact, source check_in');
select is(
  (select format('token=%s day_is_today=%s after_v1=%s status=%s tea=%s shake=%s',
                 v.token_no, (v.service_day = private.service_day('Asia/Kolkata', now()))::text,
                 (v.service_day > (select w.service_day from public.visits w where w.id = pg_temp.ck('v:60')))::text,
                 v.status, t.state, s.state)
     from public.visits v
     join public.orders t on t.visit_id = v.id and t.kind = 'tea'
     join public.orders s on s.visit_id = v.id and s.kind = 'shake'
    where v.id = pg_temp.new36(60, 'G', pg_temp.ck('v:60'))),
  'token=1 day_is_today=true after_v1=true status=active tea=queued shake=locked',
  'AC-14 the new visit: today''s first token, active, tea queued, shake locked');
select is(pg_temp.led36(60, 'G', pg_temp.ck('v:60')), 'sum=1 v1_debits=1 other_debits=1 refunds=0',
  'AC-14 balance SUM − 1 (3 − 1 − 1 = 1): V1''s debit kept, one new debit, no refund (D-03)');
select is(
  (select count(*)::int from public.audit_events a
    where a.action = 'visit.checked_in' and a.object_id = pg_temp.new36(60, 'G', pg_temp.ck('v:60'))
      and a.request_id = pg_temp.ck_k(6001) and a.actor_id = pg_temp.ck('u60') and a.actor_role = 'self'),
  1, 'AC-14 the 04 visit.checked_in row for the new visit (actor self, request_id = the key)');
select is(jsonb_build_object('ok', pg_temp.r36('a60') -> 'ok', 'same', pg_temp.stored36(60, 6001) = pg_temp.r36('a60')),
  jsonb_build_object('ok', true, 'same', true),
  'AC-14 the accept is stored under the key (stored response = returned ok response)');
select pg_temp.save36('a60:replay', pg_temp.ci36(60, 6001, 'G'));
select is(s.j, jsonb_build_object('same', true, 'd', '[0,0,0,0,0]'::jsonb, 'day_closed_rows', 1),
  'AC-14 replay of the same key → the stored response, nothing written, still one day_closed row')
  from (select jsonb_build_object('same', pg_temp.r36('a60:replay') = pg_temp.r36('a60'),
                                  'd', pg_temp.d36('a60:replay'),
                                  'day_closed_rows', jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:60')))) as j) s;
select is(
  (select format('active=%s v1_active=%s', count(*), count(*) filter (where v.id = pg_temp.ck('v:60')))
     from public.visits v where v.membership_id = pg_temp.ck('m60@G') and v.status = 'active'),
  'active=1 v1_active=0', 'AC-14 exactly one active visit for the membership afterwards, and it is not V1');
select pg_temp.ck_check('AC-14 visits_complete holds for every visit (forced immediate)');

-- AC-14: a served or completed tea is kept -------------------------------------------------------------------------
select pg_temp.save36('a61', pg_temp.ci36(61, 6101, 'G'));
select is(jsonb_build_object('ok', pg_temp.r36('a61') -> 'ok', 'tokenNo', pg_temp.r36('a61') -> 'tokenNo', 'd', pg_temp.d36('a61')),
  jsonb_build_object('ok', true, 'tokenNo', 2, 'd', '[1,2,1,2,1]'::jsonb),
  'AC-14 stale V1 (tea completed, shake queued) → accepted, token 2 (G''s day after 60), deltas [1,2,1,2,1]');
select is(pg_temp.vrow36(pg_temp.ck('v:61')),
  'tea=completed shake=cancelled visit=cancelled/day_closed ended=now tea_cx=null shake_cx=now',
  'AC-14 V1: completed tea kept, queued shake cancelled, visit cancelled / day_closed');
select is(pg_temp.aud36(pg_temp.ck('v:61')),
  pg_temp.expaud36(pg_temp.ck('v:61'), 'completed', 'queued', 'completed', 'cancelled', 'check_in'),
  'AC-21 day_closed row for a completed tea: before {completed, queued}, after {completed, cancelled}');
select pg_temp.save36('a62', pg_temp.ci36(62, 6201, 'G'));
select is(jsonb_build_object('ok', pg_temp.r36('a62') -> 'ok', 'd', pg_temp.d36('a62')),
  jsonb_build_object('ok', true, 'd', '[1,2,1,2,1]'::jsonb),
  'AC-14 stale V1 (tea served, shake locked) → accepted, deltas [1,2,1,2,1]');
select is(pg_temp.vrow36(pg_temp.ck('v:62')),
  'tea=served shake=cancelled visit=cancelled/day_closed ended=now tea_cx=null shake_cx=now',
  'AC-14 V1: served tea kept, locked shake cancelled, visit cancelled / day_closed');
select is(pg_temp.aud36(pg_temp.ck('v:62')),
  pg_temp.expaud36(pg_temp.ck('v:62'), 'served', 'locked', 'served', 'cancelled', 'check_in'),
  'AC-21 day_closed row for a served tea: before {served, locked}, after {served, cancelled}');

-- AC-14 / R-8: refused after the close keeps the close ----------------------------------------------------------------
select pg_temp.save36('a63', pg_temp.ci36(63, 6301, 'G'));
select is(pg_temp.rd36('a63'),
  pg_temp.exp36(jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', 'E2E Vend G', 'balance', 0),
                '[0,0,0,1,1]'),
  'R-8 stale V1, balance 0 after its debit → no_credits {centerName, balance 0}, deltas [0,0,0,1,1] (the close is kept)');
select is(pg_temp.vrow36(pg_temp.ck('v:63')),
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now',
  'R-8 no_credits: V1 closed (day_closed)');
select is(pg_temp.aud36(pg_temp.ck('v:63')),
  pg_temp.expaud36(pg_temp.ck('v:63'), 'queued', 'locked', 'cancelled', 'cancelled', 'check_in'),
  'R-8 no_credits: one visit.day_closed row, source check_in');
select is(pg_temp.stored36(63, 6301),
  jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', 'E2E Vend G', 'balance', 0),
  'R-8 no_credits is stored under the key');
select is(pg_temp.led36(63, 'G', pg_temp.ck('v:63')), 'sum=0 v1_debits=1 other_debits=0 refunds=0',
  'R-8 no_credits: V1''s debit kept, no new debit, no refund');

select pg_temp.save36('a64', pg_temp.ci36(64, 6401, 'G', 'shakeoff'));
select is(pg_temp.rd36('a64'),
  pg_temp.exp36(jsonb_build_object('ok', false, 'code', 'menu_item_unavailable'), '[0,0,0,1,1]'),
  'R-8 stale V1, inactive shake → menu_item_unavailable, deltas [0,0,0,1,1] (the close is kept)');
select is(pg_temp.vrow36(pg_temp.ck('v:64')) || ' rows=' || jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:64'))),
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now rows=1',
  'R-8 menu_item_unavailable: V1 closed, one visit.day_closed row');
select is(pg_temp.stored36(64, 6401), jsonb_build_object('ok', false, 'code', 'menu_item_unavailable'),
  'R-8 menu_item_unavailable is stored under the key');
select is(pg_temp.led36(64, 'G', pg_temp.ck('v:64')), 'sum=4 v1_debits=1 other_debits=0 refunds=0',
  'R-8 menu_item_unavailable: V1''s debit kept, no new debit, no refund');

-- AC-14: same-day active visit, paused membership, inactive center → 04 codes, nothing closed (guards) -------------
select pg_temp.save36('a65:first', pg_temp.ci36(65, 6501, 'G'));
select is(jsonb_build_object('ok', pg_temp.r36('a65:first') -> 'ok', 'd', pg_temp.d36('a65:first')),
  jsonb_build_object('ok', true, 'd', '[1,2,1,1,1]'::jsonb),
  'setup: member 65 checks in at G today (04 accept, [1,2,1,1,1])');
select pg_temp.save36('a65', pg_temp.ci36(65, 6502, 'G'));
select is(pg_temp.rd36('a65'),
  pg_temp.exp36(jsonb_build_object('ok', false, 'code', 'active_visit_exists',
                                   'visitId', pg_temp.r36('a65:first') -> 'visitId',
                                   'tokenNo', pg_temp.r36('a65:first') -> 'tokenNo', 'centerName', 'E2E Vend G'),
                '[0,0,0,0,1]'),
  'AC-14 a same-day active visit → active_visit_exists {visitId, tokenNo, centerName} (04), deltas [0,0,0,0,1]');
select is(
  pg_temp.vrow36(pg_temp.uuid36((pg_temp.r36('a65:first') ->> 'visitId'))) || ' rows='
    || jsonb_array_length(pg_temp.aud36(pg_temp.uuid36((pg_temp.r36('a65:first') ->> 'visitId')))),
  'tea=queued shake=locked visit=active/null ended=null tea_cx=null shake_cx=null rows=0',
  'AC-14 the same-day visit stays active, no day_closed row');

select pg_temp.save36('a66', pg_temp.ci36(66, 6601, 'G'));
select is(pg_temp.rd36('a66'),
  pg_temp.exp36(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Vend G'),
                '[0,0,0,0,1]'),
  'AC-14 paused membership with a stale V1 → membership_paused (04), deltas [0,0,0,0,1]');
select is(pg_temp.vrow36(pg_temp.ck('v:66')) || ' rows=' || jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:66'))),
  'tea=queued shake=locked visit=active/null ended=null tea_cx=null shake_cx=null rows=0',
  'AC-14 paused: V1 still active, no day_closed row');

select pg_temp.save36('a67', pg_temp.ci36(67, 6701, 'H'));
select is(pg_temp.rd36('a67'),
  pg_temp.exp36(jsonb_build_object('ok', false, 'code', 'center_inactive'), '[0,0,0,0,0]'),
  'AC-14 inactive center with a stale V1 → center_inactive (04 step 3, not stored), deltas [0,0,0,0,0]');
select is(pg_temp.vrow36(pg_temp.ck('v:67')) || ' rows=' || jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:67'))),
  'tea=queued shake=locked visit=active/null ended=null tea_cx=null shake_cx=null rows=0',
  'AC-14 inactive center: V1 still active, no day_closed row');

-- AC-14 via the timezone trick (Test strategy §8): a real 04 visit becomes stale ------------------------------------
select pg_temp.save36('a68:first', pg_temp.ci36(68, 6801, 'P'));
select is(jsonb_build_object('ok', pg_temp.r36('a68:first') -> 'ok', 'd', pg_temp.d36('a68:first')),
  jsonb_build_object('ok', true, 'd', '[1,2,1,1,1]'::jsonb),
  'setup: member 68 checks in at P (Pacific/Pago_Pago) through member_check_in');
insert into pg_temp.ck_fx (label, id)
select 'v:68', v.id from public.visits v where v.membership_id = pg_temp.ck('m68@P');
do $$
declare v_p uuid := pg_temp.ck('P');
begin
  update public.centers set timezone = 'Pacific/Kiritimati' where id = v_p;
end $$;
select is(
  (select v.service_day < private.service_day('Pacific/Kiritimati', now()) from public.visits v where v.id = pg_temp.ck('v:68')),
  true, 'guard: after P moves to Pacific/Kiritimati (UTC+14) the real visit''s service day is before P''s current day');
select pg_temp.save36('a68', pg_temp.ci36(68, 6802, 'P'));
select is(jsonb_build_object('ok', pg_temp.r36('a68') -> 'ok', 'tokenNo', pg_temp.r36('a68') -> 'tokenNo',
                             'serviceDay', pg_temp.r36('a68') -> 'serviceDay', 'd', pg_temp.d36('a68')),
  jsonb_build_object('ok', true, 'tokenNo', 1, 'serviceDay', private.service_day('Pacific/Kiritimati', now()),
                     'd', '[1,2,1,2,1]'::jsonb),
  'AC-14 timezone trick: the next check-in closes the real visit and is accepted with token 1 of P''s new day');
select is(pg_temp.vrow36(pg_temp.ck('v:68')),
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now',
  'AC-14 timezone trick: the real 04 visit is closed (day_closed)');
select is(pg_temp.aud36(pg_temp.ck('v:68')),
  pg_temp.expaud36(pg_temp.ck('v:68'), 'queued', 'locked', 'cancelled', 'cancelled', 'check_in'),
  'AC-21 timezone trick: one visit.day_closed row, exact');
select is(pg_temp.led36(68, 'P', pg_temp.ck('v:68')), 'sum=3 v1_debits=1 other_debits=1 refunds=0',
  'AC-14 timezone trick: both debits kept (5 − 2 = 3), no refund');

-- private.day_close_visit called directly (owner) -------------------------------------------------------------------
select ok(to_regprocedure('private.day_close_visit(uuid, text)') is not null,
  'private.day_close_visit(uuid, text) exists');
select is(
  (select r || ' ' || pg_temp.vrow36(pg_temp.ck('v:69a')) || ' rows=' || jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:69a')))
     from (select pg_temp.dcv36(pg_temp.ck('v:69a'), 'other') as r) s) ~
    '^raised (?!42883)[0-9A-Z]{5} tea=queued shake=locked visit=active/null ended=null tea_cx=null shake_cx=null rows=0$',
  true,
  'day_close_visit with p_source not check_in / schedule raises (not 42883) and writes nothing');
select is(
  pg_temp.dcv36(pg_temp.ck('v:69a'), 'schedule') || ' ' || pg_temp.vrow36(pg_temp.ck('v:69a')) || ' '
    || coalesce((pg_temp.aud36(pg_temp.ck('v:69a'))
                 = pg_temp.expaud36(pg_temp.ck('v:69a'), 'queued', 'locked', 'cancelled', 'cancelled', 'schedule'))::text, 'null'),
  'ok tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now true',
  'day_close_visit(V, ''schedule'') closes V and writes one visit.day_closed row with source schedule (exact)');

-- AC-16 catalog: every visit insert is still in member_check_in -----------------------------------------------------
select is(
  array(select n.nspname || '.' || p.proname
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname in ('public', 'private')
           and p.prosrc ~* 'insert\s+into\s+public\.visits\y'
         order by 1),
  array['public.member_check_in', 'public.queue_create_guest_visit'],
  'AC-16 among the functions of public and private only member_check_in and queue_create_guest_visit insert into public.visits');

-- =====================================================================================================================
-- part 2 (A13): private.close_stale_visits() — the scheduled close (spec AC-15, AC-21, M3; D-54; intent metric 6)
-- Spec: closes every `active` visit whose service_day is before its center's current service day (center timezone),
-- as AC-14 but through private.day_close_visit(…, 'schedule'); membership FOR UPDATE SKIP LOCKED → visit → orders,
-- never locks a center; returns the count. The function is global (every center), so the expected count is the full
-- stale set of this transaction, pinned first by a guard: part 2's own stale visits plus the two part 1 left active
-- (v:66 paused membership at G, v:67 at the inactive center H). AC-15 says "every active visit" and the spec body has
-- no center/membership filter, so both are closed (paused / inactive do not exempt; tester assumption [Likely]).
-- Part 2 visits (owner inserts, as stale36, with a day offset against the center's own service day):
--   s70 J (Asia/Kolkata) −1 fresh · s71 J −1 tea_done · s72 K (Pacific/Kiritimati, UTC+14) −1 tea_served ·
--   s75 K −2 fresh · c73 L (Pacific/Pago_Pago, UTC−11) 0 fresh (current) · c74 J 0 fresh (current).
-- Timezone traps: s72 (Kiritimati yesterday) equals the UTC date whenever UTC ≥ 10:00, and c73 (Pago Pago today) is
-- before the UTC/Kolkata date whenever UTC < 11:00, so at every hour a close by a non-center clock fails a line.
-- Called as the owner (pg_cron runs it as postgres), then H-4 (set constraints all immediate / deferred); a raise →
-- {"raised": sqlstate, "message": …}, effects rolled back (tester A-5: never an abort). SKIP LOCKED itself needs two
-- sessions (A16, §3); here only the catalog shape. The job never fires in CI (A12) and is never toggled here.
-- Red before A13 (A12 built; CI db): 42883 `function private.close_stale_visits() does not exist` on both calls;
--   every closed-visit row / audit / metric-6 / second-run / catalog / existence line not ok.
-- Guards (green before A13): the stale-set guard, the current-visit and non-stale-kept lines, the already-closed
--   v:60 / v:69a line, the ledger line, the paused/inactive status line.
-- =====================================================================================================================

-- visit of member n at a center (owner insert), service day = center-local today + p_offset, as stale36
create function pg_temp.seed36(p_label text, p_n int, p_center text, p_token int, p_shape text, p_offset int)
returns uuid language plpgsql as $$
declare
  v_m uuid := pg_temp.ck('m' || p_n || '@' || p_center);
  v_u uuid := pg_temp.ck('u' || p_n);
  v_c uuid := pg_temp.ck(p_center);
  v_v uuid := md5('e2e-vend-visit-' || p_label)::uuid;
  v_t uuid := md5('e2e-vend-tea-' || p_label)::uuid;
  v_s uuid := md5('e2e-vend-shake-' || p_label)::uuid;
  v_e uuid := md5('e2e-vend-debit-' || p_label)::uuid;
  v_tz text;
begin
  perform pg_temp.ck_owner();
  select c.timezone into v_tz from public.centers c where c.id = v_c;
  insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id)
  values (v_v, v_m, v_u, v_c, private.service_day(v_tz, now()) + p_offset, p_token, gen_random_uuid());
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label)
  select v_t, v_v, v_u, v_c, 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label
    from public.menu_items f, public.menu_items t
   where f.id = pg_temp.ck(p_center || ':tea') and t.id = pg_temp.ck(p_center || ':hot');
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label)
  select v_s, v_v, v_u, v_c, 'shake', 'locked', s.id, s.code, s.label
    from public.menu_items s where s.id = pg_temp.ck(p_center || ':shake');
  insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, visit_id)
  values (v_e, v_m, v_u, v_c, 'debit', -1, v_v);
  if p_shape in ('tea_served', 'tea_done') then
    -- 11 A5 (E-5): the start sets an owner (orders: owner required) and the tea passes `ready`; the pre-11 walk is
    -- taken only while the A5 cut-over is absent (marker: CHECK orders_owner_shape), so the setup never aborts the file
    update public.orders set state = 'preparing', owner_id = gen_random_uuid() where id = v_t;
    if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
      update public.orders set state = 'ready' where id = v_t;
    end if;
    update public.orders set state = 'served' where id = v_t;
  end if;
  if p_shape = 'tea_done' then
    update public.orders set state = 'completed' where id = v_t;
    update public.orders set state = 'queued' where id = v_s;
  end if;
  insert into pg_temp.ck_fx (label, id) values
    ('v:' || p_label, v_v), ('o:' || p_label || ':tea', v_t), ('o:' || p_label || ':shake', v_s),
    ('e:' || p_label, v_e);
  set constraints all immediate;
  set constraints all deferred;
  return v_v;
end $$;

-- one direct owner call of private.close_stale_visits(): {"n": count, "d": [Δvisits, Δorders, Δcredit_ledger,
-- Δaudit_events, Δidempotency_keys]} or {"raised": sqlstate, "message": …, "d": …} (effects rolled back)
create function pg_temp.csv36() returns jsonb language plpgsql as $$
declare b int[]; a int[]; v_n bigint; r jsonb;
begin
  perform pg_temp.ck_owner();
  b := pg_temp.ck_counts();
  begin
    execute 'select private.close_stale_visits()' into v_n;
    set constraints all immediate;
    set constraints all deferred;
    r := jsonb_build_object('n', v_n);
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  a := pg_temp.ck_counts();
  return r || jsonb_build_object('d', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]));
end $$;
create temp table t36_c (name text primary key, j jsonb);

-- the labels of every stale active visit (spec definition, owner; unlabelled → '<unlabelled>'), sorted
create function pg_temp.stale_set36() returns text[] language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return array(select coalesce(f.label, '<unlabelled>')
                 from public.visits v
                 join public.centers c on c.id = v.center_id
                 left join pg_temp.ck_fx f on f.id = v.id
                where v.status = 'active' and v.service_day < private.service_day(c.timezone, now())
                order by coalesce(f.label, '<unlabelled>') collate "C");
end $$;

do $$
begin
  perform pg_temp.ck_center('J', 'e2e-vend-j', 'E2E Vend J', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('K', 'e2e-vend-k', 'E2E Vend K', 'Pacific/Kiritimati', true);    -- UTC+14
  perform pg_temp.ck_center('L', 'e2e-vend-l', 'E2E Vend L', 'Pacific/Pago_Pago', true);     -- UTC−11
  perform pg_temp.ck_item(c, 'tea',   'tea_flavor',      'e2e-vend-ginger',  'E2E Vend Ginger ' || c,  true),
          pg_temp.ck_item(c, 'hot',   'tea_temperature', 'e2e-vend-warm',    'E2E Vend Warm ' || c,    true),
          pg_temp.ck_item(c, 'shake', 'shake',           'e2e-vend-vanilla', 'E2E Vend Vanilla ' || c, true)
    from unnest(array['J', 'K', 'L']) as x(c);
  perform pg_temp.ck_member(70, 'J', 3);
  perform pg_temp.ck_member(71, 'J', 3);
  perform pg_temp.ck_member(72, 'K', 3);
  perform pg_temp.ck_member(73, 'L', 3);
  perform pg_temp.ck_member(74, 'J', 3);
  perform pg_temp.ck_member(75, 'K', 3);
  perform pg_temp.seed36('s70', 70, 'J', 1, 'fresh',      -1);
  perform pg_temp.seed36('s71', 71, 'J', 2, 'tea_done',   -1);
  perform pg_temp.seed36('s72', 72, 'K', 1, 'tea_served', -1);
  perform pg_temp.seed36('s75', 75, 'K', 1, 'fresh',      -2);
  perform pg_temp.seed36('c73', 73, 'L', 1, 'fresh',       0);
  perform pg_temp.seed36('c74', 74, 'J', 1, 'fresh',       0);
end $$;

-- non-stale active visits before the call (they must all stay active)
create temp table t36_live as
  select v.id from public.visits v join public.centers c on c.id = v.center_id
   where v.status = 'active' and v.service_day >= private.service_day(c.timezone, now());

select is(pg_temp.stale_set36(), array['v:66', 'v:67', 'v:s70', 'v:s71', 'v:s72', 'v:s75'],
  'guard (AC-15): before the call the stale active visits are exactly v:66 (paused, G), v:67 (inactive H), s70, s71 (J), s72, s75 (K)');

select ok(to_regprocedure('private.close_stale_visits()') is not null, 'private.close_stale_visits() exists');

insert into pg_temp.t36_c (name, j) values ('first', pg_temp.csv36());
select is((select j from pg_temp.t36_c where name = 'first'), '{"n": 6, "d": [0, 0, 0, 6, 0]}'::jsonb,
  'AC-15 close_stale_visits() returns 6 and writes only 6 audit rows (no visit, order, ledger or idempotency row)');

select is(pg_temp.vrow36(pg_temp.ck(l)), e, format('AC-15 %s closed by the schedule: %s', l, d))
  from (values
    (1, 'v:s70', 'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now', 'J yesterday, tea queued + shake locked → both cancelled'),
    (2, 'v:s71', 'tea=completed shake=cancelled visit=cancelled/day_closed ended=now tea_cx=null shake_cx=now', 'J yesterday, completed tea kept, queued shake cancelled'),
    (3, 'v:s72', 'tea=served shake=cancelled visit=cancelled/day_closed ended=now tea_cx=null shake_cx=now', 'Kiritimati yesterday, served tea kept, locked shake cancelled'),
    (4, 'v:s75', 'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now', 'Kiritimati two days ago'),
    (5, 'v:66',  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now', 'paused membership at G (no exemption)'),
    (6, 'v:67',  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now', 'inactive center H (no exemption)')
  ) as x(i, l, e, d)
 order by i;

select is(pg_temp.aud36(pg_temp.ck(l)), pg_temp.expaud36(pg_temp.ck(l), tb, sb, ta, sa, 'schedule'),
  format('AC-15/AC-21 %s: exactly one visit.day_closed row, system actor, null reason/request, before/after exact, source schedule', l))
  from (values
    (1, 'v:s70', 'queued',    'locked', 'cancelled', 'cancelled'),
    (2, 'v:s71', 'completed', 'queued', 'completed', 'cancelled'),
    (3, 'v:s72', 'served',    'locked', 'served',    'cancelled'),
    (4, 'v:s75', 'queued',    'locked', 'cancelled', 'cancelled'),
    (5, 'v:66',  'queued',    'locked', 'cancelled', 'cancelled'),
    (6, 'v:67',  'queued',    'locked', 'cancelled', 'cancelled')
  ) as x(i, l, tb, sb, ta, sa)
 order by i;

select is(
  (select format('rows=%s keys=%s', count(*),
                 coalesce(string_agg(distinct (select string_agg(k, ',' order by k collate "C")
                                                 from jsonb_object_keys(a.after) as k), ' | '), '<none>'))
     from public.audit_events a
     join pg_temp.ck_fx f on f.id = a.object_id
    where a.action = 'visit.day_closed'
      and f.label in ('v:s70', 'v:s71', 'v:s72', 'v:s75', 'v:66', 'v:67')),
  'rows=6 keys=end_reason,service_day,shake_state,source,status,tea_state,token_no',
  'AC-21 the 6 schedule rows: after key set exact (no name, phone, label, balance or id beyond these keys)');

select is(cardinality(pg_temp.stale_set36()), 0, 'metric 6 (AC-15): 0 stale active visits remain after the run');

select is(
  (select format('kept=%s/%s', count(*) filter (where v.status = 'active'), count(*))
     from pg_temp.t36_live l join public.visits v on v.id = l.id),
  'kept=7/7',
  'AC-15 every current-day active visit stays active (part 1''s 5 + c73, c74)');
select is(pg_temp.vrow36(pg_temp.ck(l)) || ' rows=' || jsonb_array_length(pg_temp.aud36(pg_temp.ck(l))),
  'tea=queued shake=locked visit=active/null ended=null tea_cx=null shake_cx=null rows=0',
  format('AC-15 %s untouched', d))
  from (values (1, 'v:c73', 'c73 (Pago Pago today, before the UTC/Kolkata date for part of the day)'),
               (2, 'v:c74', 'c74 (J today)')) as x(i, l, d)
 order by i;
select is(
  format('v60=%s v69a=%s', jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:60'))),
         jsonb_array_length(pg_temp.aud36(pg_temp.ck('v:69a')))),
  'v60=1 v69a=1', 'AC-15 visits already closed in part 1 get no second visit.day_closed row');

select is(
  (select format('debits=%s refunds=%s', count(*) filter (where e.entry_type = 'debit' and e.quantity = -1),
                 count(*) filter (where e.entry_type = 'refund'))
     from public.credit_ledger e join pg_temp.ck_fx f on f.id = e.visit_id
    where f.label in ('v:s70', 'v:s71', 'v:s72', 'v:s75', 'v:66', 'v:67')),
  'debits=6 refunds=0', 'AC-15 / D-03: each closed visit keeps its −1 debit, no refund');

select is(
  (select format('m66=%s H_active=%s', m.status, c.is_active::text)
     from public.center_memberships m, public.centers c
    where m.id = pg_temp.ck('m66@G') and c.id = pg_temp.ck('H')),
  'm66=paused H_active=false', 'AC-15 the close changes no membership status and no center (paused stays paused, H stays inactive)');

insert into pg_temp.t36_c (name, j) values ('second', pg_temp.csv36());
select is((select j from pg_temp.t36_c where name = 'second'), '{"n": 0, "d": [0, 0, 0, 0, 0]}'::jsonb,
  'AC-15 a second run closes 0 and writes nothing');

select is(
  (select format('skip_locked=%s share_lock=%s',
                 (p.prosrc ~* 'for\s+update\s+skip\s+locked')::text,
                 (p.prosrc ~* 'for\s+(no\s+key\s+|key\s+)?share')::text)
     from pg_proc p where p.oid = to_regprocedure('private.close_stale_visits()')),
  'skip_locked=true share_lock=false',
  'AC-15 catalog: close_stale_visits locks with FOR UPDATE SKIP LOCKED and takes no FOR SHARE (no center lock; spec NFR lock order)');

select * from finish();
rollback;
