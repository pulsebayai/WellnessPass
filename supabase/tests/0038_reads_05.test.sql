-- 05 step A6 (M1 part 3): staff/admin and member reads (AC-17, AC-18; D-56; spec Test strategy §1 rows 17, 18 and
-- §6 privacy). Spec: Data model → "M1 RLS policies", "M1 helpers" (queue_member_name, visit_refunded), "M1 views"
-- (staff_queue, staff_unserved_visits, my_visits + end_reason, ended_at, is_current_day, refunded; ledger_history
-- unchanged: its visit_token_no fills itself for CA/PA through the new visits policy). The per-persona cells are in
-- 0030; this file checks the values.
--   * staff_queue: exact column list in attnum order; the app's select list (STAFF_QUEUE_COLUMNS of @wp/domain
--     queue.ts, P-3; literal copy, pinned on the TS side by packages/domain/src/queue.test.ts) is a subset; no phone,
--     balance, profile, consent or actor column; today only (stale and B absent); is_own only for SM's own visit;
--     refunded only for the refunded visit; member_name = the membership display name (≠ the profile name); row values;
--   * staff_unserved_visits: same columns; cancelled only, day 0–6 in, day 7 out, end_reason per row;
--   * my_visits: the 4 appended columns' values (served, staff_cancelled, day_closed; is_current_day false for the
--     stale visit; refunded) and reads by visit_id in every status;
--   * ledger_history.visit_token_no: filled for CA/CB/PA rows and the refund row; staff S reads 0 rows;
--   * the reason text (marker ZQX7 in credit_ledger_notes and audit_events) never appears in staff_queue, my_visits
--     or ledger_history (row_to_json substring) for any reader;
--   * pg_class.reloptions security_invoker=true for the 3 views.
-- Fixtures: test-utils/isolation_prelude_05.psql + pg_temp.seed05() (+91 90000 030xx, in-transaction, rolled back;
-- H-1). Tests never touch fixture wallets. Every read goes through pg_temp.q05 (null-safe, tester A-5): a missing
-- relation, column or function is one not-ok line, never a file abort.
-- Red before A6 (A5 built; CI db): every staff_queue / staff_unserved_visits line (42P01 `relation
-- "public.staff_queue" does not exist`, or an empty column list); the reloptions lines of the two new views; the
-- my_visits value lines (42703 `column "end_reason" does not exist`); the CA/CB/PA ledger_history lines (tokens null);
-- the reason lines (they read staff_queue). Guards (ok before A6 too): my_visits reloptions, reads by visit_id
-- (04 my_visits already reads every status), the member and S ledger_history lines, the owner-side controls.
-- Part 2 (A9; AC-10, AC-18; D-36): a refund written by public.queue_cancel_visit (CB cancels XB's visit at B with
-- refund:true, reason marker QWV9, as service_role) is read by the member XB in ledger_history with visit_token_no
-- (token 1) and without reason or actor (no such column; the marker never appears in the row).
-- Part 3 (A11; AC-19, D-57; spec M2 tv_board, Test strategy §1 row 19): public.tv_board(p_center_slug text), the TV's
-- poll source (service_role only in 05; grants in 0037 part 8, persona cells in 0030 part 6):
--   * result signature: pg_get_function_result = TABLE(token_no integer, kind order_kind, state order_state,
--     queued_at timestamp with time zone, state_changed_at timestamp with time zone) (string equality: any added id,
--     label, name, phone or balance column fails it); identity arguments 'p_center_slug text' (06 calls
--     rpc('tv_board', {p_center_slug})); no output column named like an id, label, name, phone or balance;
--   * which orders, at A (exact kind:token:state list in result order): queued / preparing / served on visits of the
--     current service day that are not cancelled; locked, completed and cancelled orders out; a cancelled visit's
--     served tea out; the stale active visit of yesterday (v5:XA@A:y) and the seed04 visits of 2026-12-01 out;
--     a completed visit's served shake in (06 lingers it); times = the order's queued_at / state_changed_at;
--   * B: only B's rows; inactive C (which has an open order today) → 0 rows; unknown slug, malformed 'BAD_', a
--     10 KB string and a LIKE pattern 'e2e-iso3-%' → 0 rows (no oracle, equality only);
--   * limit and order: 201 extra tea orders at A → exactly 200 rows, all tea (kind before token: A's queued shake,
--     token 2, is cut), tokens 1, 1001 … 1199. queued_at is now() for every order written in this transaction, so
--     the queued_at key ties and the token decides (the queued_at key is not separable in pgTAP);
--   * timezone technique (H-7 idea, in-transaction): as owner, B's timezone is switched to one whose local date
--     differs from B's current service day (Pacific/Kiritimati, or Pacific/Pago_Pago when Kiritimati's date is the
--     same); SM's active visit of "today" leaves the board, and a visit dated the new local day appears: the
--     filter is v.service_day = private.service_day(c.timezone, now()).
--   Every data-building case runs in a plpgsql block rolled back at its end (pg_temp.tv05_case, H-4: the 201-row and
--   timezone visits are inserted as owner without debits, some with a deliberately broken shape, and never reach a
--   deferred check); calls run as service_role through pg_temp.q05 (null-safe).
-- Red before A11 (part 3; A10 built; CI db): (41)–(43) not ok (pg_get_function_result / identity arguments of a null
-- regprocedure are null; the output-name line needs the function); every board line ((45)–(47), (49)–(54), (56))
-- answers `42883 function public.tv_board(unknown) does not exist` via q05. Guards (ok before A11): the owner-side
-- controls (44), (48), (55).
-- Red before A9 (part 2; A8 built; CI db): (38) the call answers {"raised":"42883", … queue_cancel_visit … does
-- not exist}; (39) XB reads 0 refund rows; (40) holds before A9 as well (guard: no marker, no reason/actor keys).
-- Part 5 (05 T10 fix T1b, issue #82; t10-fix.md §3, §4, §8 T1b, §10): the views read names and refund flags through
-- ONE call of private.queue_visit_extras per query, with the center filter in the array form:
--   (61)–(62) (a) view text: staff_queue joins queue_visit_extras(false), staff_unserved_visits queue_visit_extras(true);
--        neither calls queue_member_name( or visit_refunded(;
--   (63)–(64) (b) as S, explain (verbose, format json) of the T10 shape (staff_queue at A, visit_status 'active') and of
--        staff_unserved_visits at A: exactly 1 plan node with "Function Name" = "queue_visit_extras"; the plan text
--        names neither per-row helper;
--   (65)–(66) (d) view text: center filter `= ANY ((ARRAY( SELECT private.my_center_ids(`, no `IN ( SELECT …
--        my_center_ids`;
--   (67)–(68) (d) as S, explain (analyze, verbose, format json) of the (b) queries (2 rows each): every plan node
--        whose Output names my_center_ids has Actual Loops ≤ 1 (no per-row my_center_ids chain), and such a node exists;
--   (69)–(78) (c) oracle: as S, SM, CA, CB, PA, every row of each view equals the M1 helpers
--        (member_name ≡ queue_member_name(membership), refunded = visit_refunded(visit)); (79)–(80) non-vacuity as CA.
-- 11 E-6 / U-8 (A4; spec AC-19, AC-21, Part 5 tv_board, Part 6 staff_queue; owner O-1 (a)): staff_queue = the 25
--   columns (07-B + 10's ice_label) + the 14 appended 11 columns in spec order (39); staff_unserved_visits keeps the
--   first 25 (unchanged by 11); the app list check gains the 14 names; tv_board returns no served row at any linger
--   (lines (45), (46), (56), (57), (59), (60) re-pinned; (56)'s new-day visit is a completed visit with its tea queued
--   so an open row proves the timezone filter); (81) a ready shake (written directly as the owner with the edge trigger
--   disabled, rolled back) comes first on the board, before every non-ready row (order by (state <> 'ready')).
--   Red before 11-M2 Parts 5–6 (A4, CI db): (1) (25 columns), (3) (14 names missing), (45), (46), (56), (57), (59),
--   (60) (served rows still returned), (81) (the ready shake sorts by kind after the tea).
-- Red before T2 (05-M4 missing; CI db): (61)–(66) (M1 text: per-row helpers, `IN ( SELECT`; 0 function scans).
-- (67)–(68) may be green on M1 (the fixture's statistics may give a hashed plan); they are the deterministic proof
-- after M4. (69)–(80) green on arrival (equal by construction on M1; the semantics proof after M4).
begin;
create extension if not exists pgtap with schema extensions;
select plan(81);

\ir test-utils/isolation_prelude_05.psql
select pg_temp.seed05();

-- the center-local day of each center (as owner, before any role switch), readable by every role
create temp table day05 (center text primary key, d date not null);
insert into pg_temp.day05 (center, d)
select l, private.service_day(c.timezone, now())
  from unnest(array['A', 'B', 'C']) as u(l) join public.centers c on c.id = pg_temp.fx(l);
grant select on pg_temp.day05 to public;
create function pg_temp.d05(p text) returns date language sql stable as $$ select d from pg_temp.day05 where center = p $$;

-- (1)–(4) columns ------------------------------------------------------------------------------------------------
create temp table cols05 (i int primary key, c text not null);
insert into pg_temp.cols05 (i, c)
select i, c from unnest(array[
  'visit_id:uuid', 'center_id:uuid', 'service_day:date', 'token_no:integer', 'visit_status:visit_status',
  'end_reason:visit_end_reason', 'accepted_at:timestamp with time zone', 'ended_at:timestamp with time zone',
  'member_name:text', 'is_own:boolean', 'tea_order_id:uuid', 'tea_state:order_state', 'tea_label:text',
  'temperature_label:text', 'surprise:boolean', 'tea_queued_at:timestamp with time zone',
  'tea_state_changed_at:timestamp with time zone', 'shake_order_id:uuid', 'shake_state:order_state',
  'shake_label:text', 'shake_queued_at:timestamp with time zone', 'shake_state_changed_at:timestamp with time zone',
  'refunded:boolean', 'visit_kind:visit_kind', 'ice_label:text',
  -- 11 (AC-19): the 14 appended columns, in spec Part 6 order (E-6)
  'tea_preparing_at:timestamp with time zone', 'tea_ready_at:timestamp with time zone',
  'tea_served_at:timestamp with time zone', 'tea_owner_id:uuid', 'tea_owner_name:text', 'tea_is_mine:boolean',
  'tea_owner_since:timestamp with time zone', 'shake_preparing_at:timestamp with time zone',
  'shake_ready_at:timestamp with time zone', 'shake_served_at:timestamp with time zone', 'shake_owner_id:uuid',
  'shake_owner_name:text', 'shake_is_mine:boolean', 'shake_owner_since:timestamp with time zone'])
  with ordinality as x(c, i);
create function pg_temp.viewcols05(p_view text) returns text[] language sql stable as $$
  select array(select a.attname || ':' || regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', '')
                 from pg_attribute a
                where a.attrelid = to_regclass('public.' || p_view) and a.attnum > 0 and not a.attisdropped
                order by a.attnum)
$$;
select is(pg_temp.viewcols05('staff_queue'), array(select c from pg_temp.cols05 order by i),
  'staff_queue: exactly the 39 spec columns in spec order (names + types; 25 + 11''s 14, E-6)');
select is(pg_temp.viewcols05('staff_unserved_visits'), array(select c from pg_temp.cols05 where i <= 25 order by i),
  'staff_unserved_visits: the first 25 of those columns in the same order (spec: the same select list; unchanged by 11, U-8)');
-- the app's explicit select list (@wp/domain STAFF_QUEUE_COLUMNS, P-3 / AC-28): every name is a staff_queue column
select is(
  array(select n from unnest(array['visit_id', 'center_id', 'service_day', 'token_no', 'visit_status', 'member_name',
                                   'is_own', 'tea_order_id', 'tea_state', 'tea_label', 'temperature_label', 'surprise',
                                   'tea_queued_at', 'tea_state_changed_at', 'shake_order_id', 'shake_state',
                                   'shake_label', 'shake_queued_at', 'shake_state_changed_at', 'refunded',
                                   -- 11 (E-6, AC-19): the 14 appended names of STAFF_QUEUE_COLUMNS
                                   'tea_preparing_at', 'tea_ready_at', 'tea_served_at', 'tea_owner_id',
                                   'tea_owner_name', 'tea_is_mine', 'tea_owner_since', 'shake_preparing_at',
                                   'shake_ready_at', 'shake_served_at', 'shake_owner_id', 'shake_owner_name',
                                   'shake_is_mine', 'shake_owner_since']) as u(n)
        except
        select split_part(c, ':', 1) from unnest(pg_temp.viewcols05('staff_queue')) as v(c)
        order by 1),
  '{}'::text[],
  'STAFF_QUEUE_COLUMNS (the 20 names the app selects, @wp/domain queue.ts, + 11''s 14) are all staff_queue columns; missing listed');
select ok(
  to_regclass('public.staff_queue') is not null and to_regclass('public.staff_unserved_visits') is not null
  and not exists (select 1 from pg_attribute a
                   where a.attrelid in (to_regclass('public.staff_queue'), to_regclass('public.staff_unserved_visits'))
                     and a.attnum > 0 and not a.attisdropped
                     and a.attname ~ '(phone|balance|profile|consent|pin|display_name|actor|note|quantity)'),
  'privacy: both staff views exist and have no phone, balance, profile, consent, PIN, display_name, actor or note column');

-- (5)–(7) security_invoker on the three views (create or replace without the option would drop it; I-7) ------------
select ok(coalesce((select c.reloptions @> array['security_invoker=true'] from pg_class c
                     where c.oid = to_regclass('public.' || v)), false),
  format('pg_class.reloptions of %s holds security_invoker=true', v))
  from unnest(array['my_visits', 'staff_queue', 'staff_unserved_visits']) with ordinality as x(v, i)
 order by i;

-- (8)–(11) staff_queue: today only, is_own, refunded --------------------------------------------------------------
create function pg_temp.flags05(p_col text) returns text language sql as $$
  select pg_temp.q05(format($q$ select array_to_string(array(
                                  select x.s from (
                                    select pg_temp.lbl(visit_id) || '=' || coalesce(%I::text, '<null>') as s
                                      from public.staff_queue
                                  ) x order by x.s collate "C"), ';') $q$, p_col))
$$;
select pg_temp.as05('S');
select is(
  pg_temp.q05(format($q$ select format('rows=%%s stale=%%s b=%%s not_today=%%s', count(*),
                                       count(*) filter (where visit_id = %L), count(*) filter (where center_id = %L),
                                       count(*) filter (where service_day <> %L::date))
                           from public.staff_queue $q$,
                     pg_temp.fx('v5:XA@A:y'), pg_temp.fx('B'), pg_temp.d05('A'))),
  'rows=3 stale=0 b=0 not_today=0',
  'staff_queue as S: today''s 3 A visits only (the stale active visit of yesterday and every B visit absent)');
select is(pg_temp.flags05('is_own'),
  'v5:SM@A:now=false;v5:XA2@A:now=false;v5:XA2@A:r=false',
  'staff_queue as S: is_own false on every row (S has no visit)');
reset role;
select pg_temp.as05('SM');
select is(pg_temp.flags05('is_own'),
  'v5:SM@A:now=true;v5:XA2@A:now=false;v5:XA2@A:r=false',
  'staff_queue as SM: is_own true only for SM''s own visit');
reset role;
select pg_temp.as05('CA');
select is(pg_temp.flags05('refunded'),
  'v5:SM@A:now=false;v5:XA2@A:now=false;v5:XA2@A:r=true',
  'staff_queue as CA: refunded true only for the refunded visit');
reset role;

-- (12)–(13) member_name = the membership display name, which differs from the profile name ------------------------
select is(
  (select format('memberships=%s same_as_profile=%s', count(*), count(*) filter (where m.display_name = p.display_name))
     from public.center_memberships m join public.profiles p on p.id = m.user_id
    where m.id in (pg_temp.fx('m:XA@A'), pg_temp.fx('m:XA2@A'), pg_temp.fx('m:SM@A'), pg_temp.fx('m:SM@B'),
                   pg_temp.fx('m:XB@B'))),
  'memberships=5 same_as_profile=0',
  'control (owner): the 5 memberships with seed05 visits have a display name different from their profile name');
select pg_temp.as05('CA');
select is(
  pg_temp.q05($q$ select format('mismatch=%s rows=%s', count(*) filter (where q.member_name is distinct from m.display_name),
                                count(*))
                    from public.staff_queue q
                    join public.visits v on v.id = q.visit_id
                    join public.center_memberships m on m.id = v.membership_id $q$),
  'mismatch=0 rows=3',
  'staff_queue as CA: every member_name equals the visit''s membership display name');
reset role;

-- (14)–(15) staff_queue row values (as S) ------------------------------------------------------------------------
create function pg_temp.row05(p_v text) returns text language sql as $$
  select pg_temp.q05(format($q$
    select format('center=%%s day=%%s token=%%s status=%%s end_reason=%%s ended=%%s tea=%%s/%%s/%%s/%%s surprise=%%s tea_queued=%%s '
                  'shake=%%s/%%s/%%s shake_queued=%%s changed=%%s refunded=%%s',
                  pg_temp.lbl(center_id), service_day - %L::date, token_no, visit_status, coalesce(end_reason::text, '<null>'),
                  (ended_at is not null)::text, pg_temp.lbl(tea_order_id), tea_state, tea_label, temperature_label,
                  surprise::text, (tea_queued_at is not null)::text, pg_temp.lbl(shake_order_id), shake_state, shake_label,
                  (shake_queued_at is not null)::text,
                  (tea_state_changed_at is not null and shake_state_changed_at is not null and accepted_at is not null)::text,
                  refunded::text)
      from public.staff_queue where visit_id = %L $q$, pg_temp.d05('A'), pg_temp.fx(p_v)))
$$;
select pg_temp.as05('S');
select is(pg_temp.row05('v5:SM@A:now'),
  'center=A day=0 token=2 status=active end_reason=<null> ended=false tea=o5:SM@A:now:tea/completed/E2E Iso4 Ginger/E2E Iso4 Warm surprise=false tea_queued=true '
  'shake=o5:SM@A:now:shake/queued/E2E Iso4 Vanilla shake_queued=true changed=true refunded=false',
  'staff_queue as S: the row of SM''s active visit (tea completed, shake unlocked and queued; labels from the orders)');
select is(pg_temp.row05('v5:XA2@A:r'),
  'center=A day=0 token=3 status=cancelled end_reason=staff_cancelled ended=true tea=o5:XA2@A:r:tea/cancelled/E2E Iso4 Ginger/E2E Iso4 Warm surprise=false tea_queued=true '
  'shake=o5:XA2@A:r:shake/cancelled/E2E Iso4 Vanilla shake_queued=false changed=true refunded=true',
  'staff_queue as S: the row of today''s cancelled, refunded visit (staff_cancelled, ended, refunded)');
reset role;

-- (16)–(18) staff_unserved_visits ----------------------------------------------------------------------------------
create function pg_temp.unserved05(p_center text) returns text language sql as $$
  select pg_temp.q05(format($q$ select array_to_string(array(
                                  select x.s from (
                                    select pg_temp.lbl(visit_id) || '|' || coalesce(end_reason::text, '<null>') || '|'
                                           || (service_day - %L::date) || '|' || refunded::text || '|' || visit_status as s
                                      from public.staff_unserved_visits
                                  ) x order by x.s collate "C"), ';') $q$,
                            pg_temp.d05(p_center)))
$$;
select pg_temp.as05('CA');
select is(pg_temp.unserved05('A'),
  'v5:XA2@A:r|staff_cancelled|0|true|cancelled;v5:XA@A:d6|day_closed|-6|false|cancelled',
  'staff_unserved_visits as CA: A''s cancelled visits of days 0 and −6 with end_reason and refunded (day −7 out)');
reset role;
select pg_temp.as05('S');
select is(
  pg_temp.q05(format($q$ select format('d7=%%s min_day=%%s not_cancelled=%%s', count(*) filter (where visit_id = %L),
                                       coalesce(min(service_day - %L::date)::text, '<null>'),
                                       count(*) filter (where visit_status <> 'cancelled'))
                           from public.staff_unserved_visits $q$, pg_temp.fx('v5:XA@A:d7'), pg_temp.d05('A'))),
  'd7=0 min_day=-6 not_cancelled=0',
  'staff_unserved_visits as S: cancelled only, the oldest row is day −6, the day −7 visit is absent');
reset role;
select pg_temp.as05('CB');
select is(pg_temp.unserved05('B'),
  'v5:XB@B:c|staff_cancelled|-2|false|cancelled',
  'staff_unserved_visits as CB: B''s cancelled visit only');
reset role;

-- (19)–(22) my_visits: the 4 appended columns -----------------------------------------------------------------------
create function pg_temp.mine05() returns text language sql as $$
  select pg_temp.q05($q$ select array_to_string(array(
                           select x.s from (
                             select pg_temp.lbl(visit_id) || '|' || status || '|' || coalesce(end_reason::text, '<null>')
                                    || '|' || (ended_at is not null)::text || '|' || is_current_day::text || '|' || refunded::text as s
                               from public.my_visits
                           ) x order by x.s collate "C"), ';') $q$)
$$;
select pg_temp.as05('XA');
select is(pg_temp.mine05(),
  'v5:XA@A:d6|cancelled|day_closed|true|false|false;v5:XA@A:d7|cancelled|staff_cancelled|true|false|false;'
  'v5:XA@A:y|active|<null>|false|false|false',
  'my_visits as XA: day_closed and staff_cancelled visits ended; the stale active visit has is_current_day false');
reset role;
select pg_temp.as05('XA2');
select is(pg_temp.mine05(),
  'v5:XA2@A:now|active|<null>|false|true|false;v5:XA2@A:r|cancelled|staff_cancelled|true|true|true',
  'my_visits as XA2: today''s visits (is_current_day true); the cancelled one is refunded');
reset role;
select pg_temp.as05('MAB');
select is(
  pg_temp.q05(format($q$ select pg_temp.lbl(visit_id) || '|' || status || '|' || coalesce(end_reason::text, '<null>')
                                || '|' || (ended_at is not null)::text || '|' || is_current_day::text || '|' || refunded::text
                           from public.my_visits where visit_id = %L $q$, pg_temp.fx('v4:MAB@B'))),
  'v4:MAB@B|completed|served|true|false|false',
  'my_visits as MAB: the completed visit has end_reason served and ended_at');
reset role;
select pg_temp.as05('SM');
select is(pg_temp.mine05(),
  'v4:SM@A|cancelled|day_closed|true|false|false;v5:SM@A:now|active|<null>|false|true|false;'
  'v5:SM@B:now|active|<null>|false|true|false',
  'my_visits as SM (staff@A, member@A and @B): own visits only, with the 4 new columns');
reset role;

-- (23)–(25) my_visits by visit_id in every status (AC-18; later reads of the member app) ---------------------------
select pg_temp.as05('XA');
select is(
  pg_temp.q05(format($q$ select format('d6=%%s d7=%%s y=%%s',
                                       (select status from public.my_visits where visit_id = %L),
                                       (select status from public.my_visits where visit_id = %L),
                                       (select status from public.my_visits where visit_id = %L)) $q$,
                     pg_temp.fx('v5:XA@A:d6'), pg_temp.fx('v5:XA@A:d7'), pg_temp.fx('v5:XA@A:y'))),
  'd6=cancelled d7=cancelled y=active',
  'my_visits as XA by visit_id: cancelled (day_closed, staff_cancelled) and active visits are readable');
reset role;
select pg_temp.as05('XA2');
select is(
  pg_temp.q05(format($q$ select format('r=%%s now=%%s',
                                       (select status from public.my_visits where visit_id = %L),
                                       (select status from public.my_visits where visit_id = %L)) $q$,
                     pg_temp.fx('v5:XA2@A:r'), pg_temp.fx('v5:XA2@A:now'))),
  'r=cancelled now=active',
  'my_visits as XA2 by visit_id: the refunded cancelled visit and the active one');
reset role;
select pg_temp.as05('MAB');
select is(
  pg_temp.q05(format($q$ select status::text from public.my_visits where visit_id = %L $q$, pg_temp.fx('v4:MAB@B'))),
  'completed',
  'my_visits as MAB by visit_id: the completed visit');
reset role;

-- (26)–(30) ledger_history.visit_token_no (04 R-4 closed: filled for CA/PA through the visits policy) ---------------
create function pg_temp.tokens05() returns text language sql as $$
  select pg_temp.q05($q$ select format('debits=%s with_token=%s mismatched=%s refund=%s',
                                       count(*) filter (where t.kind = 'debit'),
                                       count(*) filter (where t.kind = 'debit' and h.visit_token_no is not null),
                                       count(*) filter (where h.visit_token_no is distinct from t.token_no),
                                       coalesce((max(h.visit_token_no) filter (where t.kind = 'refund'))::text, '<null>'))
                           from public.ledger_history h join pg_temp.iso05_tokens t on t.entry_id = h.id $q$)
$$;
select pg_temp.as05('CA');
select is(pg_temp.tokens05(), 'debits=11 with_token=11 mismatched=0 refund=3',
  'ledger_history as CA: every A debit and the refund carry their visit''s token');
reset role;
select pg_temp.as05('CB');
select is(pg_temp.tokens05(), 'debits=4 with_token=4 mismatched=0 refund=<null>',
  'ledger_history as CB: every B debit carries its token (no refund at B)');
reset role;
select pg_temp.as05('PA');
select is(pg_temp.tokens05(), 'debits=18 with_token=18 mismatched=0 refund=3',
  'ledger_history as PA: every debit (A, B, inactive C) and the refund carry their tokens');
reset role;
select pg_temp.as05('XA2');
select is(pg_temp.tokens05(), 'debits=2 with_token=2 mismatched=0 refund=3',
  'ledger_history as XA2 (member): own debits and own refund row carry the token');
reset role;
select pg_temp.as05('S');
select is(pg_temp.q05($q$ select count(*)::text from public.ledger_history $q$), '0',
  'ledger_history as S (staff only): 0 rows (staff do not read the ledger)');
reset role;

-- (31)–(37) the reason text never reaches staff_queue, my_visits or ledger_history ---------------------------------
select is(
  (select format('notes=%s audit=%s',
                 (select count(*) from public.credit_ledger_notes where reason like '%ZQX7%'),
                 (select count(*) from public.audit_events where reason like '%ZQX7%')))
  , 'notes=1 audit=1',
  'control (owner): the reason marker ZQX7 is stored once in credit_ledger_notes and once in audit_events');
create function pg_temp.reason05() returns text language sql as $$
  select pg_temp.q05($q$ select format('staff_queue=%s my_visits=%s ledger_history=%s',
      (select count(*) from public.staff_queue q where row_to_json(q)::text like '%ZQX7%'),
      (select count(*) from public.my_visits q where row_to_json(q)::text like '%ZQX7%'),
      (select count(*) from public.ledger_history q where row_to_json(q)::text like '%ZQX7%')) $q$)
$$;
create function pg_temp.reason_all05() returns setof text language plpgsql as $$
declare p text;
begin
  foreach p in array array['S', 'SM', 'CA', 'CB', 'PA', 'XA2'] loop
    perform pg_temp.as05(p);
    return next is(pg_temp.reason05(), 'staff_queue=0 my_visits=0 ledger_history=0',
                   format('reason text never in staff_queue, my_visits, ledger_history as %s', p));
    perform set_config('role', 'none', true);
  end loop;
end $$;
select * from pg_temp.reason_all05();
reset role;

-- (38)–(40) part 2 (A9): the member reads a function-written refund with its token, without reason or actor -------
create function pg_temp.cancel38() returns text language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    r := public.queue_cancel_visit(pg_temp.fx('CB'), '00000000-0000-4000-9000-000000003801'::uuid,
                                   encode(sha256(convert_to('e2e-t38-request-1', 'UTF8')), 'hex'),
                                   pg_temp.fx('v5:XB@B:now'), 'E2E t38 member left QWV9'::text, true);
    perform set_config('role', 'none', true);
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return format('ok=%s refund_set=%s notes_marker=%s', coalesce(r ->> 'ok', r::text),
                (r ->> 'refundEntryId' is not null)::text,
                (select count(*) from public.credit_ledger_notes n where n.reason like '%QWV9%'));
end $$;
select is(pg_temp.cancel38(), 'ok=true refund_set=true notes_marker=1',
  'AC-10 setup: CB cancels XB''s visit at B with refund:true through queue_cancel_visit (service_role) → ok, a refund, its notes row holds the reason');
select pg_temp.as05('XB');
select is(pg_temp.q05(format($q$ select format('refunds=%%s qty=%%s token=%%s', count(*), max(h.quantity),
                                               coalesce(max(h.visit_token_no)::text, '<null>'))
                                   from public.ledger_history h
                                  where h.visit_id = %L and h.entry_type = 'refund' $q$, pg_temp.fx('v5:XB@B:now'))),
  'refunds=1 qty=1 token=1',
  'AC-10/AC-18 ledger_history as XB (member): the refund row (+1) carries visit_token_no 1');
select is(pg_temp.q05($q$ select format('marker=%s reason_or_actor_keys=%s',
                                        count(*) filter (where row_to_json(h)::text like '%QWV9%'),
                                        count(*) filter (where (to_jsonb(h) ?| array['reason', 'actor_id', 'actor_role', 'request_id'])))
                            from public.ledger_history h $q$),
  'marker=0 reason_or_actor_keys=0',
  'AC-10/D-36 ledger_history as XB: no row carries the reason text or a reason / actor / request column');
reset role;

-- (41)–(56) part 3 (A11): public.tv_board(slug), the TV-safe read (AC-19) ----------------------------------------
-- (41)–(43) signature
select is(
  replace(pg_get_function_result(to_regprocedure('public.tv_board(text)')), 'public.', ''),
  'TABLE(token_no integer, kind order_kind, state order_state, queued_at timestamp with time zone, state_changed_at timestamp with time zone)',
  'tv_board: result columns exactly token_no, kind, state, queued_at, state_changed_at (names, types, order)');
select is(
  pg_get_function_identity_arguments(to_regprocedure('public.tv_board(text)')),
  'p_center_slug text',
  'tv_board: one argument p_center_slug text (06 calls rpc(''tv_board'', {p_center_slug}))');
select ok(
  to_regprocedure('public.tv_board(text)') is not null
  and not exists (select 1
                    from pg_proc p, unnest(p.proargnames, p.proargmodes) as a(n, m)
                   where p.oid = to_regprocedure('public.tv_board(text)') and a.m::text = 't'
                     and a.n ~ '(^id$|_id$|label|name|phone|balance|member|user|profile|code|reason|actor|surprise)'),
  'tv_board privacy: no output column named like an id, label, name, phone, balance, member, code or reason');

-- one case = setup (as owner) + one read (as service_role or owner), rolled back at its end (H-4)
create function pg_temp.tv05_case(p_setup text, p_sql text, p_as text default 'service_role') returns text
language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    if p_setup is not null then
      execute p_setup;
    end if;
    if p_as = 'service_role' then
      perform pg_temp.as04('service_role');
    end if;
    v := pg_temp.q05(p_sql);
    raise exception 'tv05 case rollback' using errcode = 'WP011';
  exception
    when sqlstate 'WP011' then null;
    when others then v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- owner: a visit of membership p_m ('XA@A') on day p_day with token p_tok, inserted in its final status; orders
-- start as the insert trigger requires (tea queued, shake locked) and walk allowed edges to the shape. No debit
-- (the case is rolled back before any deferred check).
--   completed_served   : visit completed/served, tea completed, shake served   (consistent)
--   cancelled_tea_served: visit cancelled/staff_cancelled, tea served, shake cancelled (consistent)
--   completed_tea_queued: visit completed/served, tea queued, shake locked     (broken shape, bulk rows only)
create function pg_temp.tv05_visit(p_m text, p_day date, p_tok int, p_shape text) returns void language plpgsql as $$
declare
  v_ctr text := split_part(p_m, '@', 2);
  v_m uuid := pg_temp.fx('m:' || p_m);
  v_u uuid := pg_temp.fx(split_part(p_m, '@', 1));
  v_c uuid := pg_temp.fx(split_part(p_m, '@', 2));
  v_v uuid := gen_random_uuid(); v_ot uuid := gen_random_uuid(); v_os uuid := gen_random_uuid();
begin
  insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, status, end_reason,
                             ended_at, request_id)
  values (v_v, v_m, v_u, v_c, p_day, p_tok,
          case when p_shape = 'cancelled_tea_served' then 'cancelled' else 'completed' end::public.visit_status,
          case when p_shape = 'cancelled_tea_served' then 'staff_cancelled' else 'served' end::public.visit_end_reason,
          now(), gen_random_uuid());
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label)
  select v_ot, v_v, v_u, v_c, 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label
    from public.menu_items f, public.menu_items t
   where f.id = pg_temp.fx('mi4:' || v_ctr || ':tea') and t.id = pg_temp.fx('mi4:' || v_ctr || ':hot');
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label)
  select v_os, v_v, v_u, v_c, 'shake', 'locked', s.id, s.code, s.label
    from public.menu_items s
   where s.id = pg_temp.fx('mi4:' || v_ctr || ':shake');
  -- 11 A5 (E-6): the start names an owner (orders: owner required) and walks pass `ready`; the pre-11 walk is taken
  -- only while the A5 cut-over is absent (marker: CHECK orders_owner_shape), so this setup never aborts the file
  if p_shape in ('completed_served', 'cancelled_tea_served') then
    update public.orders set state = 'preparing', owner_id = gen_random_uuid() where id = v_ot;
    if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
      update public.orders set state = 'ready' where id = v_ot;
    end if;
    update public.orders set state = 'served'    where id = v_ot;
  end if;
  if p_shape = 'completed_served' then
    update public.orders set state = 'completed' where id = v_ot;
    update public.orders set state = 'queued'    where id = v_os;
    update public.orders set state = 'preparing', owner_id = gen_random_uuid() where id = v_os;
    if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
      update public.orders set state = 'ready' where id = v_os;
    end if;
    update public.orders set state = 'served'    where id = v_os;
  elsif p_shape = 'cancelled_tea_served' then
    update public.orders set state = 'cancelled' where id = v_os;
  end if;
end $$;

-- the board of a slug as 'kind:token:state;…' in result order ('<empty>' for 0 rows)
create function pg_temp.tv05_board_sql(p_slug text) returns text language sql immutable as $$
  select format($q$ select coalesce(string_agg(t.kind::text || ':' || t.token_no::text || ':' || t.state::text, ';'
                                               order by t.ordinality), '<empty>')
                      from public.tv_board(%L::text) with ordinality as t $q$, p_slug)
$$;
create function pg_temp.tv05_count_sql(p_slug text) returns text language sql immutable as $$
  select format($q$ select format('rows=%%s', count(*)) from public.tv_board(%L::text) $q$, p_slug)
$$;

-- A's extra shapes for today: v101 completed (shake served → on the board), v102 cancelled with its tea served (off)
create temp table tv05_setup (k text primary key, sql text not null);
insert into pg_temp.tv05_setup (k, sql) values
  ('A', format($s$ select pg_temp.tv05_visit('XA@A', %L::date, 101, 'completed_served'),
                          pg_temp.tv05_visit('XA@A', %L::date, 102, 'cancelled_tea_served') $s$,
               pg_temp.d05('A'), pg_temp.d05('A')));

-- (44) control (owner): A holds what the board lines rely on — today: XA2's tea preparing + shake locked, SM's tea
-- completed + shake queued, the cancelled refunded visit, v101's served shake, v102's served tea on a cancelled
-- visit; other days: yesterday's stale active visit with its tea queued, the 2026-12-01 seed04 visits with tea queued
select is(
  pg_temp.tv05_case((select sql from pg_temp.tv05_setup where k = 'A'),
    format($q$ select format('today=%%s cancelled_visit_open=%%s other_day_open=%%s',
                             string_agg(o.kind::text || ':' || v.token_no::text || ':' || o.state::text || ':' || v.status::text,
                                        ',' order by o.kind, v.token_no) filter (where v.service_day = %L::date),
                             count(*) filter (where v.service_day = %L::date and v.status = 'cancelled'
                                                and o.state in ('queued', 'preparing', 'served')),
                             count(*) filter (where v.service_day <> %L::date and v.status <> 'cancelled'
                                                and o.state in ('queued', 'preparing', 'served')))
                 from public.orders o join public.visits v on v.id = o.visit_id
                where v.center_id = %L $q$,
           pg_temp.d05('A'), pg_temp.d05('A'), pg_temp.d05('A'), pg_temp.fx('A')),
    'owner'),
  'today=tea:1:preparing:active,tea:2:completed:active,tea:3:cancelled:cancelled,tea:101:completed:completed,'
  'tea:102:served:cancelled,shake:1:locked:active,shake:2:queued:active,shake:3:cancelled:cancelled,'
  'shake:101:served:completed,shake:102:cancelled:cancelled cancelled_visit_open=1 other_day_open=5',
  'tv_board control (owner): A''s orders today by kind/token/state/visit status; 1 open order on a cancelled visit; '
  '5 open orders on other days (stale y + the 4 active seed04 visits of 2026-12-01)');

-- (45)–(46) A's board
select is(
  pg_temp.tv05_case((select sql from pg_temp.tv05_setup where k = 'A'), pg_temp.tv05_board_sql('e2e-iso3-a')),
  'tea:1:preparing;shake:2:queued',
  'tv_board(A): today''s queued/preparing orders of non-cancelled visits, ordered kind, queued_at, token '
  '(served (11, O-1 (a): v101''s shake), locked, completed, cancelled orders, the cancelled visit''s served tea and other days out)');
select is(
  pg_temp.tv05_case((select sql from pg_temp.tv05_setup where k = 'A'),
    $q$ select format('rows=%s times_now=%s', count(*),
                      count(*) filter (where queued_at = now() and state_changed_at = now()))
          from public.tv_board('e2e-iso3-a'::text) $q$),
  'rows=2 times_now=2',
  'tv_board(A): queued_at and state_changed_at are the orders'' own times (all written in this transaction)');

-- (47) B's board: no A row; XB's token-1 visit was cancelled by queue_cancel_visit in (38), so only SM's token 2
select is(
  pg_temp.tv05_case(null, pg_temp.tv05_board_sql('e2e-iso3-b')),
  'tea:2:queued',
  'tv_board(B): B''s rows only (SM token 2); XB''s visit cancelled in (38) and B''s completed 2026-12-01 visit out');

-- (48)–(49) inactive C, which has an open order today
select is(
  (select format('active=%s today_open=%s', c.is_active::text,
                 (select count(*) from public.orders o join public.visits v on v.id = o.visit_id
                   where v.center_id = c.id and v.service_day = pg_temp.d05('C') and v.status <> 'cancelled'
                     and o.state in ('queued', 'preparing', 'served')))
     from public.centers c where c.id = pg_temp.fx('C')),
  'active=false today_open=1',
  'tv_board control (owner): C is inactive and has 1 open order today (MC''s tea queued)');
select is(pg_temp.tv05_case(null, pg_temp.tv05_count_sql('e2e-iso3-c')), 'rows=0',
  'tv_board(inactive C) → 0 rows');

-- (50)–(53) unknown and malformed slugs → 0 rows, no error
select is(pg_temp.tv05_case(null, pg_temp.tv05_count_sql('e2e-no-such-center')), 'rows=0',
  'tv_board(unknown slug) → 0 rows');
select is(pg_temp.tv05_case(null, pg_temp.tv05_count_sql('BAD_')), 'rows=0',
  'tv_board(''BAD_'') → 0 rows');
select is(pg_temp.tv05_case(null, pg_temp.tv05_count_sql(repeat('x', 10240))), 'rows=0',
  'tv_board(10 KB string) → 0 rows');
select is(pg_temp.tv05_case(null, pg_temp.tv05_count_sql('e2e-iso3-%')), 'rows=0',
  'tv_board(''e2e-iso3-%'') → 0 rows (slug equality, not a pattern)');

-- (54) at most 200 rows, kind before token: 201 extra tea orders at A (tokens 1001–1201, queued)
select is(
  pg_temp.tv05_case(
    format($s$ select pg_temp.tv05_visit('XA@A', %L::date, t, 'completed_tea_queued') from generate_series(1001, 1201) as g(t) $s$,
           pg_temp.d05('A')),
    $q$ select format('rows=%s tea=%s first=%s second=%s last=%s',
                      count(*), count(*) filter (where t.kind::text = 'tea'),
                      max(t.kind::text || ':' || t.token_no::text) filter (where t.ordinality = 1),
                      max(t.kind::text || ':' || t.token_no::text) filter (where t.ordinality = 2),
                      max(t.kind::text || ':' || t.token_no::text) filter (where t.ordinality = 200))
          from public.tv_board('e2e-iso3-a'::text) with ordinality as t $q$),
  'rows=200 tea=200 first=tea:1 second=tea:1001 last=tea:1199',
  'tv_board(A) with 203 qualifying orders → 200 rows: all tea first (the queued shake, token 2, is cut), then token');

-- (55)–(56) timezone technique: B's current service day moves with centers.timezone
create temp table tv05_tz (tz text not null, d date not null, d_old date not null);
insert into pg_temp.tv05_tz (tz, d, d_old)
select x.tz, private.service_day(x.tz, now()), pg_temp.d05('B')
  from (select case when private.service_day('Pacific/Kiritimati', now()) <> pg_temp.d05('B')
                    then 'Pacific/Kiritimati' else 'Pacific/Pago_Pago' end as tz) x;
grant select on pg_temp.tv05_tz to public;
create function pg_temp.tv05_tz_setup() returns void language plpgsql as $$
declare v_tz text; v_d date;
begin
  select tz, d into v_tz, v_d from pg_temp.tv05_tz;
  update public.centers set timezone = v_tz where id = pg_temp.fx('B');
  -- 11 (E-6): a visit of the new local day with an open (queued) tea; served rows no longer reach the board
  perform pg_temp.tv05_visit('XB@B', v_d, 77, 'completed_tea_queued');
end $$;
insert into pg_temp.tv05_setup (k, sql) values
  ('tz', $s$ select pg_temp.tv05_tz_setup() $s$);
select is(
  pg_temp.tv05_case((select sql from pg_temp.tv05_setup where k = 'tz'),
    format($q$ select format('new_day_differs=%%s service_day_now=%%s old_day_active=%%s',
                             ((select d from pg_temp.tv05_tz) <> (select d_old from pg_temp.tv05_tz))::text,
                             (private.service_day(c.timezone, now()) = (select d from pg_temp.tv05_tz))::text,
                             (select count(*) from public.visits v
                               where v.center_id = c.id and v.status = 'active'
                                 and v.service_day = (select d_old from pg_temp.tv05_tz)))
                 from public.centers c where c.id = %L $q$, pg_temp.fx('B')),
    'owner'),
  'new_day_differs=true service_day_now=true old_day_active=1',
  'tv_board control (owner): B''s timezone moved to a zone whose local date differs; SM''s visit of the old day stays active');
select is(
  pg_temp.tv05_case((select sql from pg_temp.tv05_setup where k = 'tz'), pg_temp.tv05_board_sql('e2e-iso3-b')),
  'tea:77:queued',
  'tv_board(B) after the timezone change: the old day''s visits are off, the visit of the new local day is on (its queued tea)');

-- (57)–(60) part 4 (A21a; reviewer I-1, Owner decision 11, Deviation D-13; spec AC-19 row set, M2 tv_board exact
-- body, Test strategy §1 row 19): tv_board returns open orders (queued, preparing) and served orders only while
-- served_at > now() − platform_settings.tv_served_linger_s (strict; default 60; 0 → no served row), ordered
-- (state = 'served'), kind, queued_at, token_no, limit 200 — so open rows come first under the cap and a day of
-- served shakes never pushes a new open order off the board.
-- Technique: every case runs in pg_temp.tv05_case (setup as owner, read as service_role, rolled back). A served
-- shake is made "served long ago" by pg_temp.tv21_backdate, as owner inside the case: the pending
-- orders_state_consistent events are fired first (set constraints … immediate: ALTER TABLE refuses a table with
-- pending trigger events), orders_before_update is disabled, the shake's queued_at / preparing_at / served_at /
-- state_changed_at are moved back (served_at = now() − p_ago s, queued 120 s and preparing 60 s before that, as a
-- real serve would be), then the trigger is enabled again and the constraint deferred again — the 0033 precedent,
-- restored inside the same (rolled-back) transaction. Every bulk visit has a consistent shape.
-- Red before A21a (CI db; old body: served rows of the whole day, order by kind, queued_at, token_no):
--   (57) rows=200 past_linger=199 (the backdated served shakes fill the cap; the queued shake 2 and the
--        within-linger shake 101 are cut);
--   (58) shake:101:served is returned at linger 0;
--   (59) shake:201 (served exactly 60 s ago) is returned, and before the queued shake;
--   (60) open=2: the queued shake 1300 (highest token, same queued_at) is cut by the cap.

-- owner, inside a case: backdate the served shakes of A's visits of today with tokens p_from..p_to
create function pg_temp.tv21_backdate(p_from int, p_to int, p_ago int) returns void language plpgsql as $$
begin
  set constraints public.orders_state_consistent immediate;
  alter table public.orders disable trigger orders_before_update;
  update public.orders o
     set queued_at        = now() - make_interval(secs => p_ago + 120),
         preparing_at     = now() - make_interval(secs => p_ago + 60),
         served_at        = now() - make_interval(secs => p_ago),
         state_changed_at = now() - make_interval(secs => p_ago)
    from public.visits v
   where v.id = o.visit_id and v.center_id = pg_temp.fx('A') and v.service_day = pg_temp.d05('A')
     and v.token_no between p_from and p_to and o.kind = 'shake' and o.state = 'served';
  set constraints public.orders_state_consistent immediate;
  alter table public.orders enable trigger orders_before_update;
  set constraints public.orders_state_consistent deferred;
end $$;

-- owner: an ACTIVE visit of membership p_m on day p_day with token p_tok, tea completed and shake queued
-- (walked through allowed edges; no debit: the case is rolled back before any deferred check)
create function pg_temp.tv21_active_sq(p_m text, p_day date, p_tok int) returns void language plpgsql as $$
declare
  v_ctr text := split_part(p_m, '@', 2);
  v_m uuid := pg_temp.fx('m:' || p_m);
  v_u uuid := pg_temp.fx(split_part(p_m, '@', 1));
  v_c uuid := pg_temp.fx(split_part(p_m, '@', 2));
  v_v uuid := gen_random_uuid(); v_ot uuid := gen_random_uuid(); v_os uuid := gen_random_uuid();
begin
  insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id)
  values (v_v, v_m, v_u, v_c, p_day, p_tok, gen_random_uuid());
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                             temperature_id, temperature_code, temperature_label)
  select v_ot, v_v, v_u, v_c, 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label
    from public.menu_items f, public.menu_items t
   where f.id = pg_temp.fx('mi4:' || v_ctr || ':tea') and t.id = pg_temp.fx('mi4:' || v_ctr || ':hot');
  insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label)
  select v_os, v_v, v_u, v_c, 'shake', 'locked', s.id, s.code, s.label
    from public.menu_items s
   where s.id = pg_temp.fx('mi4:' || v_ctr || ':shake');
  -- 11 A5 (E-6): owner at the start; `ready` once the A5 cut-over exists (marker as above)
  update public.orders set state = 'preparing', owner_id = gen_random_uuid() where id = v_ot;
  if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
    update public.orders set state = 'ready' where id = v_ot;
  end if;
  update public.orders set state = 'served'    where id = v_ot;
  update public.orders set state = 'completed' where id = v_ot;
  update public.orders set state = 'queued'    where id = v_os;
end $$;

-- (a) A's shapes (v101 served now = within linger, v102 cancelled) + 201 completed visits (tokens 1001–1201) whose
-- shakes were served 120 s ago (past the default 60 s linger)
create function pg_temp.tv21_setup_a() returns void language plpgsql as $$
begin
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), 101, 'completed_served');
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), 102, 'cancelled_tea_served');
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), t, 'completed_served') from generate_series(1001, 1201) as g(t);
  perform pg_temp.tv21_backdate(1001, 1201, 120);
end $$;
-- (b) A's shapes + linger 0 (owner UPDATE; the platform_settings guard only stamps updated_at)
create function pg_temp.tv21_setup_b() returns void language plpgsql as $$
begin
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), 101, 'completed_served');
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), 102, 'cancelled_tea_served');
  update public.platform_settings set tv_served_linger_s = 0;
end $$;
-- (c) two completed visits: shake 201 served exactly 60 s ago (= linger: out), shake 202 served 59 s ago (in)
create function pg_temp.tv21_setup_c() returns void language plpgsql as $$
begin
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), 201, 'completed_served');
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), 202, 'completed_served');
  perform pg_temp.tv21_backdate(201, 201, 60);
  perform pg_temp.tv21_backdate(202, 202, 59);
end $$;
-- (d) XA's stale active visit of yesterday is closed as a day close would (so XA may hold a new active visit);
-- 201 completed visits (tokens 1001–1201) served now (within linger) + XA's new active visit, token 1300 (the
-- highest), tea completed and shake queued now
create function pg_temp.tv21_setup_d() returns void language plpgsql as $$
begin
  update public.orders set state = 'cancelled' where id = pg_temp.fx('o5:XA@A:y:tea');
  update public.orders set state = 'cancelled' where id = pg_temp.fx('o5:XA@A:y:shake');
  update public.visits set status = 'cancelled', end_reason = 'day_closed' where id = pg_temp.fx('v5:XA@A:y');
  perform pg_temp.tv05_visit('XA@A', pg_temp.d05('A'), t, 'completed_served') from generate_series(1001, 1201) as g(t);
  perform pg_temp.tv21_active_sq('XA@A', pg_temp.d05('A'), 1300);
end $$;

-- (57) (a)
select is(
  pg_temp.tv05_case($s$ select pg_temp.tv21_setup_a() $s$,
    format($q$ select format('backdated=%%s rows=%%s past_linger=%%s board=%%s',
                             (select count(*) from public.orders o join public.visits v on v.id = o.visit_id
                               where v.center_id = %L and v.service_day = %L::date and v.token_no between 1001 and 1201
                                 and o.kind = 'shake' and o.state = 'served'
                                 and o.served_at = now() - make_interval(secs => 120)),
                             count(*), count(*) filter (where t.token_no between 1001 and 1201),
                             coalesce(string_agg(t.kind::text || ':' || t.token_no::text || ':' || t.state::text, ';'
                                                 order by t.ordinality) filter (where t.token_no < 1001), '<empty>'))
                 from public.tv_board('e2e-iso3-a'::text) with ordinality as t $q$,
           pg_temp.fx('A'), pg_temp.d05('A'))),
  'backdated=201 rows=2 past_linger=0 board=tea:1:preparing;shake:2:queued',
  'A21a/AC-19 + 11 AC-21 tv_board(A): 201 shakes served 120 s ago + the queued shake 2 + shake 101 served now → only '
  'the open rows (no served row at all, 11 O-1 (a); completed, locked and cancelled never)');

-- (58) (b)
select is(
  pg_temp.tv05_case($s$ select pg_temp.tv21_setup_b() $s$,
    $q$ select format('linger=%s board=%s', (select s.tv_served_linger_s from public.platform_settings s),
                      coalesce(string_agg(t.kind::text || ':' || t.token_no::text || ':' || t.state::text, ';'
                                          order by t.ordinality), '<empty>'))
          from public.tv_board('e2e-iso3-a'::text) with ordinality as t $q$),
  'linger=0 board=tea:1:preparing;shake:2:queued',
  'A21a/AC-19 tv_board(A) with tv_served_linger_s = 0 → no served row (shake 101 served now is out); open rows unchanged');

-- (59) (c)
select is(
  pg_temp.tv05_case($s$ select pg_temp.tv21_setup_c() $s$,
    $q$ select format('linger=%s board=%s', (select s.tv_served_linger_s from public.platform_settings s),
                      coalesce(string_agg(t.kind::text || ':' || t.token_no::text || ':' || t.state::text, ';'
                                          order by t.ordinality), '<empty>'))
          from public.tv_board('e2e-iso3-a'::text) with ordinality as t $q$),
  'linger=60 board=tea:1:preparing;shake:2:queued',
  'A21a/AC-19 + 11 AC-21 tv_board(A): shake 201 served 60 s ago and shake 202 served 59 s ago (within the linger) → '
  'both out (no served row at any linger); the open rows unchanged');

-- (60) (d)
select is(
  pg_temp.tv05_case($s$ select pg_temp.tv21_setup_d() $s$,
    $q$ select format('rows=%s open=%s open_first=%s open_rows=%s', count(*),
                      count(*) filter (where t.state::text <> 'served'),
                      coalesce((max(t.ordinality) filter (where t.state::text <> 'served')
                                = count(*) filter (where t.state::text <> 'served'))::text, 'null'),
                      coalesce(string_agg(t.kind::text || ':' || t.token_no::text || ':' || t.state::text, ';'
                                          order by t.ordinality) filter (where t.state::text <> 'served'), '<empty>'))
          from public.tv_board('e2e-iso3-a'::text) with ordinality as t $q$),
  'rows=3 open=3 open_first=true open_rows=tea:1:preparing;shake:2:queued;shake:1300:queued',
  'A21a/AC-19 + 11 AC-21 tv_board(A): 201 shakes served within linger + the queued shake 1300 (highest token) → '
  'only the 3 open rows (no served row; the queued shake 1300 kept)');

-- (61)–(80) part 5 (05 T10 fix, #82; 05-M4) ------------------------------------------------------------------------
-- (61)–(62) (a) the view text calls queue_visit_extras once and no per-row helper
select is(
  (select format('extras=%s member_name_helper=%s refunded_helper=%s',
                 (strpos(d, 'queue_visit_extras(' || x.arg || ')') > 0)::text, (strpos(d, 'queue_member_name(') > 0)::text,
                 (strpos(d, 'visit_refunded(') > 0)::text)
     from (select coalesce(pg_get_viewdef(to_regclass('public.' || x.v), true), '<no view>') as d) q),
  'extras=true member_name_helper=false refunded_helper=false',
  format('%s text joins private.queue_visit_extras(%s) and calls neither queue_member_name( nor visit_refunded(', x.v, x.arg))
  from (values (1, 'staff_queue', 'false'), (2, 'staff_unserved_visits', 'true')) as x(i, v, arg)
 order by x.i;

-- plan of a read as a persona (explain as the current role; back to the owner after); errors come back as {"error"}
create function pg_temp.plan05(p_persona text, p_sql text, p_analyze boolean) returns jsonb language plpgsql as $$
declare j json;
begin
  begin
    perform pg_temp.as05(p_persona);
    execute case when p_analyze then 'explain (analyze, verbose, format json) ' else 'explain (verbose, format json) ' end
            || p_sql into j;
  exception when others then
    j := json_build_object('error', sqlstate || ' ' || sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return j::jsonb;
end $$;
create temp table plan05_sql (i int primary key, v text not null, sql text not null);
insert into pg_temp.plan05_sql (i, v, sql) values
  (1, 'staff_queue', format('select * from public.staff_queue where center_id = %L and visit_status = %L',
                            pg_temp.fx('A'), 'active')),
  (2, 'staff_unserved_visits', format('select * from public.staff_unserved_visits where center_id = %L', pg_temp.fx('A')));

-- (63)–(64) (b) exactly one Function Scan of queue_visit_extras; no per-row helper anywhere in the plan
select is(
  (select case when j ? 'error' then j ->> 'error'
               else format('extras_scans=%s helpers_in_plan=%s',
                           (select count(*) from jsonb_path_query(j, 'strict $.** ? (@."Function Name" == "queue_visit_extras")')),
                           (j::text ~ '(queue_member_name|visit_refunded)')::text) end
     from (select pg_temp.plan05('S', x.sql, false) as j) q),
  'extras_scans=1 helpers_in_plan=false',
  format('as S, explain verbose of %s at A: exactly one Function Scan of queue_visit_extras, no queue_member_name / visit_refunded', x.v))
  from pg_temp.plan05_sql x
 order by x.i;

-- (65)–(66) (d) the view's center filter is the array form (InitPlan, once), not a semi-join `IN ( SELECT …`
-- (pg_get_viewdef prints `= ANY ((ARRAY( SELECT …`, two parentheses, hence `\(+`; checked on PG 16)
select is(
  (select format('array_form=%s in_select=%s',
                 (d ~* '= ANY \(+\s*ARRAY\(\s*SELECT private\.my_center_ids\(')::text,
                 (d ~* '\mIN\s*\(\s*SELECT\M.*my_center_ids')::text)
     from (select coalesce(pg_get_viewdef(to_regclass('public.' || x.v), true), '<no view>') as d) q),
  'array_form=true in_select=false',
  format('%s text filters centers with = ANY (ARRAY( SELECT private.my_center_ids(…))), not IN ( SELECT … my_center_ids', x.v))
  from (values (1, 'staff_queue'), (2, 'staff_unserved_visits')) as x(i, v)
 order by x.i;

-- (67)–(68) (d) no per-row my_center_ids: every node whose Output names it runs at most once
select is(
  (select case when j ? 'error' then j ->> 'error'
               else format('rows=%s mci_nodes_present=%s loops_gt1=%s', j -> 0 -> 'Plan' ->> 'Actual Rows',
                           (count(n) filter (where (n -> 'Output')::text like '%my_center_ids%') > 0)::text,
                           count(n) filter (where (n -> 'Output')::text like '%my_center_ids%'
                                              and (n ->> 'Actual Loops')::numeric > 1)) end
     from (select pg_temp.plan05('S', x.sql, true) as j) q
     left join lateral jsonb_path_query(case when q.j ? 'error' then '[]'::jsonb else q.j end,
                                        'strict $.** ? (exists (@."Node Type"))') as n on true
    group by q.j),
  'rows=2 mci_nodes_present=true loops_gt1=0',
  format('as S, explain analyze of %s at A (2 rows): no plan node naming my_center_ids runs more than once', x.v))
  from pg_temp.plan05_sql x
 order by x.i;

-- (69)–(78) (c) oracle: each view's member_name / refunded equal the M1 helpers, row by row, for every staff reader
create function pg_temp.oracle_all05() returns setof text language plpgsql as $$
declare p text; v text;
begin
  foreach p in array array['S', 'SM', 'CA', 'CB', 'PA'] loop
    foreach v in array array['staff_queue', 'staff_unserved_visits'] loop
      perform pg_temp.as05(p);
      return next is(
        pg_temp.q05(format($q$ select format('mismatch=%%s', count(*) filter (
                                 where q.member_name is distinct from private.queue_member_name(v.membership_id)
                                    or q.refunded is distinct from private.visit_refunded(v.id)))
                                 from public.%I q join public.visits v on v.id = q.visit_id $q$, v)),
        'mismatch=0',
        format('%s as %s: every member_name = queue_member_name(membership) and refunded = visit_refunded(visit)', v, p));
      perform set_config('role', 'none', true);
      perform set_config('request.jwt.claims', '', true);
    end loop;
  end loop;
end $$;
select * from pg_temp.oracle_all05();
reset role;

-- (79)–(80) non-vacuity of the oracle (as CA)
select pg_temp.as05('CA');
select is(
  pg_temp.q05($q$ select format('refunded_rows=%s named_rows=%s', (count(*) filter (where refunded) >= 1)::text,
                                (count(member_name) >= 1)::text)
                    from public.staff_queue $q$),
  'refunded_rows=true named_rows=true',
  'oracle non-vacuity: CA''s staff_queue has a refunded row and a named row');
select is(
  pg_temp.q05($q$ select format('rows=%s', (count(*) >= 1)::text) from public.staff_unserved_visits $q$),
  'rows=true',
  'oracle non-vacuity: CA''s staff_unserved_visits has at least one row');
reset role;

-- (81) 11 AC-21 (E-6): a ready order comes first, before every non-ready row (order by (state <> 'ready'), kind, …).
-- Inside the rolled-back case, as owner: pending orders_state_consistent events are fired first (set constraints …
-- immediate; ALTER TABLE refuses pending trigger events, the tv21_backdate precedent), orders_before_update is
-- disabled and the constraint deferred again (the case rolls back before the ready shape is ever checked against the
-- visit consistency rule, which A5 widens), then SM's queued shake (token 2) is written as
-- ready with its owner and times (owner SM; the shape A5's orders_owner_shape accepts). Without the ready-first key
-- the shake would follow the tea (kind order).
create function pg_temp.tv11_ready_setup() returns void language plpgsql as $$
begin
  set constraints public.orders_state_consistent immediate;
  alter table public.orders disable trigger orders_before_update;
  set constraints public.orders_state_consistent deferred;
  execute format('update public.orders set state = %L, preparing_at = now(), ready_at = now(), owner_id = %L, '
                 'owner_since = now(), state_changed_at = now() where id = %L',
                 'ready', pg_temp.fx('SM'), pg_temp.fx('o5:SM@A:now:shake'));
end $$;
select is(
  pg_temp.tv05_case($s$ select pg_temp.tv11_ready_setup() $s$, pg_temp.tv05_board_sql('e2e-iso3-a')),
  'shake:2:ready;tea:1:preparing',
  '11 AC-21 tv_board(A): the ready shake 2 comes first, before the preparing tea 1 (ready rows first, then kind)');

select * from finish();
rollback;
