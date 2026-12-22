-- 04 member reads + menu (AC-15, AC-16, AC-20, AC-22). Built up across steps:
--   part 1 (A1, characterization, GREEN on 03 code; spec Test strategy §2): the 03 read contract the member app
--     depends on — ledger_history's first 11 columns in 03 attnum order, my_memberships' 7 columns and values for
--     two personas, balance = SUM(ledger). M1 (A5) only appends columns to ledger_history, so part 1 stays green.
--   part 2 (A5): security_invoker on both views (I-7), menu_items reads, the spec median scan_to_submit_ms query
--     (AC-16), my_visits columns + rows (own, active centers only, PIN-pending 0), ledger_history.visit_token_no
--     (own = token; CA/CB/PA null with their 03 rows still visible). Data: pg_temp.seed04(), called after part 1,
--     so part 1 reads the unchanged 03 prelude wallets.
--   part 3 (A6): public.ops_upsert_menu_item (AC-20; spec M2), called as service_role (its only EXECUTE holder):
--     twice on (center, kind, code) → same id, one row, label/sort_order/is_active updated; the conflict key is
--     (center_id, kind, code) (same code at B or as another kind → new rows); check violations raise 23514 for a
--     new and for an existing code (label with an E.164 +91 number or a bcrypt prefix; bad code), nothing
--     written; no audit, ledger, visit or order row (menu config is not audited, spec M2). Codes e2e-t29-*.
-- Fixtures: test-utils/isolation_prelude_04.psql, which loads isolation_prelude_03.psql unchanged (data only,
-- +91 90000 030xx, in-transaction, rolled back) and adds the opt-in seed04() (A5). Tests never touch fixture wallets.
-- Red before A5 (A3 + A4 built): part 1 and the ledger_history reloptions guard stay ok; my_visits reloptions not ok
-- (no view); the member menu_items reads are not ok (0 rows: RLS on, no policy); the median query is ok (owner,
-- visits exists: guard beside the reds); then the my_visits column check aborts the file with 42P01
-- `relation "public.my_visits" does not exist`.
-- 05 contract changes (owner-approved, 05 step A6): #5 the my_visits column list gains end_reason, ended_at,
--   is_current_day, refunded, appended in order (exact equality kept); #4 the CA/CB/PA ledger_history lines (34)–(38)
--   expect visit_token_no filled (D-49 superseded by D-56: staff/admin read their centers' visits, so the 04 R-4 gap
--   closes); the CA/PA my_visits lines (23)–(24) keep 0 rows (my_visits is own visits only; staff reads are
--   staff_queue), only their wording changes. Red before 05 A6: (18) has 13 names, want 17; (35), (37), (38) have
--   with_token=0.
-- Red before A6 (A5 built): parts 1–2 ok; part 3's first call aborts the file with 42883
-- `function public.ops_upsert_menu_item(uuid, menu_item_kind, text, text, integer, boolean) does not exist`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(50);

\ir test-utils/isolation_prelude_04.psql

-- part 1: 03 read contract (characterization) -------------------------------------------------------------------

-- (1) ledger_history: first 11 columns, names and types, in 03 attnum order (columns_are ignores order)
select is(
  array(select a.attname || ':' || regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', '')
          from pg_attribute a
         where a.attrelid = 'public.ledger_history'::regclass and a.attnum between 1 and 11 and not a.attisdropped
         order by a.attnum),
  array['id:uuid', 'membership_id:uuid', 'user_id:uuid', 'center_id:uuid', 'entry_type:ledger_entry_type',
        'quantity:integer', 'order_ref:text', 'voids_entry_id:uuid', 'voided_by_entry_id:uuid',
        'voided_at:timestamp with time zone', 'created_at:timestamp with time zone'],
  'ledger_history first 11 columns in 03 attnum order (names + types)');

-- (2) my_memberships: exactly 7 columns, names and types, in 03 attnum order
select is(
  array(select a.attname || ':' || regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', '')
          from pg_attribute a
         where a.attrelid = 'public.my_memberships'::regclass and a.attnum > 0 and not a.attisdropped
         order by a.attnum),
  array['membership_id:uuid', 'center_id:uuid', 'center_name:text', 'center_slug:text', 'center_location:text',
        'status:membership_status', 'balance:integer'],
  'my_memberships 7 columns in 03 attnum order (names + types)');

-- (3)–(4) my_memberships values for two personas (M: one center; MAB: A with a voided OB = 0, B with a voided grant)
create temp table seen (persona text not null, membership_id uuid not null, balance int not null);
grant select, insert on pg_temp.seen to public;

select pg_temp."as"('M');
select results_eq(
  $$ select membership_id, center_id, center_name, center_slug, center_location, status::text, balance
       from public.my_memberships order by center_slug $$,
  $$ values (pg_temp.fx('m:M@A'), pg_temp.fx('A'), 'E2E Iso3 A'::text, 'e2e-iso3-a'::text, 'E2E Iso3 Street A'::text,
             'active'::text, 15) $$,
  'my_memberships as M: one row, all 7 values (OB 10 + grant 5 = 15)');
insert into pg_temp.seen select 'M', membership_id, balance from public.my_memberships;
reset role;

select pg_temp."as"('MAB');
select results_eq(
  $$ select membership_id, center_id, center_name, center_slug, center_location, status::text, balance
       from public.my_memberships order by center_slug $$,
  $$ values (pg_temp.fx('m:MAB@A'), pg_temp.fx('A'), 'E2E Iso3 A'::text, 'e2e-iso3-a'::text, 'E2E Iso3 Street A'::text,
             'active'::text, 0),
            (pg_temp.fx('m:MAB@B'), pg_temp.fx('B'), 'E2E Iso3 B'::text, 'e2e-iso3-b'::text, 'E2E Iso3 Street B'::text,
             'active'::text, 5) $$,
  'my_memberships as MAB: two rows, all 7 values (A: OB 4 voided = 0; B: grant 5 + voided grant 3 = 5)');
insert into pg_temp.seen select 'MAB', membership_id, balance from public.my_memberships;
reset role;

-- M2 (paused) and SM (staff + member): more rows for the SUM check
select pg_temp."as"('M2');
insert into pg_temp.seen select 'M2', membership_id, balance from public.my_memberships;
reset role;
select pg_temp."as"('SM');
insert into pg_temp.seen select 'SM', membership_id, balance from public.my_memberships;
reset role;

-- (5)–(7) balance = SUM(credit_ledger.quantity) per membership, computed as the owner (no RLS)
select is((select count(*)::int from pg_temp.seen), 5,
  'balance = SUM guard: 5 member rows read (M 1, MAB 2, M2 1, SM 1), so the check below is not vacuous');
select is_empty(
  $$ select s.persona, s.membership_id, s.balance
       from pg_temp.seen s
      where s.balance <> (select coalesce(sum(e.quantity), 0)::int from public.credit_ledger e
                           where e.membership_id = s.membership_id) $$,
  'balance = SUM: my_memberships.balance equals SUM(credit_ledger.quantity) for every row read');
select is(
  array(select pg_temp.lbl(s.membership_id) || '=' || s.balance from pg_temp.seen s order by pg_temp.lbl(s.membership_id) collate "C"),
  array['m:M2@A=3', 'm:M@A=15', 'm:MAB@A=0', 'm:MAB@B=5', 'm:SM@A=2'],
  'balance = SUM: values per membership (paused M2 keeps 3)');

-- (8)–(9) member_roster (console) agrees with SUM for every membership, as owner
select is_empty(
  $$ select r.id from public.member_roster r
      where r.balance <> (select coalesce(sum(e.quantity), 0)::int from public.credit_ledger e where e.membership_id = r.id) $$,
  'balance = SUM: member_roster.balance equals SUM(credit_ledger.quantity) for every membership');
select cmp_ok((select count(*)::int from public.member_roster where id in (select f.id from pg_temp.iso_fx f where f.label like 'm:%')),
  '=', 7, 'balance = SUM guard: member_roster holds all 7 prelude memberships');

-- part 2 (A5): member reads ---------------------------------------------------------------------------------------
select pg_temp.seed04();

-- value checks compare sets of 'label|…' strings, independent of collation and row order (as 0020)
create function pg_temp.sorted(p text[]) returns text[] language sql immutable as $$
  select coalesce(array_agg(x order by x collate "C"), '{}') from unnest(p) as u(x)
$$;

-- (10)–(11) I-7: both views keep security_invoker = true (create or replace without the option would drop it)
select ok(coalesce((select c.reloptions @> array['security_invoker=true'] from pg_class c
                     where c.oid = to_regclass('public.ledger_history')), false),
  'I-7: pg_class.reloptions of ledger_history holds security_invoker=true after the 04 create or replace (guard: true in 03)');
select ok(coalesce((select c.reloptions @> array['security_invoker=true'] from pg_class c
                     where c.oid = to_regclass('public.my_visits')), false),
  'I-7: pg_class.reloptions of my_visits holds security_invoker=true');

-- (12)–(16) menu_items: members read the active items of their active member centers only (AC-15)
select ok((select count(*) = 2 from public.menu_items where not is_active and id in (pg_temp.fx('mi4:A:off'), pg_temp.fx('mi4:B:off'))),
  'menu_items guard: the inactive seed items mi4:A:off and mi4:B:off exist (as owner)');
select pg_temp."as"('M');
select results_eq(
  format($q$ select kind::text, code, label from public.menu_items where center_id = %L and is_active order by public.menu_items.kind, sort_order $q$,
         pg_temp.fx('A')),
  $$ values ('tea_flavor'::text, 'e2e-iso4-ginger'::text, 'E2E Iso4 Ginger'::text),
            ('tea_flavor', 'e2e-iso4-lemon', 'E2E Iso4 Lemon'),
            ('tea_temperature', 'e2e-iso4-warm', 'E2E Iso4 Warm'),
            ('shake', 'e2e-iso4-vanilla', 'E2E Iso4 Vanilla') $$,
  'menu_items as M: the app read (center A, is_active, order kind, sort_order) returns the 4 active items in order');
select pg_temp.check_rows($q$ select id from public.menu_items $q$, '{mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2}',
  'menu_items as M without filters: active items of A only (no inactive item, nothing of B or C)');
reset role;
select pg_temp."as"('MAB');
select pg_temp.check_rows($q$ select id from public.menu_items $q$,
  '{mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2,mi4:B:hot,mi4:B:shake,mi4:B:tea}',
  'menu_items as MAB: active items of A and B, no inactive item');
reset role;
select pg_temp."as"('MC');
select pg_temp.check_rows($q$ select id from public.menu_items $q$, '{}', 'menu_items as MC: C is inactive → 0 rows (C has 3 active items)');
reset role;

-- (17) AC-16: the spec median query (NFR Performance) runs and gives the per-center/day median (nulls ignored)
select results_eq(
  format($q$ select pg_temp.lbl(center_id), service_day, percentile_cont(0.5) within group (order by scan_to_submit_ms)
               from public.visits
              where id in (select id from pg_temp.iso_fx where label like 'v4:%%')
              group by 1, 2 order by 1 $q$),
  $$ values ('A'::text, date '2026-12-01', 15000::double precision),
            ('B', date '2026-12-01', 9000::double precision),
            ('C', date '2026-12-01', 20000::double precision) $$,
  'AC-16: median scan_to_submit_ms per center/day (A: 6000, 12000, 18000, 30000 + one null → 15000; B 9000; C 20000)');

-- (18) my_visits columns: names + types in spec order (spec M1 views; 05 #5: + 4 columns appended)
select is(
  array(select a.attname || ':' || regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', '')
          from pg_attribute a
         where a.attrelid = 'public.my_visits'::regclass and a.attnum > 0 and not a.attisdropped
         order by a.attnum),
  array['visit_id:uuid', 'center_id:uuid', 'center_name:text', 'token_no:integer', 'service_day:date',
        'status:visit_status', 'accepted_at:timestamp with time zone', 'tea_state:order_state', 'tea_label:text',
        'temperature_label:text', 'surprise:boolean', 'shake_state:order_state', 'shake_label:text',
        'end_reason:visit_end_reason', 'ended_at:timestamp with time zone', 'is_current_day:boolean', 'refunded:boolean', 'ice_label:text'],
  'my_visits: the 13 04 columns in spec order + end_reason, ended_at, is_current_day, refunded (05/07) and ice_label (10) appended (names + types)');

-- (19)–(24) my_visits rows: own visits with token, status, both order states and labels
select pg_temp."as"('M');
select results_eq(
  $$ select pg_temp.lbl(visit_id), pg_temp.lbl(center_id), center_name, token_no, service_day, status::text,
            accepted_at = now(), tea_state::text, tea_label, temperature_label, surprise, shake_state::text, shake_label
       from public.my_visits $$,
  $$ values ('v4:M@A'::text, 'A'::text, 'E2E Iso3 A'::text, 41, date '2026-12-01', 'active'::text, true, 'queued'::text,
             'E2E Iso4 Ginger'::text, 'E2E Iso4 Warm'::text, false, 'locked'::text, 'E2E Iso4 Vanilla'::text) $$,
  'my_visits as M: one row, every column (token 41, tea queued, shake locked, labels from the orders)');
reset role;
select pg_temp."as"('MAB');
select results_eq(
  $$ select pg_temp.lbl(visit_id), center_name, token_no, status::text, tea_label, surprise, tea_state::text, shake_state::text
       from public.my_visits order by token_no $$,
  $$ values ('v4:MAB@A'::text, 'E2E Iso3 A'::text, 42, 'active'::text, 'E2E Iso4 Lemon'::text, true, 'queued'::text, 'locked'::text),
            ('v4:MAB@B', 'E2E Iso3 B', 46, 'completed', 'E2E Iso4 Ginger', false, 'completed', 'served') $$,
  'my_visits as MAB: both centers, the completed visit too (05 #11: tea completed, shake served); Surprise shows the chosen flavor (Lemon)');
reset role;
select pg_temp."as"('M2');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{v4:M2@A}', 'my_visits as M2 (paused at A): own visit still read');
reset role;
select pg_temp."as"('SM');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{v4:SM@A}', 'my_visits as SM (staff@A + member@A): own visit only, not the other A visits');
reset role;
select pg_temp."as"('CA');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{}', 'my_visits as CA: 0 rows (own visits only; 05 staff reads go through staff_queue)');
reset role;
select pg_temp."as"('PA');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{}', 'my_visits as PA: 0 rows (own visits only; PA has no visit)');
reset role;

-- (25)–(26) PIN-pending 0: T has a visit at active A but reads nothing while the change is pending
select ok((select count(*) = 1 from public.visits where id = pg_temp.fx('v4:T@A')), 'PIN-pending guard: T''s visit exists (as owner)');
select pg_temp."as"('T');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{}', 'my_visits as T (PIN change pending): 0 rows');
reset role;

-- (27)–(30) active centers only (D-40): MC's visit at inactive C is hidden, visible after in-test reactivation,
-- hidden again
select ok((select count(*) = 1 from public.visits where id = pg_temp.fx('v4:MC@C')), 'D-40 guard: MC''s visit at C exists (as owner)');
select pg_temp."as"('MC');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{}', 'my_visits as MC: 0 rows while C is inactive');
reset role;
update public.centers set is_active = true where id = pg_temp.fx('C');
select pg_temp."as"('MC');
select results_eq(
  $$ select pg_temp.lbl(visit_id), center_name, token_no from public.my_visits $$,
  $$ values ('v4:MC@C'::text, 'E2E Iso3 C'::text, 47) $$,
  'my_visits as MC after reactivation of C: own visit, token 47');
reset role;
update public.centers set is_active = false where id = pg_temp.fx('C');
select pg_temp."as"('MC');
select pg_temp.check_rows($q$ select visit_id from public.my_visits $q$, '{}', 'my_visits as MC: deactivated again → 0 rows');
reset role;

-- (31)–(33) ledger_history.visit_token_no, own rows (AC-15, AC-30): the debit carries its visit and token; 03 rows null
select pg_temp."as"('M');
select results_eq(
  $$ select pg_temp.lbl(id), entry_type::text, quantity, pg_temp.lbl(visit_id), visit_token_no
       from public.ledger_history where entry_type = 'debit' $$,
  $$ values ('e4:M@A:d'::text, 'debit'::text, -1, 'v4:M@A'::text, 41) $$,
  'ledger_history as M: the debit row has visit_id = its visit and visit_token_no = 41');
select is(
  (select format('rows=%s non_debit=%s non_debit_with_visit=%s', count(*), count(*) filter (where entry_type <> 'debit'),
                 count(*) filter (where entry_type <> 'debit' and (visit_id is not null or visit_token_no is not null)))
     from public.ledger_history),
  'rows=3 non_debit=2 non_debit_with_visit=0',
  'ledger_history as M: the two 03 rows stay, with visit_id and visit_token_no null');
reset role;
select pg_temp."as"('MAB');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(id) || '|' || pg_temp.lbl(visit_id) || '|' || visit_token_no
                         from public.ledger_history where visit_id is not null)),
  pg_temp.sorted(array['e4:MAB@A:d|v4:MAB@A|42', 'e4:MAB@B:d|v4:MAB@B|46']),
  'ledger_history as MAB: each center''s debit carries its own token (42 at A, 46 at B)');
reset role;

-- (34)–(40) staff/admin readers: their 03 rows (and the debits) stay visible; 05 #4: visit_token_no is filled for
-- CA/CB/PA (they read their centers' visits, D-56), staff S still reads no ledger row
select pg_temp."as"('CA');
select pg_temp.check_rows($q$ select id from public.ledger_history $q$,
  '{e:M2@A:ob,e:M@A:g,e:M@A:ob,e:MAB@A:ob,e:MAB@A:obv,e:SM@A:g,e:T@A:ob,e4:MAB@A:ob2,e4:M2@A:d,e4:M@A:d,e4:MAB@A:d,e4:SM@A:d,e4:T@A:d}',
  'ledger_history as CA: every A entry (03 rows + seed OB + 5 debits)');
select is(
  (select format('debits=%s with_visit_id=%s with_token=%s', count(*) filter (where entry_type = 'debit'),
                 count(*) filter (where visit_id is not null), count(*) filter (where visit_token_no is not null))
     from public.ledger_history),
  'debits=5 with_visit_id=5 with_token=5',
  'ledger_history as CA: visit_id and visit_token_no on the 5 debits (05 #4)');
reset role;
select pg_temp."as"('CB');
select pg_temp.check_rows($q$ select id from public.ledger_history $q$,
  '{e:MAB@B:g,e:MAB@B:g2,e:MAB@B:g2v,e4:MAB@B:d}', 'ledger_history as CB: every B entry (03 rows + the debit)');
select is(
  (select format('with_visit_id=%s with_token=%s', count(*) filter (where visit_id is not null),
                 count(*) filter (where visit_token_no is not null)) from public.ledger_history),
  'with_visit_id=1 with_token=1', 'ledger_history as CB: visit_token_no filled on the B debit (05 #4)');
reset role;
select pg_temp."as"('PA');
select is(
  (select format('rows=%s debits=%s with_token=%s',
                 count(*) filter (where id in (select id from pg_temp.iso_fx where label like 'e:%' or label like 'e4:%')),
                 count(*) filter (where entry_type = 'debit' and id in (select entry_id from pg_temp.iso04_tokens)),
                 count(*) filter (where visit_token_no is not null)) from public.ledger_history),
  'rows=20 debits=7 with_token=7',
  'ledger_history as PA: all 12 03 rows + seed OB + 7 debits visible, visit_token_no filled on the 7 debits (05 #4)');
reset role;
select pg_temp."as"('S');
select pg_temp.check_rows($q$ select id from public.ledger_history $q$, '{}', 'ledger_history as S (staff only): 0 rows');
reset role;
select pg_temp."as"('T');
select pg_temp.check_rows($q$ select id from public.ledger_history $q$, '{}', 'ledger_history as T (PIN change pending): 0 rows');
reset role;

-- part 3 (A6): ops_upsert_menu_item --------------------------------------------------------------------------------
-- (41)–(50). Calls run as service_role (as04); every assertion reads as the owner (no RLS). Codes e2e-t29-* are
-- disjoint from seed04 (e2e-iso4-*) and 0024 (e2e-t24-*).
create temp table t29_ids (k text primary key, id uuid);
grant select, insert on pg_temp.t29_ids to public;
create temp table t29_before as
  select (select count(*) from public.audit_events) as audit, (select count(*) from public.credit_ledger) as ledger,
         (select count(*) from public.visits) as visits, (select count(*) from public.orders) as orders,
         (select count(*) from public.menu_items) as menu;
create function pg_temp.t29_row(p_id uuid) returns text language sql stable as $$
  select format('center=%s kind=%s code=%s label=%s sort=%s active=%s', pg_temp.lbl(m.center_id), m.kind, m.code,
                m.label, m.sort_order, m.is_active::text)
    from public.menu_items m where m.id = p_id
$$;

-- (41) first call inserts and returns the new row's id
select pg_temp.as04('service_role');
insert into pg_temp.t29_ids (k, id)
values ('a1', public.ops_upsert_menu_item(pg_temp.fx('A'), 'shake'::public.menu_item_kind, 'e2e-t29-berry'::text,
                                          'E2E T29 Berry'::text, 5, true));
select pg_temp.as04('owner');
select is(pg_temp.t29_row((select id from pg_temp.t29_ids where k = 'a1')),
  'center=A kind=shake code=e2e-t29-berry label=E2E T29 Berry sort=5 active=true',
  'ops_upsert_menu_item as service_role: first call inserts the item and returns its id');

-- (42)–(43) second call on the same (center, kind, code): same id, still one row, label/sort_order/is_active updated
select pg_temp.as04('service_role');
insert into pg_temp.t29_ids (k, id)
values ('a2', public.ops_upsert_menu_item(pg_temp.fx('A'), 'shake'::public.menu_item_kind, 'e2e-t29-berry'::text,
                                          'E2E T29 Berry Two'::text, 6, false));
select pg_temp.as04('owner');
select is((select id from pg_temp.t29_ids where k = 'a2'), (select id from pg_temp.t29_ids where k = 'a1'),
  'ops_upsert_menu_item twice on (A, shake, e2e-t29-berry) → same id');
select is(
  (select format('rows=%s %s', count(*), max(pg_temp.t29_row(m.id)))
     from public.menu_items m
    where m.center_id = pg_temp.fx('A') and m.kind = 'shake' and m.code = 'e2e-t29-berry'),
  'rows=1 center=A kind=shake code=e2e-t29-berry label=E2E T29 Berry Two sort=6 active=false',
  'ops_upsert_menu_item twice → one row; label, sort_order and is_active take the second call''s values');

-- (44)–(45) the conflict key is (center_id, kind, code): same code at B, or as another kind at A, is a new row
select pg_temp.as04('service_role');
insert into pg_temp.t29_ids (k, id)
values ('b1', public.ops_upsert_menu_item(pg_temp.fx('B'), 'shake'::public.menu_item_kind, 'e2e-t29-berry'::text,
                                          'E2E T29 Berry B'::text, 1, true));
insert into pg_temp.t29_ids (k, id)
values ('a_tea', public.ops_upsert_menu_item(pg_temp.fx('A'), 'tea_flavor'::public.menu_item_kind, 'e2e-t29-berry'::text,
                                             'E2E T29 Berry Tea'::text, 3, true));
select pg_temp.as04('owner');
select is(
  format('b_new_id=%s %s',
         ((select id from pg_temp.t29_ids where k = 'b1') <> (select id from pg_temp.t29_ids where k = 'a1'))::text,
         pg_temp.t29_row((select id from pg_temp.t29_ids where k = 'b1'))),
  'b_new_id=true center=B kind=shake code=e2e-t29-berry label=E2E T29 Berry B sort=1 active=true',
  'ops_upsert_menu_item: same kind + code at center B → its own row and id');
select is(
  format('tea_new_id=%s rows_with_code=%s a_shake=%s',
         ((select id from pg_temp.t29_ids where k = 'a_tea') not in
            (select id from pg_temp.t29_ids where k in ('a1', 'b1')))::text,
         (select count(*) from public.menu_items where code = 'e2e-t29-berry'),
         pg_temp.t29_row((select id from pg_temp.t29_ids where k = 'a1'))),
  'tea_new_id=true rows_with_code=3 a_shake=center=A kind=shake code=e2e-t29-berry label=E2E T29 Berry Two sort=6 active=false',
  'ops_upsert_menu_item: same code as another kind at A → its own row; 3 rows carry the code, A''s shake unchanged');

-- (46)–(48) check violations raise 23514 (spec M2 "check violations raise"; menu_items label/code checks), as
-- service_role, for a new code and for an existing one (the proposed row is checked either way)
select pg_temp.as04('service_role');
select throws_ok(
  $q$ select public.ops_upsert_menu_item(pg_temp.fx('A'), 'shake'::public.menu_item_kind, 'e2e-t29-phone'::text,
                                         'E2E T29 +919000003099'::text, 1, true) $q$,
  '23514', null,
  'ops_upsert_menu_item: new item whose label holds an E.164 +91 number → 23514');
select throws_ok(
  $q$ select public.ops_upsert_menu_item(pg_temp.fx('A'), 'shake'::public.menu_item_kind, 'e2e-t29-berry'::text,
                                         'E2E T29 $2b$08$abcdefgh'::text, 6, false) $q$,
  '23514', null,
  'ops_upsert_menu_item: existing (A, shake, e2e-t29-berry) with a bcrypt-prefixed label → 23514');
select throws_ok(
  $q$ select public.ops_upsert_menu_item(pg_temp.fx('A'), 'shake'::public.menu_item_kind, 'E2E T29 Bad'::text,
                                         'E2E T29 Bad'::text, 1, true) $q$,
  '23514', null,
  'ops_upsert_menu_item: code not matching ^[a-z0-9]+(-[a-z0-9]+)*$ → 23514');
select pg_temp.as04('owner');

-- (49) the refused calls wrote nothing
select is(
  format('%s phone_rows=%s bad_rows=%s', pg_temp.t29_row((select id from pg_temp.t29_ids where k = 'a1')),
         (select count(*) from public.menu_items where code = 'e2e-t29-phone'),
         (select count(*) from public.menu_items where code = 'E2E T29 Bad')),
  'center=A kind=shake code=e2e-t29-berry label=E2E T29 Berry Two sort=6 active=false phone_rows=0 bad_rows=0',
  'ops_upsert_menu_item refusals: no row inserted, the existing row keeps its label');

-- (50) menu config only: no audit, ledger, visit or order row; exactly the 3 new menu rows
select is(
  (select format('audit=+%s ledger=+%s visits=+%s orders=+%s menu=+%s',
                 (select count(*) from public.audit_events) - b.audit, (select count(*) from public.credit_ledger) - b.ledger,
                 (select count(*) from public.visits) - b.visits, (select count(*) from public.orders) - b.orders,
                 (select count(*) from public.menu_items) - b.menu)
     from pg_temp.t29_before b),
  'audit=+0 ledger=+0 visits=+0 orders=+0 menu=+3',
  'ops_upsert_menu_item writes no audit, ledger, visit or order row (spec M2: menu config is not audited)');

select * from finish();
rollback;
