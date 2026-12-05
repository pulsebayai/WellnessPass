-- 03 step A3 (M1 part 1): center_memberships table rules + client/service_role write grants on the five 03 tables.
-- AC-3 (consent NOT NULL, no default), AC-4 (one membership per person per center), AC-8 (no client or
-- service_role write; owner may change only name/status, phone only through the profiles cascade), D-37
-- (composite FK to profiles (id, phone_e164), ON UPDATE CASCADE). Spec → Data model → M1 tables / M1 triggers.
-- Constraint and trigger cases run as the migration owner (postgres), which bypasses RLS: they prove the
-- table itself refuses the row, whatever function writes it. Policies, helpers and views are A4 (0020/0022).
-- Red before A3: the first fixture insert aborts with `relation "public.center_memberships" does not exist`.
-- Test data only: +91 90000 016xx numbers, rolled back (docs/test-data.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(100);

-- fixtures (plain owner statements) ---------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000001601', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1601@users.wellnesspass.invalid', '919000001601'),
  ('00000000-0000-4000-8000-000000001602', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1602@users.wellnesspass.invalid', '919000001602');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000001601', 'E2E M16 One', '+919000001601'),
  ('00000000-0000-4000-8000-000000001602', 'E2E M16 Two', '+919000001602');
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c1601', 'e2e-m16-a', 'E2E M16 A', true),
  ('00000000-0000-4000-8000-0000000c1602', 'e2e-m16-b', 'E2E M16 B', true);

-- persisted membership mA: …1601 @ A (actor …1603 is a bare uuid: consent/created actors have no FK, spec M1)
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, consent_confirmed_at, consent_confirmed_by,
   consent_actor_role, consent_notice_version, created_by)
values
  ('00000000-0000-4000-8000-00000000d601', '00000000-0000-4000-8000-000000001601', '00000000-0000-4000-8000-0000000c1601',
   '+919000001601', 'E2E M16 One', now(), '00000000-0000-4000-8000-000000001603', 'center_admin', 'r1-draft',
   '00000000-0000-4000-8000-000000001603');

-- helpers ------------------------------------------------------------------------------------------------------
-- pg_temp.cm(overrides) → an INSERT of one valid row (…1602 @ B) with the given columns replaced (JSON null = SQL
-- null). Each case changes one column of that baseline, so the error can only come from that column.
create function pg_temp.v(p jsonb, k text, d text) returns text language sql immutable as $$
  select case when p ? k then p ->> k else d end
$$;
create function pg_temp.cm(p jsonb default '{}') returns text language plpgsql stable as $$
begin
  return format(
    'insert into public.center_memberships (user_id, center_id, phone_e164, display_name, status, status_changed_at, '
    'consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by) '
    'values (%L::uuid, %L::uuid, %L, %L, %L::public.membership_status, %L::timestamptz, %L::timestamptz, %L::uuid, %L, %L, %L::uuid)',
    pg_temp.v(p, 'user_id', '00000000-0000-4000-8000-000000001602'),
    pg_temp.v(p, 'center_id', '00000000-0000-4000-8000-0000000c1602'),
    pg_temp.v(p, 'phone_e164', '+919000001602'),
    pg_temp.v(p, 'display_name', 'E2E M16 Two'),
    pg_temp.v(p, 'status', 'active'),
    pg_temp.v(p, 'status_changed_at', null),
    pg_temp.v(p, 'consent_confirmed_at', now()::text),
    pg_temp.v(p, 'consent_confirmed_by', '00000000-0000-4000-8000-000000001603'),
    pg_temp.v(p, 'consent_actor_role', 'center_admin'),
    pg_temp.v(p, 'consent_notice_version', 'r1-draft'),
    pg_temp.v(p, 'created_by', '00000000-0000-4000-8000-000000001603'));
end $$;
-- pg_temp.lives_rb(sql, description) → ok when sql runs without error; its effects are rolled back, so every
-- "valid" case starts from the same state as the failing ones.
create function pg_temp.lives_rb(p_sql text, p_desc text) returns text language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    execute p_sql;
    raise exception 'e2e-rollback';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_msg = 'e2e-rollback' then return ok(true, p_desc); end if;
    return ok(false, p_desc) || E'\n' || diag(format('    died: %s: %s', v_state, v_msg));
  end;
end $$;

-- baseline (control) ---------------------------------------------------------------------------------------------
select pg_temp.lives_rb(pg_temp.cm(), 'control: the baseline membership row (…1602 @ B, consent given, r1-draft) inserts');

-- AC-3: consent is mandatory in the table (NOT NULL, no default) ---------------------------------------------------
select throws_ok(pg_temp.cm(jsonb_build_object(c, null)), '23502',
  format('null value in column "%s" of relation "center_memberships" violates not-null constraint', c),
  format('AC-3: %s null → 23502', c))
from unnest(array['consent_confirmed_at', 'consent_confirmed_by', 'consent_actor_role', 'consent_notice_version']) as c(c);
select is_empty($$
  select column_name::text from information_schema.columns
   where table_schema = 'public' and table_name = 'center_memberships'
     and column_name in ('consent_confirmed_at', 'consent_confirmed_by', 'consent_actor_role', 'consent_notice_version')
     and (is_nullable = 'YES' or column_default is not null)
  union all
  select 'missing column count ' || count(*) from information_schema.columns
   where table_schema = 'public' and table_name = 'center_memberships'
     and column_name in ('consent_confirmed_at', 'consent_confirmed_by', 'consent_actor_role', 'consent_notice_version')
  having count(*) <> 4
$$, 'AC-3: the four consent columns exist, are NOT NULL and have no default (an insert that omits them fails)');

-- consent_notice_version ~ '^[a-z0-9][a-z0-9.-]{0,31}$' ---------------------------------------------------------
select throws_ok(pg_temp.cm(jsonb_build_object('consent_notice_version', v)), '23514', null,
  format('notice version %s → 23514', d))
from (values
  ('R1-draft',      'with an upper-case letter'),
  ('',              'empty'),
  ('-r1',           'starting with "-"'),
  ('r1_draft',      'with "_"'),
  ('r1 draft',      'with a space'),
  (repeat('a', 33), 'of 33 characters')
) as t(v, d);
select pg_temp.lives_rb(pg_temp.cm(jsonb_build_object('consent_notice_version', v)), format('notice version %s is accepted', d))
from (values ('1.0', '"1.0"'), (repeat('a', 32), 'of 32 characters')) as t(v, d);

-- AC-4: one membership per person per center ----------------------------------------------------------------------
select throws_ok(
  pg_temp.cm(jsonb_build_object('user_id', '00000000-0000-4000-8000-000000001601', 'center_id', '00000000-0000-4000-8000-0000000c1601',
                                'phone_e164', '+919000001601', 'display_name', 'E2E M16 Again')),
  '23505', 'duplicate key value violates unique constraint "center_memberships_one_per_center"',
  'AC-4: a second membership of …1601 at A → 23505 center_memberships_one_per_center');
select pg_temp.lives_rb(
  pg_temp.cm(jsonb_build_object('user_id', '00000000-0000-4000-8000-000000001601', 'phone_e164', '+919000001601')),
  'AC-4: the same person at another center (B) is a separate membership');

-- display_name: trimmed, 2–80 characters ----------------------------------------------------------------------------
select throws_ok(pg_temp.cm(jsonb_build_object('display_name', v)), '23514', null, format('display_name %s → 23514', d))
from (values
  (' E2E Lead',     'with a leading space'),
  ('E2E Trail ',    'with a trailing space'),
  ('E',             'of 1 character'),
  ('   ',           'blank'),
  (repeat('x', 81), 'of 81 characters')
) as t(v, d);
select pg_temp.lives_rb(pg_temp.cm(jsonb_build_object('display_name', v)), format('display_name %s is accepted', d))
from (values ('Ab', 'of 2 characters'), (repeat('x', 80), 'of 80 characters')) as t(v, d);

-- center_memberships_status_time: paused needs status_changed_at -------------------------------------------------
select throws_ok(pg_temp.cm('{"status": "paused"}'), '23514',
  'new row for relation "center_memberships" violates check constraint "center_memberships_status_time"',
  'status paused with status_changed_at null → 23514 center_memberships_status_time');
select pg_temp.lives_rb(pg_temp.cm(jsonb_build_object('status', 'paused', 'status_changed_at', now()::text)),
  'status paused with status_changed_at set is accepted');

-- D-37: composite FK (user_id, phone_e164) → profiles (id, phone_e164), ON UPDATE CASCADE ------------------------
select throws_ok(pg_temp.cm('{"phone_e164": "+919000001699"}'), '23503',
  'insert or update on table "center_memberships" violates foreign key constraint "center_memberships_profile_fk"',
  'D-37: a phone that is not the profile''s phone → 23503 center_memberships_profile_fk');
select lives_ok(
  $$ update public.profiles set phone_e164 = '+919000001698' where id = '00000000-0000-4000-8000-000000001601' $$,
  'D-37: the owner changes …1601''s profile phone (the membership trigger lets the cascade through)');
select is(
  (select phone_e164 from public.center_memberships where id = '00000000-0000-4000-8000-00000000d601'),
  '+919000001698', 'D-37: the profile phone update cascades to center_memberships.phone_e164');

-- AC-8: the owner may not change identity, creation or consent columns (center_memberships_before_update) ----------
select throws_ok(
  format('update public.center_memberships set %I = %s where id = %L', c, v, '00000000-0000-4000-8000-00000000d601'),
  '42501', 'center_memberships: only name, status and phone (cascade) may change',
  format('AC-8: owner UPDATE of %s → 42501', c))
from (values
  ('id',                     'gen_random_uuid()'),
  ('user_id',                quote_literal('00000000-0000-4000-8000-000000001602') || '::uuid'),
  ('center_id',              quote_literal('00000000-0000-4000-8000-0000000c1602') || '::uuid'),
  ('created_at',             'now() - interval ''1 day'''),
  ('created_by',             'gen_random_uuid()'),
  ('consent_confirmed_at',   'now() - interval ''1 day'''),
  ('consent_confirmed_by',   'gen_random_uuid()'),
  ('consent_actor_role',     quote_literal('platform_admin')),
  ('consent_notice_version', quote_literal('r2'))
) as t(c, v);
select throws_ok(
  $$ update public.center_memberships set phone_e164 = '+919000001697' where id = '00000000-0000-4000-8000-00000000d601' $$,
  '42501', null, 'AC-8/D-37: owner UPDATE of phone_e164 to a value other than the profile''s phone → 42501 (trigger, before the FK)');

-- allowed columns (control for the cases above) and updated_at ----------------------------------------------------
select lives_ok(
  $$ update public.center_memberships set display_name = 'E2E M16 Renamed', status = 'paused', status_changed_at = now()
      where id = '00000000-0000-4000-8000-00000000d601' $$,
  'control: owner UPDATE of display_name, status and status_changed_at passes the trigger');
update public.center_memberships set display_name = 'E2E M16 Renamed Again', updated_at = '2000-01-01T00:00:00Z'
 where id = '00000000-0000-4000-8000-00000000d601';
select is(
  (select updated_at from public.center_memberships where id = '00000000-0000-4000-8000-00000000d601'),
  now(), 'updated_at is set to now() by the trigger on UPDATE (an explicit older value is overwritten)');

-- AC-8/AC-9: no write privilege for anon, authenticated or service_role on any 03 table (60) ---------------------
-- The message pins the privilege check (not a trigger): writes happen only inside definer functions.
create function pg_temp.write_sql(p_table text, p_op text) returns text language sql immutable as $$
  select case p_op
    when 'INSERT'   then format('insert into public.%I default values', p_table)
    when 'UPDATE'   then format('update public.%I set center_id = center_id', p_table)
    when 'DELETE'   then format('delete from public.%I', p_table)
    when 'TRUNCATE' then format('truncate public.%I', p_table) end
$$;
grant execute on function pg_temp.write_sql(text, text) to public;

set local role anon;
select throws_ok(pg_temp.write_sql(t, o), '42501', format('permission denied for table %s', t),
  format('AC-8/AC-9: anon %s on %s → 42501 (no grant)', o, t))
from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes']) with ordinality as x(t, ti)
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as y(o, oi)
order by ti, oi;
reset role;

set local role authenticated;
select throws_ok(pg_temp.write_sql(t, o), '42501', format('permission denied for table %s', t),
  format('AC-8/AC-9: authenticated %s on %s → 42501 (no grant)', o, t))
from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes']) with ordinality as x(t, ti)
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as y(o, oi)
order by ti, oi;
reset role;

set local role service_role;
select throws_ok(pg_temp.write_sql(t, o), '42501', format('permission denied for table %s', t),
  format('AC-8/AC-9: service_role %s on %s → 42501 (no grant)', o, t))
from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes']) with ordinality as x(t, ti)
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as y(o, oi)
order by ti, oi;
reset role;

select * from finish();
rollback;
