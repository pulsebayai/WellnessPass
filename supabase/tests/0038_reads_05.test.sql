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
-- Red before A9 (part 2; A8 built; CI db): (38) the call answers {"raised":"42883", … queue_cancel_visit … does
-- not exist}; (39) XB reads 0 refund rows; (40) holds before A9 as well (guard: no marker, no reason/actor keys).
begin;
create extension if not exists pgtap with schema extensions;
select plan(40);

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
  'refunded:boolean']) with ordinality as x(c, i);
create function pg_temp.viewcols05(p_view text) returns text[] language sql stable as $$
  select array(select a.attname || ':' || regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', '')
                 from pg_attribute a
                where a.attrelid = to_regclass('public.' || p_view) and a.attnum > 0 and not a.attisdropped
                order by a.attnum)
$$;
select is(pg_temp.viewcols05('staff_queue'), array(select c from pg_temp.cols05 order by i),
  'staff_queue: exactly the 23 spec columns in spec order (names + types)');
select is(pg_temp.viewcols05('staff_unserved_visits'), array(select c from pg_temp.cols05 order by i),
  'staff_unserved_visits: the same 23 columns in the same order (spec: the same select list)');
-- the app's explicit select list (@wp/domain STAFF_QUEUE_COLUMNS, P-3 / AC-28): every name is a staff_queue column
select is(
  array(select n from unnest(array['visit_id', 'center_id', 'service_day', 'token_no', 'visit_status', 'member_name',
                                   'is_own', 'tea_order_id', 'tea_state', 'tea_label', 'temperature_label', 'surprise',
                                   'tea_queued_at', 'tea_state_changed_at', 'shake_order_id', 'shake_state',
                                   'shake_label', 'shake_queued_at', 'shake_state_changed_at', 'refunded']) as u(n)
        except
        select split_part(c, ':', 1) from unnest(pg_temp.viewcols05('staff_queue')) as v(c)
        order by 1),
  '{}'::text[],
  'STAFF_QUEUE_COLUMNS (the 20 names the app selects, @wp/domain queue.ts) are all staff_queue columns; missing listed');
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

select * from finish();
rollback;
