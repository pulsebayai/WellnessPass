-- 04 tokens (AC-8, O-3, QUE-01). Spec: Data model → M2 functions (private.service_day), FR token rules;
-- Test strategy §1 row 8. Built up across steps:
--   part 1 (A6, this part): private.service_day(p_timezone text, p_at timestamptz) returns date =
--     (p_at at time zone p_timezone)::date — the center-local service day at fixed instants. The AC-8 pair for
--     Asia/Kolkata (UTC+05:30, no DST): 2026-12-06 18:29:59+00 → 2026-12-06, 18:30:00+00 → 2026-12-07; plus
--     cases that fail if the timezone argument is ignored (UTC, a negative offset) and one call as service_role
--     (the only role with EXECUTE; member_check_in calls it inside its definer body).
--   part 2 (A7): tokens 1, 2, 3 at one center through member_check_in; two centers both 1; a refused check-in
--     between two accepts → no gap; a rolled-back (savepoint) accept consumes no number; unique
--     (center_id, service_day, token_no) 23505 as owner; 9999 cap → check.
-- Runs as the migration owner (postgres) except where a case switches to service_role. No fixture rows.
-- Red before A6: the first call aborts the file with 42883
-- `function private.service_day(text, timestamp with time zone) does not exist`.
-- Part 2 (A7) uses test-utils/checkin_prelude_04.psql (fresh pgTAP members +91 90000 03020–03035 with their own
-- opening balances, centers e2e-ck4-t1/t2/k/p/y/z with owner-written menus; H-1, rolled back) and calls
-- public.member_check_in as service_role. I-3/H-4: accepted calls are followed by pg_temp.ck_check (set constraints
-- visits_complete immediate, then deferred again); the owner-written visits at Y and Z are complete (tea + shake +
-- −1 debit). Token oracle: (now() at time zone <center timezone>)::date, independent of private.service_day.
-- Red before A7 (A6 built): part 1 ok 1–7; the first part 2 call aborts the file with 42883
-- `function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer) does not exist`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

-- part 1 (A6): private.service_day ----------------------------------------------------------------------------
-- (1)–(2) AC-8: the Asia/Kolkata day boundary is 18:30:00 UTC
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:29:59+00'), date '2026-12-06',
  'service_day Asia/Kolkata 2026-12-06 18:29:59+00 → 2026-12-06 (23:59:59 IST)');
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:30:00+00'), date '2026-12-07',
  'service_day Asia/Kolkata 2026-12-06 18:30:00+00 → 2026-12-07 (00:00:00 IST, first instant of the next day)');
-- (3)–(5) the timezone argument decides the day (a body that ignores it, or uses the session TimeZone, fails one)
select is(private.service_day('UTC'::text, timestamptz '2026-12-06 18:30:00+00'), date '2026-12-06',
  'service_day UTC 2026-12-06 18:30:00+00 → 2026-12-06 (same instant, other zone, other day)');
select is(private.service_day('America/New_York'::text, timestamptz '2026-12-07 04:59:59+00'), date '2026-12-06',
  'service_day America/New_York 2026-12-07 04:59:59+00 → 2026-12-06 (negative offset)');
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 00:00:00+00'), date '2026-12-06',
  'service_day Asia/Kolkata 2026-12-06 00:00:00+00 → 2026-12-06 (05:30 IST; UTC midnight is not the boundary)');
-- (6) independent of the session TimeZone setting
set local timezone = 'America/Los_Angeles';
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:30:00+00'), date '2026-12-07',
  'service_day Asia/Kolkata 18:30:00+00 → 2026-12-07 with session TimeZone America/Los_Angeles');
reset timezone;
-- (7) service_role (the only EXECUTE holder, 0028) gets the same day
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:29:59+00'), date '2026-12-06',
  'service_day as service_role: Asia/Kolkata 18:29:59+00 → 2026-12-06');
reset role;

-- part 2 (A7): tokens through member_check_in (AC-8, O-3, QUE-01) -------------------------------------------------
\ir test-utils/checkin_prelude_04.psql

-- an accepted call inside a block that is rolled back afterwards (= a savepoint rolled back): returns the
-- response seen inside; the visit, orders, debit, audit and key row (and their pending deferred event) are gone
create function pg_temp.t27_rolled(p_sql text) returns jsonb language plpgsql as $$
declare v text;
begin
  begin
    v := pg_temp.ck_call(p_sql)::text;
    raise exception 'e2e t27 rollback' using errcode = 'WP027', detail = coalesce(v, 'null');
  exception when sqlstate 'WP027' then
    get stacked diagnostics v = pg_exception_detail;
  end;
  perform pg_temp.ck_owner();
  return v::jsonb;
end $$;
-- one complete visit written by the owner (tea queued + shake locked + −1 debit), day and token given
create function pg_temp.t27_owner_visit(p_n int, p_center text, p_day date, p_token int) returns void language plpgsql as $$
declare v uuid := md5('e2e-ck4-t27-visit-' || p_n)::uuid;
begin
  insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id)
  values (v, pg_temp.ck('m' || p_n || '@' || p_center), pg_temp.ck('u' || p_n), pg_temp.ck(p_center), p_day, p_token, gen_random_uuid());
  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label)
  select v, pg_temp.ck('u' || p_n), pg_temp.ck(p_center), 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label
    from public.menu_items f, public.menu_items t
   where f.id = pg_temp.ck(p_center || ':tea') and t.id = pg_temp.ck(p_center || ':hot');
  insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label)
  select v, pg_temp.ck('u' || p_n), pg_temp.ck(p_center), 'shake', 'locked', s.id, s.code, s.label
    from public.menu_items s where s.id = pg_temp.ck(p_center || ':shake');
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)
  values (pg_temp.ck('m' || p_n || '@' || p_center), pg_temp.ck('u' || p_n), pg_temp.ck(p_center), 'debit', -1, v);
end $$;
create temp table t27_r (name text primary key, j jsonb);
create temp table t27_fixture (w text);
-- 'ok|tokenNo|deltas' of the accepted call of member n (rows a<n>, b<n>, c<n>, d<n>)
create function pg_temp.j26x(p_n int) returns text language sql stable as $$
  select format('%s|%s|%s', r.j->'r'->>'ok', r.j->'r'->>'tokenNo', r.j->'d') from pg_temp.t27_r r
   where r.name in ('a' || p_n, 'b' || p_n, 'c' || p_n, 'd' || p_n) $$;
create function pg_temp.j26y(p_name text) returns jsonb language sql stable as $$
  select r.j from pg_temp.t27_r r where r.name = p_name $$;
insert into pg_temp.t27_fixture select pg_temp.ck_fixture_wallets();

do $$
declare c text;
begin
  perform pg_temp.ck_center('T1', 'e2e-ck4-t1', 'E2E Ck4 T1', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('T2', 'e2e-ck4-t2', 'E2E Ck4 T2', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('K',  'e2e-ck4-k',  'E2E Ck4 K',  'Pacific/Kiritimati', true);  -- UTC+14
  perform pg_temp.ck_center('P',  'e2e-ck4-p',  'E2E Ck4 P',  'Pacific/Pago_Pago', true);   -- UTC−11: K and P never share a date
  perform pg_temp.ck_center('Y',  'e2e-ck4-y',  'E2E Ck4 Y',  'Asia/Kolkata', true);
  perform pg_temp.ck_center('Z',  'e2e-ck4-z',  'E2E Ck4 Z',  'Asia/Kolkata', true);
  foreach c in array array['T1', 'T2', 'K', 'P', 'Y', 'Z'] loop
    perform pg_temp.ck_item(c, 'tea',   'tea_flavor',      'e2e-ck4-ginger',  'E2E Ck4 Ginger',  true);
    perform pg_temp.ck_item(c, 'hot',   'tea_temperature', 'e2e-ck4-warm',    'E2E Ck4 Warm',    true);
    perform pg_temp.ck_item(c, 'shake', 'shake',           'e2e-ck4-vanilla', 'E2E Ck4 Vanilla', true);
  end loop;
  perform pg_temp.ck_item('T1', 'shakeoff', 'shake', 'e2e-ck4-mango', 'E2E Ck4 Mango', false);
  perform pg_temp.ck_member(20, 'T1', 1);   -- token 1
  perform pg_temp.ck_member(21, 'T1', 1);   -- token 2
  perform pg_temp.ck_member(22, 'T1', 1);   -- token 3
  perform pg_temp.ck_member(23, 'T1', 0);   -- refused no_credits (after the claim)
  perform pg_temp.ck_member(24, 'T1', 1);   -- token 4
  perform pg_temp.ck_member(25, 'T1', 1);   -- refused menu_item_unavailable (after the claim)
  perform pg_temp.ck_member(26, 'T1', 1);   -- token 5
  perform pg_temp.ck_member(27, 'T1', 1);   -- accepted inside a rolled-back block (token 6, then gone)
  perform pg_temp.ck_member(28, 'T1', 1);   -- token 6 again
  perform pg_temp.ck_member(29, 'T2', 1);   -- token 1 at T2
  perform pg_temp.ck_member(30, 'K', 1);    -- token 1 at K
  perform pg_temp.ck_member(31, 'P', 1);    -- token 1 at P
  perform pg_temp.ck_member(32, 'Y', 1);    -- owner visit on the previous service day, token 7
  perform pg_temp.ck_member(33, 'Y', 1);    -- first check-in of today at Y: token 1
  perform pg_temp.ck_member(34, 'Z', 1);    -- owner visit today, token 9999
  perform pg_temp.ck_member(35, 'Z', 1);    -- would be 10000 → visits token_no check
  perform pg_temp.t27_owner_visit(32, 'Y', (now() at time zone 'Asia/Kolkata')::date - 1, 7);
  perform pg_temp.t27_owner_visit(34, 'Z', (now() at time zone 'Asia/Kolkata')::date, 9999);
end $$;
select pg_temp.ck_check('AC-8 setup: the owner-written visits at Y (yesterday, 7) and Z (today, 9999) are complete');

-- (8)–(9) tokens 1, 2, 3 at one center, on the center-local service day
insert into pg_temp.t27_r
select 'a' || n, pg_temp.ck_run(pg_temp.ck_ci('u' || n, 2700 + n, 'T1', 'tea', 'hot', 'shake')) from generate_series(20, 22) n order by n;
select is(array(select (pg_temp.j26x(n))::text from generate_series(20, 22) n order by n),
  array['true|1|[1, 2, 1, 1, 1]', 'true|2|[1, 2, 1, 1, 1]', 'true|3|[1, 2, 1, 1, 1]'],
  'AC-8 three check-ins at one center: accepted, tokens 1, 2, 3 in order');
select is(
  (select string_agg(format('%s:%s', v.token_no, v.service_day = (now() at time zone 'Asia/Kolkata')::date), ',' order by v.token_no)
     from public.visits v where v.center_id = pg_temp.ck('T1')),
  '1:t,2:t,3:t', 'AC-8 their service_day is the center-local date (Asia/Kolkata) at acceptance');
select pg_temp.ck_check('AC-8 tokens 1–3: visits complete');
-- (10)–(11) another center the same day also starts at 1; centers 25 h apart each use their own local date
insert into pg_temp.t27_r values
  ('b29', pg_temp.ck_run(pg_temp.ck_ci('u29', 2729, 'T2', 'tea', 'hot', 'shake'))),
  ('b30', pg_temp.ck_run(pg_temp.ck_ci('u30', 2730, 'K', 'tea', 'hot', 'shake'))),
  ('b31', pg_temp.ck_run(pg_temp.ck_ci('u31', 2731, 'P', 'tea', 'hot', 'shake')));
select is(
  array(select format('%s|%s', r.j->'r'->>'ok', r.j->'r'->>'tokenNo') from pg_temp.t27_r r where r.name in ('b29', 'b30', 'b31') order by r.name),
  array['true|1', 'true|1', 'true|1'],
  'AC-8 two centers can both have token 1 that day: T2, K and P each start at 1 (T1 is at 3)');
select is(
  format('K=%s P=%s differ=%s',
         (select v.service_day = (now() at time zone 'Pacific/Kiritimati')::date from public.visits v where v.user_id = pg_temp.ck('u30')),
         (select v.service_day = (now() at time zone 'Pacific/Pago_Pago')::date from public.visits v where v.user_id = pg_temp.ck('u31')),
         (select count(distinct v.service_day) from public.visits v where v.user_id in (pg_temp.ck('u30'), pg_temp.ck('u31'))) = 2),
  'K=t P=t differ=t',
  'AC-8 service_day uses each center''s timezone (Pacific/Kiritimati and Pacific/Pago_Pago: two different local dates)');
select pg_temp.ck_check('AC-8 T2, K, P: visits complete');
-- (12)–(13) refusals after the claim between accepts consume no number
insert into pg_temp.t27_r values ('c23', pg_temp.ck_run(pg_temp.ck_ci('u23', 2723, 'T1', 'tea', 'hot', 'shake')));
insert into pg_temp.t27_r values ('c24', pg_temp.ck_run(pg_temp.ck_ci('u24', 2724, 'T1', 'tea', 'hot', 'shake')));
insert into pg_temp.t27_r values ('c25', pg_temp.ck_run(pg_temp.ck_ci('u25', 2725, 'T1', 'tea', 'hot', 'shakeoff')));
insert into pg_temp.t27_r values ('c26', pg_temp.ck_run(pg_temp.ck_ci('u26', 2726, 'T1', 'tea', 'hot', 'shake')));
select is(
  array(select coalesce(r.j->'r'->>'code', r.j->'r'->>'tokenNo', r.j::text) from pg_temp.t27_r r
         where r.name in ('c23', 'c24', 'c25', 'c26') order by r.name),
  array['no_credits', '4', 'menu_item_unavailable', '5'],
  'AC-8 refusal (no_credits) → next accept gets 4; refusal (menu_item_unavailable) → next accept gets 5 (no gap)');
select pg_temp.ck_check('AC-8 tokens 4–5: visits complete');
-- (14) an accept rolled back (savepoint) consumes no number
insert into pg_temp.t27_r values ('r27', pg_temp.t27_rolled(pg_temp.ck_ci('u27', 2727, 'T1', 'tea', 'hot', 'shake')));
create temp table t27_after (n bigint);
insert into pg_temp.t27_after select count(*) from public.visits v where v.user_id = pg_temp.ck('u27');
insert into pg_temp.t27_r values ('r28', pg_temp.ck_run(pg_temp.ck_ci('u28', 2728, 'T1', 'tea', 'hot', 'shake')));
select is(
  format('inside=%s after_rollback_visits=%s next=%s', pg_temp.j26y('r27')->>'tokenNo', (select n from pg_temp.t27_after),
         pg_temp.j26y('r28')->'r'->>'tokenNo'),
  'inside=6 after_rollback_visits=0 next=6',
  'AC-8 an accepted check-in rolled back (savepoint) consumes no number: the next accept gets the same token 6');
select pg_temp.ck_check('AC-8 token 6: visit complete');
-- (15) the whole day at T1 is gapless
select is(array(select v.token_no from public.visits v where v.center_id = pg_temp.ck('T1') order by v.token_no),
  array[1, 2, 3, 4, 5, 6], 'AC-8 T1 today: tokens exactly 1..6, no gap, no duplicate');
-- (16) the first check-in of a new service day gets 1 (a visit of the previous day does not continue the count)
insert into pg_temp.t27_r values ('d33', pg_temp.ck_run(pg_temp.ck_ci('u33', 2733, 'Y', 'tea', 'hot', 'shake')));
select is(format('%s|%s', pg_temp.j26x(33), (select v.service_day = (now() at time zone 'Asia/Kolkata')::date
                                                from public.visits v where v.user_id = pg_temp.ck('u33'))),
  'true|1|[1, 2, 1, 1, 1]|t',
  'AC-8 Y had token 7 on the previous service day: the first check-in of today gets token 1');
select pg_temp.ck_check('AC-8 Y today: visit complete');
-- (17) 9999 cap: the next token would be 10000 → the visits token_no check (23514) refuses the whole call
insert into pg_temp.t27_r values ('e35', pg_temp.ck_run(pg_temp.ck_ci('u35', 2735, 'Z', 'tea', 'hot', 'shake')));
select is(jsonb_build_object('raised', pg_temp.j26y('e35')->'r'->>'raised', 'd', pg_temp.j26y('e35')->'d'),
  jsonb_build_object('raised', '23514', 'd', pg_temp.ck_zero()),
  'AC-8 9999 cap: Z holds token 9999 today → member_check_in raises 23514 (visits token_no 1..9999), nothing written');
-- (18) unique (center_id, service_day, token_no) as owner
select throws_ok(
  format('insert into public.visits (membership_id, user_id, center_id, service_day, token_no, request_id) '
         'values (%L, %L, %L, %L, 4, gen_random_uuid())',
         pg_temp.ck('m23@T1'), pg_temp.ck('u23'), pg_temp.ck('T1'), (now() at time zone 'Asia/Kolkata')::date),
  '23505', 'duplicate key value violates unique constraint "visits_token_per_day"',
  'AC-8 a second visit with token 4 at T1 today (owner insert) → 23505 visits_token_per_day');
-- (19) fixture wallets
select is(pg_temp.ck_fixture_wallets(), (select w from pg_temp.t27_fixture),
  'fixture wallets 10/5/3 unchanged (seed-fixtures memberships of +91 90000 00001/00002: balance and visits as at part 2 start)');

select * from finish();
rollback;
