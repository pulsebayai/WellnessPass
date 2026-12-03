-- 03 step A3 (M1 part 1): memberships and wallet history are never deleted (D-38, owner 3 Dec).
-- AC-8: deleting the auth user or the profile of a person with any membership fails (23503) and removes nothing;
-- a direct DELETE or TRUNCATE on any of the five tables raises 42501 even for the owner; every FK into (or out of)
-- the five tables is ON DELETE RESTRICT. AC-9: UPDATE on credit_ledger, credit_ledger_notes and
-- membership_status_changes raises 42501 for the owner (append-only). A user without a membership still deletes
-- (the 02 +91 90000 5xxxx teardown path). No cascade case exists (D-38). Spec → M1 tables (Never deleted), M1 triggers.
-- Runs as the migration owner (postgres): grants are 0016's subject, this file proves the triggers and FKs.
-- Red before A3: the first fixture insert aborts with `relation "public.center_memberships" does not exist`.
-- Test data only: +91 90000 018xx numbers, rolled back (docs/test-data.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);
set local client_min_messages = warning;  -- TRUNCATE … CASCADE notices stay out of the TAP stream

-- fixtures (plain owner statements) ---------------------------------------------------------------------------
-- …1801: membership only · …1802: membership + subscription + grant + opening balance + notes + status change
-- …1803: no membership (profile + pin row only)
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000001801', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1801@users.wellnesspass.invalid', '919000001801'),
  ('00000000-0000-4000-8000-000000001802', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1802@users.wellnesspass.invalid', '919000001802'),
  ('00000000-0000-4000-8000-000000001803', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1803@users.wellnesspass.invalid', '919000001803');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000001801', 'E2E H18 One',   '+919000001801'),
  ('00000000-0000-4000-8000-000000001802', 'E2E H18 Two',   '+919000001802'),
  ('00000000-0000-4000-8000-000000001803', 'E2E H18 Three', '+919000001803');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000001801', 'x', false),
  ('00000000-0000-4000-8000-000000001802', 'x', false),
  ('00000000-0000-4000-8000-000000001803', 'x', false);
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c1801', 'e2e-h18-a', 'E2E H18 A', true);

insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, consent_confirmed_at, consent_confirmed_by,
   consent_actor_role, consent_notice_version, created_by)
values
  ('00000000-0000-4000-8000-00000000d801', '00000000-0000-4000-8000-000000001801', '00000000-0000-4000-8000-0000000c1801',
   '+919000001801', 'E2E H18 One', now(), '00000000-0000-4000-8000-000000001809', 'center_admin', 'r1-draft',
   '00000000-0000-4000-8000-000000001809'),
  ('00000000-0000-4000-8000-00000000d802', '00000000-0000-4000-8000-000000001802', '00000000-0000-4000-8000-0000000c1801',
   '+919000001802', 'E2E H18 Two', now(), '00000000-0000-4000-8000-000000001809', 'center_admin', 'r1-draft',
   '00000000-0000-4000-8000-000000001809');
insert into public.subscriptions (id, membership_id, user_id, center_id, order_ref, credits, created_by) values
  ('00000000-0000-4000-8000-00000000e801', '00000000-0000-4000-8000-00000000d802', '00000000-0000-4000-8000-000000001802',
   '00000000-0000-4000-8000-0000000c1801', 'E2E-H18-0001', 5, '00000000-0000-4000-8000-000000001809');
insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, subscription_id, order_ref) values
  ('00000000-0000-4000-8000-00000000f801', '00000000-0000-4000-8000-00000000d802', '00000000-0000-4000-8000-000000001802',
   '00000000-0000-4000-8000-0000000c1801', 'grant', 5, '00000000-0000-4000-8000-00000000e801', 'E2E-H18-0001');
insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-00000000f802', '00000000-0000-4000-8000-00000000d802', '00000000-0000-4000-8000-000000001802',
   '00000000-0000-4000-8000-0000000c1801', 'opening_balance', 3);
insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role) values
  ('00000000-0000-4000-8000-00000000f801', '00000000-0000-4000-8000-000000001802', '00000000-0000-4000-8000-0000000c1801',
   null, '00000000-0000-4000-8000-000000001809', 'center_admin'),
  ('00000000-0000-4000-8000-00000000f802', '00000000-0000-4000-8000-000000001802', '00000000-0000-4000-8000-0000000c1801',
   'E2E carried over from the card', '00000000-0000-4000-8000-000000001809', 'center_admin');
update public.center_memberships set status = 'paused', status_changed_at = now()
 where id = '00000000-0000-4000-8000-00000000d802';
insert into public.membership_status_changes (membership_id, user_id, center_id, status, reason, actor_id, actor_role) values
  ('00000000-0000-4000-8000-00000000d802', '00000000-0000-4000-8000-000000001802', '00000000-0000-4000-8000-0000000c1801',
   'paused', 'E2E pause reason', '00000000-0000-4000-8000-000000001809', 'center_admin');

-- snapshot of the five tables, profiles, auth_pins and auth.users for the fixture users ------------------------
create function pg_temp.snap() returns text language plpgsql stable as $$
declare v text;
begin
  select md5(string_agg(x, '|' order by x)) into v from (
    select 'cm:' || t::text as x from public.center_memberships t where t.center_id = '00000000-0000-4000-8000-0000000c1801'
    union all select 'su:' || t::text from public.subscriptions t where t.center_id = '00000000-0000-4000-8000-0000000c1801'
    union all select 'cl:' || t::text from public.credit_ledger t where t.center_id = '00000000-0000-4000-8000-0000000c1801'
    union all select 'cn:' || t::text from public.credit_ledger_notes t where t.center_id = '00000000-0000-4000-8000-0000000c1801'
    union all select 'ms:' || t::text from public.membership_status_changes t where t.center_id = '00000000-0000-4000-8000-0000000c1801'
    union all select 'pr:' || t::text from public.profiles t where t.id in ('00000000-0000-4000-8000-000000001801', '00000000-0000-4000-8000-000000001802')
    union all select 'pi:' || t.user_id::text from public.auth_pins t where t.user_id in ('00000000-0000-4000-8000-000000001801', '00000000-0000-4000-8000-000000001802')
    union all select 'au:' || t.id::text from auth.users t where t.id in ('00000000-0000-4000-8000-000000001801', '00000000-0000-4000-8000-000000001802')
  ) s;
  return v;
end $$;
create temp table h18_snap as select pg_temp.snap() as before;

-- D-38: deleting the account or the profile of a member fails at the membership FK and removes nothing --------
select throws_ok(
  $$ delete from auth.users where id = '00000000-0000-4000-8000-000000001801' $$, '23503',
  'update or delete on table "profiles" violates foreign key constraint "center_memberships_profile_fk" on table "center_memberships"',
  'D-38: delete auth.users of a member (membership only) → 23503 at center_memberships_profile_fk');
select is(pg_temp.snap(), (select before from pg_temp.h18_snap), 'D-38: after the refused delete, the snapshot is unchanged');
select throws_ok(
  $$ delete from auth.users where id = '00000000-0000-4000-8000-000000001802' $$, '23503',
  'update or delete on table "profiles" violates foreign key constraint "center_memberships_profile_fk" on table "center_memberships"',
  'D-38: delete auth.users of a member with subscription, ledger, notes and status-change rows → 23503');
select is(pg_temp.snap(), (select before from pg_temp.h18_snap), 'D-38: after the refused delete, the snapshot is unchanged');
select throws_ok(
  $$ delete from public.profiles where id = '00000000-0000-4000-8000-000000001801' $$, '23503',
  'update or delete on table "profiles" violates foreign key constraint "center_memberships_profile_fk" on table "center_memberships"',
  'D-38: delete profiles of a member (membership only) → 23503');
select throws_ok(
  $$ delete from public.profiles where id = '00000000-0000-4000-8000-000000001802' $$, '23503',
  'update or delete on table "profiles" violates foreign key constraint "center_memberships_profile_fk" on table "center_memberships"',
  'D-38: delete profiles of a member with wallet history → 23503');
select is(pg_temp.snap(), (select before from pg_temp.h18_snap), 'D-38: after the refused profile deletes, the snapshot is unchanged');

-- AC-8/AC-9: owner DELETE on each table → 42501 (row trigger; every table holds a fixture row) ------------------
select throws_ok(
  format('delete from public.%I where center_id = %L', t, '00000000-0000-4000-8000-0000000c1801'),
  '42501', format('%s is append-only', t), format('AC-8/AC-9: owner DELETE on %s → 42501 append-only', t))
from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes'])
  with ordinality as x(t, ti)
order by ti;

-- AC-8/AC-9: owner TRUNCATE on each table → 42501. CASCADE so the FK pre-check of TRUNCATE (0A000) cannot answer
-- first; the named table's BEFORE TRUNCATE trigger fires first.
select throws_ok(format('truncate public.%I cascade', t), '42501', format('%s is append-only', t),
  format('AC-8/AC-9: owner TRUNCATE … CASCADE on %s → 42501 append-only', t))
from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes'])
  with ordinality as x(t, ti)
order by ti;

-- AC-9: owner UPDATE on the three history tables → 42501 ----------------------------------------------------------
select throws_ok(
  format('update public.%I set %I = %I where center_id = %L', t, c, c, '00000000-0000-4000-8000-0000000c1801'),
  '42501', format('%s is append-only', t), format('AC-9: owner UPDATE on %s → 42501 append-only', t))
from (values
  (1, 'credit_ledger',             'quantity'),
  (2, 'credit_ledger_notes',       'reason'),
  (3, 'membership_status_changes', 'reason')
) as x(ti, t, c)
order by ti;

select is(pg_temp.snap(), (select before from pg_temp.h18_snap),
  'AC-8/AC-9: after the refused DELETE / TRUNCATE / UPDATE statements, the snapshot is unchanged');

-- D-38 catalog: every FK into or out of the five tables is ON DELETE RESTRICT ------------------------------------
select is_empty($$
  select format('%s → %s (%s): confdeltype %s', c.conrelid::regclass, c.confrelid::regclass, c.conname, c.confdeltype)
    from pg_constraint c
   where c.contype = 'f'
     and (c.conrelid in ('public.center_memberships'::regclass, 'public.subscriptions'::regclass, 'public.credit_ledger'::regclass,
                         'public.credit_ledger_notes'::regclass, 'public.membership_status_changes'::regclass)
          or c.confrelid in ('public.center_memberships'::regclass, 'public.subscriptions'::regclass, 'public.credit_ledger'::regclass,
                             'public.credit_ledger_notes'::regclass, 'public.membership_status_changes'::regclass))
     and c.confdeltype <> 'r'
$$, 'D-38: every FK into or out of the five 03 tables is ON DELETE RESTRICT (confdeltype = r)');
select ok(
  array(select format('%s→%s', c.conrelid::regclass, c.confrelid::regclass) from pg_constraint c where c.contype = 'f')
  @> array['center_memberships→centers', 'center_memberships→profiles',
           'subscriptions→center_memberships',
           'credit_ledger→center_memberships', 'credit_ledger→subscriptions', 'credit_ledger→credit_ledger',
           'credit_ledger_notes→credit_ledger',
           'membership_status_changes→center_memberships'],
  'D-38 catalog check is not vacuous: it sees the 8 FKs of spec M1 (6 into the five tables, 2 out to centers/profiles)');

-- the 02 teardown path still works: a user with no membership deletes, profile and pin row go with it ----------
select lives_ok($$ delete from auth.users where id = '00000000-0000-4000-8000-000000001803' $$,
  'D-38: delete auth.users of a user without a membership succeeds (5xxxx teardown path)');
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-4000-8000-000000001803')
  + (select count(*)::int from public.auth_pins where user_id = '00000000-0000-4000-8000-000000001803'),
  0, 'D-38: that user''s profile and pin row are gone (cascade from auth.users unchanged)');

select * from finish();
rollback;
