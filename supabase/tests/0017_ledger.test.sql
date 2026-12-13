-- 03 step A3 (M1 part 1), section 1: credit_ledger / subscriptions triggers and constraints.
-- AC-15 (DB backstop: balance never < 0, debit/refund reserved, whole single voids, one live opening balance),
-- AC-14 pgTAP part (a raw owner insert, without the functions' FOR UPDATE, is still checked by the trigger),
-- AC-9 / N2 (pinned trigger names, timing, event, level, function), subscriptions void-only updates, and the
-- credit_ledger_shape check per entry type. Spec → Data model → M1 tables / M1 triggers.
-- All writes run as the migration owner (postgres), as raw INSERTs: no definer function, no explicit lock.
-- N1: same-event triggers fire in name order, so credit_ledger_before_insert (balance, voids, opening balance)
-- runs before credit_ledger_reserved_types. A debit on an empty wallet therefore fails 23514 (balance), and the
-- 22023 case funds the wallet first.
-- Section 2 (AC-25: member_roster.balance = my_memberships.balance = SUM after every write) is appended in A6
-- (at the end of this file; plan 38 → 46).
-- Red before A3: the first fixture insert aborts with `relation "public.center_memberships" does not exist`.
-- Test data only: +91 90000 017xx numbers, rolled back (docs/test-data.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(46);

-- fixture registry and helpers (plpgsql: resolved at call time) ---------------------------------------------------
create temp table l17 (label text primary key, id uuid not null unique);
create function pg_temp.id(p_label text) returns uuid language plpgsql stable as $$
declare v uuid;
begin
  select f.id into strict v from pg_temp.l17 f where f.label = p_label;
  return v;
end $$;
-- one VALUES tuple for credit_ledger; user_id/center_id come from the membership (null if it does not exist,
-- so a wrong id fails NOT NULL instead of inserting nothing)
create function pg_temp.le_row(p_m uuid, p_type text, p_qty int, p_sub uuid default null, p_voids uuid default null,
                               p_ref text default null) returns text language plpgsql stable as $$
begin
  return format(
    '(%1$L::uuid, (select m.user_id from public.center_memberships m where m.id = %1$L::uuid), '
    '(select m.center_id from public.center_memberships m where m.id = %1$L::uuid), '
    '%2$L::public.ledger_entry_type, %3$s, %4$L::uuid, %5$L::uuid, %6$L::text)',
    p_m, p_type, p_qty, p_sub, p_voids, p_ref);
end $$;
create function pg_temp.le_sql(p_m uuid, p_type text, p_qty int, p_sub uuid default null, p_voids uuid default null,
                               p_ref text default null) returns text language plpgsql stable as $$
begin
  return 'insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id, '
         'voids_entry_id, order_ref) values ' || pg_temp.le_row(p_m, p_type, p_qty, p_sub, p_voids, p_ref);
end $$;
create function pg_temp.le(p_m uuid, p_type text, p_qty int, p_sub uuid default null, p_voids uuid default null,
                           p_ref text default null) returns uuid language plpgsql as $$
declare v uuid;
begin
  execute pg_temp.le_sql(p_m, p_type, p_qty, p_sub, p_voids, p_ref) || ' returning id' into strict v;
  return v;
end $$;
create function pg_temp.sub(p_m uuid, p_ref text, p_credits int) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.subscriptions (membership_id, user_id, center_id, order_ref, credits, created_by)
  values (p_m, (select m.user_id from public.center_memberships m where m.id = p_m),
          (select m.center_id from public.center_memberships m where m.id = p_m),
          p_ref, p_credits, '00000000-0000-4000-8000-000000001709')
  returning id into strict v;
  return v;
end $$;
create function pg_temp.bal(p_m uuid) returns int language plpgsql stable as $$
declare v int;
begin
  select coalesce(sum(e.quantity), 0)::int into v from public.credit_ledger e where e.membership_id = p_m;
  return v;
end $$;
-- pg_trigger.tgtype → 'BEFORE ROW UPDATE OR DELETE' etc.
create function pg_temp.tg_kind(p int2) returns text language sql immutable as $$
  select concat_ws(' ',
    case when p::int & 2 = 2 then 'BEFORE' when p::int & 64 = 64 then 'INSTEAD OF' else 'AFTER' end,
    case when p::int & 1 = 1 then 'ROW' else 'STATEMENT' end,
    concat_ws(' OR ',
      case when p::int & 4 = 4 then 'INSERT' end,
      case when p::int & 16 = 16 then 'UPDATE' end,
      case when p::int & 8 = 8 then 'DELETE' end,
      case when p::int & 32 = 32 then 'TRUNCATE' end))
$$;

-- fixtures (plain owner statements) ---------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone)
select ('00000000-0000-4000-8000-00000000170' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
       'authenticated', format('u-170%s@users.wellnesspass.invalid', n), '91900000170' || n
  from generate_series(1, 5) as g(n);
insert into public.profiles (id, display_name, phone_e164)
select ('00000000-0000-4000-8000-00000000170' || n)::uuid, 'E2E L17 Member ' || n, '+91900000170' || n
  from generate_series(1, 5) as g(n);
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c1701', 'e2e-l17-a', 'E2E L17 A', true);

-- memberships at A: X (funded), Y (other membership), E (empty), W (raw-insert wallet), S (shape cases)
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, consent_confirmed_at, consent_confirmed_by,
   consent_actor_role, consent_notice_version, created_by)
select ('00000000-0000-4000-8000-00000000d70' || n)::uuid, ('00000000-0000-4000-8000-00000000170' || n)::uuid,
       '00000000-0000-4000-8000-0000000c1701', '+91900000170' || n, 'E2E L17 Member ' || n, now(),
       '00000000-0000-4000-8000-000000001709', 'center_admin', 'r1-draft', '00000000-0000-4000-8000-000000001709'
  from generate_series(1, 5) as g(n);
insert into pg_temp.l17 (label, id) values
  ('X', '00000000-0000-4000-8000-00000000d701'),
  ('Y', '00000000-0000-4000-8000-00000000d702'),
  ('E', '00000000-0000-4000-8000-00000000d703'),
  ('W', '00000000-0000-4000-8000-00000000d704'),
  ('S', '00000000-0000-4000-8000-00000000d705');

-- X: opening balance 10 + grant 5 (s1) = 15 · Y: grant 3 (s2) · W: opening balance 4 · S: grant 7 (sS)
insert into pg_temp.l17 (label, id) select 'ob:X', pg_temp.le(pg_temp.id('X'), 'opening_balance', 10);
insert into pg_temp.l17 (label, id) select 's1', pg_temp.sub(pg_temp.id('X'), 'E2E-L17-0001', 5);
insert into pg_temp.l17 (label, id) select 'g1', pg_temp.le(pg_temp.id('X'), 'grant', 5, pg_temp.id('s1'), null, 'E2E-L17-0001');
insert into pg_temp.l17 (label, id) select 's2', pg_temp.sub(pg_temp.id('Y'), 'E2E-L17-0002', 3);
insert into pg_temp.l17 (label, id) select 'g2', pg_temp.le(pg_temp.id('Y'), 'grant', 3, pg_temp.id('s2'), null, 'E2E-L17-0002');
insert into pg_temp.l17 (label, id) select 'ob:W', pg_temp.le(pg_temp.id('W'), 'opening_balance', 4);
insert into pg_temp.l17 (label, id) select 'sS', pg_temp.sub(pg_temp.id('S'), 'E2E-L17-0005', 7);
insert into pg_temp.l17 (label, id) select 'gS', pg_temp.le(pg_temp.id('S'), 'grant', 7, pg_temp.id('sS'), null, 'E2E-L17-0005');

-- N2: pinned trigger names (non-internal; FK triggers are internal) ----------------------------------------------
select is(
  array(select t.tgname::text from pg_trigger t where t.tgrelid = format('public.%I', r)::regclass and not t.tgisinternal
         order by t.tgname::text collate "C"),
  e, format('N2: triggers on %s are exactly %s', r, array_to_string(e, ', ')))
from (values
  ('center_memberships',        array['center_memberships_append_only', 'center_memberships_before_update', 'center_memberships_no_truncate']),
  ('subscriptions',             array['subscriptions_append_only', 'subscriptions_before_update', 'subscriptions_no_truncate']),
  ('credit_ledger',             array['credit_ledger_adjustment_complete', 'credit_ledger_append_only', 'credit_ledger_before_insert', 'credit_ledger_no_truncate', 'credit_ledger_refund_complete', 'credit_ledger_reserved_types']),
  ('credit_ledger_notes',       array['credit_ledger_notes_append_only', 'credit_ledger_notes_no_truncate']),
  ('membership_status_changes', array['membership_status_changes_append_only', 'membership_status_changes_no_truncate'])
) as x(r, e);

-- N2: timing / level / event / function / enabled / no WHEN clause, per spec M1 triggers
select set_eq(
  $$ select c.relname::text, t.tgname::text, pg_temp.tg_kind(t.tgtype), t.tgfoid::regproc::text, t.tgenabled::text,
            t.tgqual is null
       from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and not t.tgisinternal
        and c.relname in ('center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes') $$,
  $$ values
    ('center_memberships', 'center_memberships_append_only',   'BEFORE ROW DELETE',          'private.history_immutable',                 'O', true),
    ('center_memberships', 'center_memberships_no_truncate',   'BEFORE STATEMENT TRUNCATE',  'private.history_immutable',                 'O', true),
    ('center_memberships', 'center_memberships_before_update', 'BEFORE ROW UPDATE',          'private.center_memberships_before_update',  'O', true),
    ('subscriptions',      'subscriptions_append_only',        'BEFORE ROW DELETE',          'private.history_immutable',                 'O', true),
    ('subscriptions',      'subscriptions_no_truncate',        'BEFORE STATEMENT TRUNCATE',  'private.history_immutable',                 'O', true),
    ('subscriptions',      'subscriptions_before_update',      'BEFORE ROW UPDATE',          'private.subscriptions_before_update',       'O', true),
    ('credit_ledger',      'credit_ledger_append_only',        'BEFORE ROW UPDATE OR DELETE', 'private.history_immutable',                'O', true),
    ('credit_ledger',      'credit_ledger_no_truncate',        'BEFORE STATEMENT TRUNCATE',  'private.history_immutable',                 'O', true),
    ('credit_ledger',      'credit_ledger_before_insert',      'BEFORE ROW INSERT',          'private.credit_ledger_before_insert',       'O', true),
    ('credit_ledger',      'credit_ledger_reserved_types',     'BEFORE ROW INSERT',          'private.credit_ledger_reserved_types',      'O', true),
    ('credit_ledger',      'credit_ledger_refund_complete',    'AFTER ROW INSERT',           'private.credit_ledger_refund_complete',     'O', false),
    ('credit_ledger', 'credit_ledger_adjustment_complete', 'AFTER ROW INSERT', 'private.credit_ledger_adjustment_complete', 'O', false),
    ('credit_ledger_notes', 'credit_ledger_notes_append_only', 'BEFORE ROW UPDATE OR DELETE', 'private.history_immutable',                'O', true),
    ('credit_ledger_notes', 'credit_ledger_notes_no_truncate', 'BEFORE STATEMENT TRUNCATE',  'private.history_immutable',                 'O', true),
    ('membership_status_changes', 'membership_status_changes_append_only', 'BEFORE ROW UPDATE OR DELETE', 'private.history_immutable',    'O', true),
    ('membership_status_changes', 'membership_status_changes_no_truncate', 'BEFORE STATEMENT TRUNCATE',  'private.history_immutable',     'O', true)
  $$,
  'N2: each 03 trigger has the timing, level, event and function of spec M1, is enabled and has no WHEN clause');

-- AC-15: balance never below 0 (N1: on an empty wallet a debit fails on the balance, before the reserved check) ---
select throws_ok(pg_temp.le_sql(pg_temp.id('E'), 'debit', -1), '23514', 'credit_ledger: would_go_negative',
  'AC-15: an insert that would take the balance below 0 (debit −1 on an empty wallet) → 23514 would_go_negative');

-- AC-15: debit / refund reserved for 04/05, on a funded wallet (N1) ------------------------------------------------
select is(pg_temp.bal(pg_temp.id('X')), 15, 'N1 guard: wallet X is funded (opening balance 10 + grant 5 = 15)');
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'debit', -1), '22023', 'credit_ledger: entry type reserved',
  'AC-15: debit −1 on a funded wallet → 22023 entry type reserved');
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'refund', 1), '22023', 'credit_ledger: entry type reserved',
  'AC-15: refund +1 on a funded wallet → 22023 entry type reserved');

-- AC-15: a void must be the whole live entry of the matching type and membership --------------------------------
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'grant_void', -10, pg_temp.id('s1'), pg_temp.id('ob:X')),
  '23514', 'credit_ledger: invalid void', 'AC-15: grant_void of an opening_balance (wrong type) → 23514 invalid void');
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'opening_balance_void', -5, null, pg_temp.id('g1')),
  '23514', 'credit_ledger: invalid void', 'AC-15: opening_balance_void of a grant (wrong type) → 23514 invalid void');
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'grant_void', -4, pg_temp.id('s1'), pg_temp.id('g1')),
  '23514', 'credit_ledger: invalid void', 'AC-15: grant_void −4 of a +5 grant (partial amount) → 23514 invalid void');
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'grant_void', -3, pg_temp.id('s2'), pg_temp.id('g2')),
  '23514', 'credit_ledger: invalid void', 'AC-15: grant_void on wallet X of a grant of wallet Y (other membership) → 23514 invalid void');

-- AC-15: a void happens once ----------------------------------------------------------------------------------
select lives_ok(pg_temp.le_sql(pg_temp.id('X'), 'grant_void', -5, pg_temp.id('s1'), pg_temp.id('g1')),
  'AC-15: the whole grant_void −5 of g1 is accepted (X: 15 → 10)');
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'grant_void', -5, pg_temp.id('s1'), pg_temp.id('g1')),
  '23505', 'duplicate key value violates unique constraint "credit_ledger_void_once"',
  'AC-15: a second void of g1 → 23505 credit_ledger_void_once');

-- AC-15: one live opening balance per membership -----------------------------------------------------------------
select throws_ok(pg_temp.le_sql(pg_temp.id('X'), 'opening_balance', 3), '23505', 'credit_ledger: opening_balance_exists',
  'AC-15: a second live opening balance on X → 23505 opening_balance_exists');
select lives_ok(pg_temp.le_sql(pg_temp.id('X'), 'opening_balance_void', -10, null, pg_temp.id('ob:X')),
  'AC-15: the whole opening_balance_void −10 of X''s opening balance is accepted (X: 10 → 0)');
select lives_ok(pg_temp.le_sql(pg_temp.id('X'), 'opening_balance', 7),
  'AC-15: after its void, a new opening balance on X is accepted (X: 0 → 7)');

-- AC-14 (pgTAP part): raw owner inserts, no caller lock, are still checked row by row ------------------------------
select throws_ok(
  'insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id, voids_entry_id, order_ref) values '
    || pg_temp.le_row(pg_temp.id('E'), 'opening_balance', 2) || ', ' || pg_temp.le_row(pg_temp.id('E'), 'opening_balance', 3),
  '23505', 'credit_ledger: opening_balance_exists',
  'AC-14: one raw INSERT of two opening balances on empty wallet E → 23505 (the second row sees the first)');

-- debit/refund are reserved; disable that trigger only here (rolled back with the file) to reach the balance rule
alter table public.credit_ledger disable trigger credit_ledger_reserved_types;
select lives_ok(pg_temp.le_sql(pg_temp.id('W'), 'debit', -3),
  'AC-14: raw debit −3 on W (reserved check disabled) is accepted (W: 4 → 1)');
select throws_ok(
  'insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id, voids_entry_id, order_ref) values '
    || pg_temp.le_row(pg_temp.id('W'), 'debit', -1) || ', ' || pg_temp.le_row(pg_temp.id('W'), 'debit', -1),
  '23514', 'credit_ledger: would_go_negative',
  'AC-14: one raw INSERT of two debits −1 on W (balance 1) → 23514 would_go_negative (the second row sees the first)');
select throws_ok(pg_temp.le_sql(pg_temp.id('W'), 'opening_balance_void', -4, null, pg_temp.id('ob:W')),
  '23514', 'credit_ledger: would_go_negative',
  'AC-15: a whole void that would take the balance below 0 (W: 1 − 4) → 23514 would_go_negative');
select throws_ok(pg_temp.le_sql(pg_temp.id('W'), 'debit', 1), '23514',
  'new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"',
  'credit_ledger_shape: debit with quantity +1 → 23514');
select throws_ok(pg_temp.le_sql(pg_temp.id('W'), 'refund', -1), '23514',
  'new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"',
  'credit_ledger_shape: refund with quantity −1 → 23514');
alter table public.credit_ledger enable trigger credit_ledger_reserved_types;
select is(
  (select t.tgenabled::text from pg_trigger t where t.tgrelid = 'public.credit_ledger'::regclass and t.tgname = 'credit_ledger_reserved_types'),
  'O', 'credit_ledger_reserved_types is enabled again');
select is(array[pg_temp.bal(pg_temp.id('X')), pg_temp.bal(pg_temp.id('W')), pg_temp.bal(pg_temp.id('E'))], array[7, 1, 0],
  'balances after the accepted and rejected inserts: X = 7, W = 1, E = 0');

-- subscriptions_before_update: only voided_at / voided_by, only from null to a value ------------------------------
select throws_ok(format('update public.subscriptions set %I = %s where id = %L', c, v, pg_temp.id('s1')), '42501', null,
  format('owner UPDATE of subscriptions.%s → 42501', c))
from (values
  ('order_ref',  quote_literal('E2E-L17-9999')),
  ('credits',    '6'),
  ('created_by', 'gen_random_uuid()'),
  ('center_id',  'gen_random_uuid()')
) as t(c, v);
select lives_ok(
  format('update public.subscriptions set voided_at = now(), voided_by = %L where id = %L',
         '00000000-0000-4000-8000-000000001709', pg_temp.id('s1')),
  'subscriptions: voided_at / voided_by null → value is accepted');
select throws_ok(
  format('update public.subscriptions set voided_at = now() - interval ''1 day'' where id = %L', pg_temp.id('s1')),
  '42501', null, 'subscriptions: voided_at value → another value → 42501');
select throws_ok(
  format('update public.subscriptions set voided_at = null, voided_by = null where id = %L', pg_temp.id('s1')),
  '42501', null, 'subscriptions: voided_at / voided_by value → null → 42501');

-- credit_ledger_shape per type (the rows pass the triggers, so only the check can refuse them) --------------------
select throws_ok(pg_temp.le_sql(pg_temp.id('S'), 'grant', 5, null, null, 'E2E-L17-0009'), '23514',
  'new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"',
  'credit_ledger_shape: grant without subscription_id → 23514');
select throws_ok(pg_temp.le_sql(pg_temp.id('S'), 'grant_void', -7, pg_temp.id('sS'), pg_temp.id('gS'), 'E2E-L17-0005'), '23514',
  'new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"',
  'credit_ledger_shape: grant_void with an order_ref → 23514');
select throws_ok(pg_temp.le_sql(pg_temp.id('S'), 'opening_balance', 201), '23514',
  'new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"',
  'credit_ledger_shape: opening_balance of 201 → 23514');
insert into pg_temp.l17 (label, id) select 'ob:S', pg_temp.le(pg_temp.id('S'), 'opening_balance', 6);
select throws_ok(pg_temp.le_sql(pg_temp.id('S'), 'opening_balance_void', -6, pg_temp.id('sS'), pg_temp.id('ob:S')), '23514',
  'new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"',
  'credit_ledger_shape: opening_balance_void with a subscription_id → 23514');

-- ============================================================================================================
-- Section 2 (03 step A6): AC-25 — after every write through the ledger functions,
-- member_roster.balance (center admin's session) = my_memberships.balance (member's session)
-- = SUM(credit_ledger.quantity) = the balance in the write's response. Spec AC-25, M1 views, M2 functions.
-- Member: pool account +91 90000 62101 (D-38 pool 6xxxx–9xxxx) with a membership at E2E L17 A; center admin:
-- +91 90000 62190 (no membership). Each persona gets one auth.sessions row, so its claims carry a live session
-- (D-34). Calls run as service_role (as console-admin will). Everything is rolled back with the file.
-- Red before A6: the first write aborts the file with 42883
--   function public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text) does not exist
-- after section 1 and the "before any write" line have run.
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000062101', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62101@users.wellnesspass.invalid', '919000062101'),
  ('00000000-0000-4000-8000-000000062190', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62190@users.wellnesspass.invalid', '919000062190');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000062101', 'E2E Tmp L17 Member', '+919000062101'),
  ('00000000-0000-4000-8000-000000062190', 'E2E Tmp L17 Admin',  '+919000062190');
insert into public.role_assignments (user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-000000062190', 'center_admin', '00000000-0000-4000-8000-0000000c1701', null);
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, consent_confirmed_at, consent_confirmed_by,
   consent_actor_role, consent_notice_version, created_by)
values
  ('00000000-0000-4000-8000-00000000d721', '00000000-0000-4000-8000-000000062101', '00000000-0000-4000-8000-0000000c1701',
   '+919000062101', 'E2E Tmp L17 Member', now(), '00000000-0000-4000-8000-000000062190', 'center_admin', 'r1-draft',
   '00000000-0000-4000-8000-000000062190');
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-0000005e2101', '00000000-0000-4000-8000-000000062101'),
  ('00000000-0000-4000-8000-0000005e2190', '00000000-0000-4000-8000-000000062190');
insert into pg_temp.l17 (label, id) values
  ('R', '00000000-0000-4000-8000-00000000d721'),
  ('member', '00000000-0000-4000-8000-000000062101'),
  ('admin', '00000000-0000-4000-8000-000000062190');

-- one write as service_role; the response is kept by label (entry ids for the voids)
create temp table l17_r (label text primary key, r jsonb);
create function pg_temp.w(p_label text, p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
  exception
    when undefined_function or undefined_table then raise;  -- structural red: abort the file
    when others then r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  insert into pg_temp.l17_r (label, r) values (p_label, r);
  return r;
end $$;
-- the balance of R as each reader sees it: [response, member_roster (admin), my_memberships (member), SUM]
-- (ids are resolved as the session user first: the temp registry is not readable by authenticated)
create function pg_temp.views_bal(p_label text) returns int[] language plpgsql as $$
declare v_roster int; v_mine int; v_r uuid := pg_temp.id('R'); v_admin uuid := pg_temp.id('admin');
        v_member uuid := pg_temp.id('member');
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated',
                                                             'session_id', '00000000-0000-4000-8000-0000005e2190')::text, true);
  perform set_config('role', 'authenticated', true);
  select r.balance into v_roster from public.member_roster r where r.id = v_r;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated',
                                                             'session_id', '00000000-0000-4000-8000-0000005e2101')::text, true);
  perform set_config('role', 'authenticated', true);
  select m.balance into v_mine from public.my_memberships m where m.membership_id = v_r;
  perform set_config('role', 'none', true);
  return array[(select (r ->> 'balance')::int from pg_temp.l17_r where label = p_label), v_roster, v_mine,
               pg_temp.bal(v_r)];
end $$;
create function pg_temp.k17(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-00001725' || lpad(p_n::text, 4, '0'))::uuid $$;
create function pg_temp.h17(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-l17-ac25-' || p_n, 'UTF8')), 'hex') $$;
create function pg_temp.entry(p_label text) returns uuid language sql stable as $$
  select (r ->> 'entryId')::uuid from pg_temp.l17_r where label = p_label $$;

select is((pg_temp.views_bal('none'))[2:4], array[0, 0, 0],
  'AC-25: before any write, member_roster = my_memberships = SUM = 0 for R');

select pg_temp.w('ob', format('select public.admin_record_opening_balance(%L::uuid, %L::uuid, %L::text, %L::uuid, 12, %L::text)',
                              pg_temp.id('admin'), pg_temp.k17(1), pg_temp.h17(1), pg_temp.id('R'), 'WP l17 carried over')) is not null as w1 \gset
select is(pg_temp.views_bal('ob'), array[12, 12, 12, 12],
  'AC-25: after opening balance +12: response = member_roster = my_memberships = SUM = 12');
select pg_temp.w('g1', format('select public.admin_record_grant(%L::uuid, %L::uuid, %L::text, %L::uuid, 30, %L::text)',
                              pg_temp.id('admin'), pg_temp.k17(2), pg_temp.h17(2), pg_temp.id('R'), 'WP-L17-AC25-1')) is not null as w2 \gset
select is(pg_temp.views_bal('g1'), array[42, 42, 42, 42],
  'AC-25: after grant +30: response = member_roster = my_memberships = SUM = 42');
select pg_temp.w('g2', format('select public.admin_record_grant(%L::uuid, %L::uuid, %L::text, %L::uuid, 5, %L::text)',
                              pg_temp.id('admin'), pg_temp.k17(3), pg_temp.h17(3), pg_temp.id('R'), 'WP-L17-AC25-2')) is not null as w3 \gset
select is(pg_temp.views_bal('g2'), array[47, 47, 47, 47],
  'AC-25: after grant +5: response = member_roster = my_memberships = SUM = 47');
select pg_temp.w('vg1', format('select public.admin_void_entry(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                               pg_temp.id('admin'), pg_temp.k17(4), pg_temp.h17(4), pg_temp.entry('g1'), 'WP l17 wrong grant')) is not null as w4 \gset
select is(pg_temp.views_bal('vg1'), array[17, 17, 17, 17],
  'AC-25: after void of the +30 grant: response = member_roster = my_memberships = SUM = 17');
select pg_temp.w('vob', format('select public.admin_void_entry(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                               pg_temp.id('admin'), pg_temp.k17(5), pg_temp.h17(5), pg_temp.entry('ob'), 'WP l17 wrong card')) is not null as w5 \gset
select is(pg_temp.views_bal('vob'), array[5, 5, 5, 5],
  'AC-25: after void of the +12 opening balance: response = member_roster = my_memberships = SUM = 5');
select pg_temp.w('ob2', format('select public.admin_record_opening_balance(%L::uuid, %L::uuid, %L::text, %L::uuid, 3, %L::text)',
                               pg_temp.id('admin'), pg_temp.k17(6), pg_temp.h17(6), pg_temp.id('R'), 'WP l17 right card')) is not null as w6 \gset
select is(pg_temp.views_bal('ob2'), array[8, 8, 8, 8],
  'AC-25: after a new opening balance +3: response = member_roster = my_memberships = SUM = 8');
select is((select array_agg(e.quantity order by e.created_at, e.quantity) from public.credit_ledger e where e.membership_id = pg_temp.id('R')),
  array[-30, -12, 3, 5, 12, 30],
  'AC-25: R''s ledger holds exactly the six entries written (+12, +30, +5, −30, −12, +3), sum 8');

select * from finish();
rollback;
