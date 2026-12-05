-- 04 member reads + menu (AC-15, AC-16, AC-20, AC-22). Built up across steps:
--   part 1 (A1, characterization, GREEN on 03 code; spec Test strategy §2): the 03 read contract the member app
--     depends on — ledger_history's first 11 columns in 03 attnum order, my_memberships' 7 columns and values for
--     two personas, balance = SUM(ledger). M1 (A5) only appends columns to ledger_history, so part 1 stays green.
--   part 2 (A5): my_visits, menu_items reads, ledger_history.visit_token_no, security_invoker (I-7), median query.
--   part 3 (A6): ops_upsert_menu_item.
-- Fixtures: test-utils/isolation_prelude_03.psql (data only, +91 90000 030xx, in-transaction, rolled back).
-- Tests never touch fixture wallets.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

\ir test-utils/isolation_prelude_03.psql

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

select * from finish();
rollback;
