-- 05 step A7: platform settings (spec AC-19b, AC-21; D-59; Data model "M1 platform settings"; API "Platform
-- settings write"; Test strategy §1 rows 19b and 21). One platform-wide row, its guard trigger and its only writer
-- public.admin_set_platform_settings (02-pattern definer, EXECUTE service_role only; console-admin action
-- `platform.settings`). The read matrix (12 personas, column refusals, client writes) is 0030 part 2; the grants are
-- 0037 part 4.
--   Section A (as the owner): the table (one row, fixed id, defaults 2000/2000/60), its CHECK bounds (999 / 30001 /
--     −1 / 601 → 23514; 1000 / 30000 / 0 / 600 accepted), the guard (second INSERT, DELETE, TRUNCATE → 42501
--     'platform_settings: single row, never deleted' for the owner too; UPDATE of id → 42501; any UPDATE sets
--     updated_at = now()), RLS on + the select policy, and the triggers' catalog shape.
--   Section B (as service_role, as console-admin calls it): the spec order (0) invalid_request → (1) replay → (2) gate
--     (forbidden / pin_change_required) → (3) invalid_value → (4) claim → (5) lock + noop or update → (6) one
--     `platform.settings_changed` audit row → (7) stored response. Exact responses, exact audit row (before/after =
--     the 3 values, keyed by their column names), stored idempotency row, replay, idempotency_conflict, noop.
-- Fixtures: test-utils/isolation_prelude.psql (M member, S staff@A, CA center_admin@A, PA platform_admin, T staff@A
-- with a pending PIN) + PP (platform_admin with a pending PIN, +91 90000 03020) and PA2 (second platform admin,
-- +91 90000 03021); in-transaction, rolled back (H-1). H-6: every change is rolled back with the file, and section B
-- ends by restoring 2000/2000/60 through the function anyway.
-- No case aborts the file (tester A-5): every statement runs through a helper that turns a missing relation or
-- function into one not-ok line with a diag (pg_temp.q39 / refused39 / lives39 / qrb39 / call39).
-- Red before A7 (A6 built; CI db): every line not ok — section A with 42P01 `relation "public.platform_settings"
-- does not exist` (A1 to_regclass null), section B with 42883 `function public.admin_set_platform_settings(uuid,
-- uuid, text, integer, integer, integer) does not exist` (responses {"raised":"42883"}) and 42P01 in the state lines.
begin;
create extension if not exists pgtap with schema extensions;
select plan(66);

\ir test-utils/isolation_prelude.psql

-- extra personas (+91 90000 030xx, H-1) -----------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000003020', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3020@users.wellnesspass.invalid', '919000003020'),
  ('00000000-0000-4000-8000-000000003021', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3021@users.wellnesspass.invalid', '919000003021');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000003020', 'E2E Ps Pending PA', '+919000003020'),
  ('00000000-0000-4000-8000-000000003021', 'E2E Ps Platform 2', '+919000003021');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000003020', 'x', true),
  ('00000000-0000-4000-8000-000000003021', 'x', false);
insert into public.role_assignments (id, user_id, role, center_id) values
  ('00000000-0000-4000-8000-00000000a391', '00000000-0000-4000-8000-000000003020', 'platform_admin', null),
  ('00000000-0000-4000-8000-00000000a392', '00000000-0000-4000-8000-000000003021', 'platform_admin', null);
insert into pg_temp.iso_fx (label, id) values
  ('PP',  '00000000-0000-4000-8000-000000003020'),
  ('PA2', '00000000-0000-4000-8000-000000003021');

-- helpers -----------------------------------------------------------------------------------------------------------
-- the fixed row id (spec: single row; fixed id = audit object_id)
create function pg_temp.ps_id() returns uuid language sql immutable as $$
  select '00000000-0000-4000-8000-000000000001'::uuid $$;
-- request key n → fixed uuid; request hash n → 64 lowercase hex (sha256), as console-admin sends
create function pg_temp.k(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-000000039' || lpad(p_n::text, 3, '0'))::uuid $$;
create function pg_temp.h(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t39-request-' || p_n, 'UTF8')), 'hex') $$;

-- first column of the first row as text, as the owner; '<null>' / '<no row>'; an error → '<sqlstate> <message>'
create function pg_temp.q39(p_sql text) returns text language plpgsql as $$
declare v text; v_rows bigint;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    execute p_sql into v;
    get diagnostics v_rows = row_count;
  exception when others then
    return sqlstate || ' ' || sqlerrm;
  end;
  if v is null then
    return case when v_rows > 0 then '<null>' else '<no row>' end;
  end if;
  return v;
end $$;

-- as q39, but the statement's effects are rolled back (the value it returned is kept)
create function pg_temp.qrb39(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    execute p_sql into v;
    raise exception 'rollback' using errcode = 'WP039';
  exception when others then
    if sqlstate <> 'WP039' then
      return sqlstate || ' ' || sqlerrm;
    end if;
  end;
  return coalesce(v, '<null>');
end $$;

-- ok only when the statement (as the owner) fails with p_code (and p_msg, when given); a success is rolled back
create function pg_temp.refused39(p_sql text, p_code text, p_msg text, p_desc text) returns text language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  begin
    execute p_sql;
    raise exception 'statement succeeded' using errcode = 'WP039';
  exception when others then
    if sqlstate = 'WP039' then
      return ok(false, p_desc) || E'\n' || diag(format('    want %s, the statement succeeded (rolled back)', p_code));
    elsif sqlstate = p_code and (p_msg is null or sqlerrm = p_msg) then
      return ok(true, p_desc);
    else
      return ok(false, p_desc) || E'\n' || diag(format('    want %s%s, got %s: %s', p_code,
                                                       coalesce(' ' || quote_literal(p_msg), ''), sqlstate, sqlerrm));
    end if;
  end;
end $$;

-- ok when the statement (as the owner) succeeds; its effects are rolled back
create function pg_temp.lives39(p_sql text, p_desc text) returns text language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  begin
    execute p_sql;
    raise exception 'rollback' using errcode = 'WP039';
  exception when others then
    if sqlstate = 'WP039' then
      return ok(true, p_desc);
    end if;
    return ok(false, p_desc) || E'\n' || diag(format('    failed (%s: %s)', sqlstate, sqlerrm));
  end;
end $$;

-- one statement returning one jsonb, as service_role with service-role claims (as console-admin); any error →
-- {"raised": sqlstate, "message": …} (no abort, A-5)
create function pg_temp.call39(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

create function pg_temp.ps(p_actor uuid, p_key uuid, p_hash text, p_staff int, p_tv int, p_linger int)
returns jsonb language sql as $$
  select pg_temp.call39(format(
    'select public.admin_set_platform_settings(%L::uuid, %L::uuid, %L::text, %L::integer, %L::integer, %L::integer)',
    p_actor, p_key, p_hash, p_staff, p_tv, p_linger)) $$;

create function pg_temp.ok_resp(p_noop boolean, p_staff int, p_tv int, p_linger int) returns jsonb
language sql immutable as $$
  select jsonb_build_object('ok', true, 'noop', p_noop, 'staffPollIntervalMs', p_staff, 'tvPollIntervalMs', p_tv,
                            'tvServedLingerS', p_linger) $$;
create function pg_temp.err(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;
create function pg_temp.vals(p_staff int, p_tv int, p_linger int) returns jsonb language sql immutable as $$
  select jsonb_build_object('staff_poll_interval_ms', p_staff, 'tv_poll_interval_ms', p_tv,
                            'tv_served_linger_s', p_linger) $$;

-- everything the write path may change: the row (values, updated_by as a label), the audit rows of the action and
-- the idempotency rows of the action
create function pg_temp.w39() returns text language sql as $$
  select pg_temp.q39($q$
    select format('rows=%s staff=%s tv=%s linger=%s by=%s audit=%s idem=%s',
                  count(*), max(s.staff_poll_interval_ms), max(s.tv_poll_interval_ms), max(s.tv_served_linger_s),
                  coalesce(max(s.by_label), 'null'),
                  (select count(*) from public.audit_events where action = 'platform.settings_changed'),
                  (select count(*) from public.idempotency_keys where action = 'platform.settings'))
      from (select p.staff_poll_interval_ms, p.tv_poll_interval_ms, p.tv_served_linger_s,
                   case when p.updated_by is null then null
                        else coalesce(f.label, 'other') end as by_label
              from public.platform_settings p
              left join pg_temp.iso_fx f on f.id = p.updated_by) s $q$) $$;

-- =================================================================================================================
-- Section A: table, bounds, guard (as the owner) — 23
-- =================================================================================================================

-- A1 (1)
select ok(to_regclass('public.platform_settings') is not null, 'table public.platform_settings exists');

-- A2 (1): exact columns in order (spec M1 platform settings)
select is(
  pg_temp.q39($q$ select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod)
                                    || case when a.attnotnull then ' not null' else '' end, ', ' order by a.attnum)
                    from pg_attribute a
                   where a.attrelid = 'public.platform_settings'::regclass and a.attnum > 0 and not a.attisdropped $q$),
  'id:uuid not null, staff_poll_interval_ms:integer not null, tv_poll_interval_ms:integer not null, '
  'tv_served_linger_s:integer not null, updated_at:timestamp with time zone not null, updated_by:uuid',
  'platform_settings columns: id, staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s, updated_at, updated_by (types, NOT NULL)');

-- A3 (1): one row, the fixed id, the defaults, updated_by null (migration default)
select is(
  pg_temp.q39($q$ select format('rows=%s id=%s staff=%s tv=%s linger=%s by=%s',
                                count(*), string_agg(id::text, ','), max(staff_poll_interval_ms),
                                max(tv_poll_interval_ms), max(tv_served_linger_s),
                                coalesce(string_agg(updated_by::text, ','), 'null'))
                    from public.platform_settings $q$),
  'rows=1 id=00000000-0000-4000-8000-000000000001 staff=2000 tv=2000 linger=60 by=null',
  'one row: fixed id 00000000-0000-4000-8000-000000000001, defaults 2000 / 2000 / 60, updated_by null');

-- A4 (1): triggers: only private.platform_settings_guard, BEFORE INSERT/UPDATE/DELETE per row and BEFORE TRUNCATE
-- per statement (tgtype bits: ROW 1, BEFORE 2, INSERT 4, DELETE 8, UPDATE 16, TRUNCATE 32)
select is(
  pg_temp.q39($q$ select format('fns=%s row=%s stmt=%s',
                                string_agg(distinct t.tgfoid::regproc::text, ','),
                                bit_or(t.tgtype::int) filter (where t.tgtype::int & 1 = 1),
                                bit_or(t.tgtype::int) filter (where t.tgtype::int & 1 = 0))
                    from pg_trigger t
                   where t.tgrelid = 'public.platform_settings'::regclass and not t.tgisinternal $q$),
  'fns=private.platform_settings_guard row=31 stmt=34',
  'triggers on platform_settings: private.platform_settings_guard BEFORE INSERT OR UPDATE OR DELETE (row) + BEFORE TRUNCATE (statement)');

-- A5 (6): CHECK bounds refuse 999 / 30001 (both intervals) and −1 / 601 (linger) → 23514
select pg_temp.refused39(format('update public.platform_settings set %I = %s', c, v), '23514', null,
                         format('CHECK: %s = %s → 23514', c, v))
  from (values (1, 'staff_poll_interval_ms', 999), (2, 'staff_poll_interval_ms', 30001),
               (3, 'tv_poll_interval_ms', 999), (4, 'tv_poll_interval_ms', 30001),
               (5, 'tv_served_linger_s', -1), (6, 'tv_served_linger_s', 601)) as x(i, c, v)
 order by i;

-- A6 (6): the bounds themselves are accepted (as the owner; rolled back)
select pg_temp.lives39(format('update public.platform_settings set %I = %s', c, v),
                       format('CHECK: %s = %s accepted (owner, rolled back)', c, v))
  from (values (1, 'staff_poll_interval_ms', 1000), (2, 'staff_poll_interval_ms', 30000),
               (3, 'tv_poll_interval_ms', 1000), (4, 'tv_poll_interval_ms', 30000),
               (5, 'tv_served_linger_s', 0), (6, 'tv_served_linger_s', 600)) as x(i, c, v)
 order by i;

-- A7 (4): the guard, for the owner too
select pg_temp.refused39($q$ insert into public.platform_settings default values $q$, '42501',
  'platform_settings: single row, never deleted', 'guard: a second INSERT (owner) → 42501 single row, never deleted');
select pg_temp.refused39($q$ delete from public.platform_settings $q$, '42501',
  'platform_settings: single row, never deleted', 'guard: DELETE (owner) → 42501 single row, never deleted');
select pg_temp.refused39($q$ truncate public.platform_settings $q$, '42501',
  'platform_settings: single row, never deleted', 'guard: TRUNCATE (owner) → 42501 single row, never deleted');
select pg_temp.refused39($q$ update public.platform_settings set id = '00000000-0000-4000-8000-000000000002' $q$,
  '42501', null, 'guard: UPDATE of id (owner) → 42501');

-- A8 (2): the stored updated_at is older than this transaction; any UPDATE sets updated_at = now(), even a supplied one
select is(pg_temp.q39($q$ select (updated_at < now())::text from public.platform_settings $q$), 'true',
  'updated_at of the migrated row is before this transaction (so the next line is not vacuous)');
select is(
  pg_temp.qrb39($q$ with u as (update public.platform_settings
                                  set tv_served_linger_s = 61, updated_at = '2000-01-01T00:00:00Z'
                                returning updated_at)
                   select (updated_at = now())::text from u $q$),
  'true',
  'UPDATE sets updated_at = now() (a supplied value is overwritten; rolled back)');

-- A9 (1): RLS on; one policy, platform_settings_select, FOR SELECT TO authenticated
select is(
  pg_temp.q39($q$ select format('rls=%s policies=%s',
                                (select c.relrowsecurity from pg_class c where c.oid = 'public.platform_settings'::regclass),
                                (select string_agg(p.polname || ':' || p.polcmd::text || ':' ||
                                                   array_to_string(array(select r::regrole::text from unnest(p.polroles) r), '+'),
                                                   ',' order by p.polname)
                                   from pg_policy p where p.polrelid = 'public.platform_settings'::regclass)) $q$),
  'rls=t policies=platform_settings_select:r:authenticated',
  'RLS on; exactly one policy: platform_settings_select FOR SELECT TO authenticated');

-- =================================================================================================================
-- Section B: admin_set_platform_settings (as service_role) — 43
-- =================================================================================================================

-- B1 (4): (0) null actor / key / hash, malformed hash → invalid_request
select is(pg_temp.ps(null, pg_temp.k(1), pg_temp.h(1), 3000, 3000, 30), pg_temp.err('invalid_request'),
  '(0) null actor → invalid_request');
select is(pg_temp.ps(pg_temp.fx('PA'), null, pg_temp.h(1), 3000, 3000, 30), pg_temp.err('invalid_request'),
  '(0) null key → invalid_request');
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(1), null, 3000, 3000, 30), pg_temp.err('invalid_request'),
  '(0) null hash → invalid_request');
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(1), 'not-a-sha256-hash', 3000, 3000, 30), pg_temp.err('invalid_request'),
  '(0) malformed hash → invalid_request');
-- B2 (1)
select is(pg_temp.w39(), 'rows=1 staff=2000 tv=2000 linger=60 by=null audit=0 idem=0',
  'invalid_request: nothing written (row unchanged, 0 audit rows, 0 idempotency rows)');

-- B3 (6): (2) gate before (3) validation: CA, S, M → forbidden; PP (platform admin, PIN pending) and T (staff, PIN
-- pending) → pin_change_required; CA with out-of-bounds values → forbidden (the gate comes first)
select is(pg_temp.ps(pg_temp.fx('CA'), pg_temp.k(2), pg_temp.h(2), 3000, 3000, 30), pg_temp.err('forbidden'),
  '(2) CA (center admin) → forbidden');
select is(pg_temp.ps(pg_temp.fx('S'), pg_temp.k(3), pg_temp.h(3), 3000, 3000, 30), pg_temp.err('forbidden'),
  '(2) S (staff) → forbidden');
select is(pg_temp.ps(pg_temp.fx('M'), pg_temp.k(4), pg_temp.h(4), 3000, 3000, 30), pg_temp.err('forbidden'),
  '(2) M (member) → forbidden');
select is(pg_temp.ps(pg_temp.fx('PP'), pg_temp.k(5), pg_temp.h(5), 3000, 3000, 30), pg_temp.err('pin_change_required'),
  '(2) PP (platform admin with a pending PIN change) → pin_change_required');
select is(pg_temp.ps(pg_temp.fx('T'), pg_temp.k(6), pg_temp.h(6), 3000, 3000, 30), pg_temp.err('pin_change_required'),
  '(2) T (staff with a pending PIN change) → pin_change_required');
select is(pg_temp.ps(pg_temp.fx('CA'), pg_temp.k(7), pg_temp.h(7), 999, 3000, 30), pg_temp.err('forbidden'),
  '(2) before (3): CA with an out-of-bounds value → forbidden, not invalid_value');
-- B4 (1)
select is(pg_temp.w39(), 'rows=1 staff=2000 tv=2000 linger=60 by=null audit=0 idem=0',
  'forbidden / pin_change_required: nothing written');

-- B5 (9): (3) as PA, any null or out-of-bounds value → invalid_value
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(10 + i), pg_temp.h(10 + i), s, t, l), pg_temp.err('invalid_value'),
          format('(3) PA staff=%s tv=%s linger=%s → invalid_value', coalesce(s::text, 'null'),
                 coalesce(t::text, 'null'), coalesce(l::text, 'null')))
  from (values (1, 999, 2000, 60), (2, 30001, 2000, 60), (3, 2000, 999, 60), (4, 2000, 30001, 60),
               (5, 2000, 2000, -1), (6, 2000, 2000, 601),
               (7, null, 2000, 60), (8, 2000, null, 60), (9, 2000, 2000, null)) as x(i, s, t, l)
 order by i;
-- B6 (1)
select is(pg_temp.w39(), 'rows=1 staff=2000 tv=2000 linger=60 by=null audit=0 idem=0',
  'invalid_value: nothing written (not claimed, not stored)');

-- B7 (1): PA changes the values → {ok, noop:false, the 3 values}
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(30), pg_temp.h(30), 3000, 5000, 90),
          pg_temp.ok_resp(false, 3000, 5000, 90),
  'PA 3000 / 5000 / 90 → {ok:true, noop:false, staffPollIntervalMs:3000, tvPollIntervalMs:5000, tvServedLingerS:90}');
-- B8 (1)
select is(pg_temp.w39(), 'rows=1 staff=3000 tv=5000 linger=90 by=PA audit=1 idem=1',
  'stored: values 3000 / 5000 / 90, updated_by = PA; 1 audit row; 1 idempotency row');
-- B9 (1)
select is(pg_temp.q39($q$ select (updated_at = now())::text from public.platform_settings $q$), 'true',
  'updated_at = now() after the write');
-- B10 (2): the audit row (AC-21: exact fields and exact before/after)
select is(
  pg_temp.q39(format($q$ select format('n=%%s actor=%%s role=%%s object_type=%%s object_id=%%s center=%%s reason=%%s request=%%s',
                                       count(*), max(actor_id::text) = %L, max(actor_role), max(object_type),
                                       max(object_id::text), coalesce(max(center_id::text), 'null'),
                                       coalesce(max(reason), 'null'), max(request_id::text) = %L)
                       from public.audit_events where action = 'platform.settings_changed' $q$,
                     pg_temp.fx('PA')::text, pg_temp.k(30)::text)),
  'n=1 actor=t role=platform_admin object_type=platform_settings object_id=00000000-0000-4000-8000-000000000001 '
  'center=null reason=null request=t',
  'audit: 1 platform.settings_changed row: actor PA, actor_role platform_admin, object_type platform_settings, object_id = the fixed id, center_id null, reason null, request_id = the key');
select is(
  pg_temp.q39($q$ select format('before=%s after=%s', before, after)
                    from public.audit_events where action = 'platform.settings_changed' $q$),
  format('before=%s after=%s', pg_temp.vals(2000, 2000, 60), pg_temp.vals(3000, 5000, 90)),
  'audit before/after: exactly the 3 values (staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s), old and new');
-- B11 (1): the idempotency row stores the response under the action name and the hash
select is(
  pg_temp.q39(format($q$ select format('action=%%s hash=%%s response=%%s', action, request_hash = %L, response = %L::jsonb)
                          from public.idempotency_keys where actor_id = %L and key = %L $q$,
                     pg_temp.h(30), pg_temp.ok_resp(false, 3000, 5000, 90)::text, pg_temp.fx('PA'), pg_temp.k(30))),
  'action=platform.settings hash=t response=t',
  'idempotency row: action platform.settings, the request hash, the response stored');

-- B12 (2): (1) replay, same key + same hash → the identical response; nothing new written
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(30), pg_temp.h(30), 3000, 5000, 90),
          pg_temp.ok_resp(false, 3000, 5000, 90),
  '(1) replay (same key, same hash) → the identical response');
select is(pg_temp.w39(), 'rows=1 staff=3000 tv=5000 linger=90 by=PA audit=1 idem=1',
  'replay: nothing new written (still 1 audit row)');

-- B13 (2): same key + another hash (another body) → idempotency_conflict; nothing written
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(30), pg_temp.h(31), 4000, 5000, 90),
          pg_temp.err('idempotency_conflict'),
  'same key, other hash → idempotency_conflict');
select is(pg_temp.w39(), 'rows=1 staff=3000 tv=5000 linger=90 by=PA audit=1 idem=1',
  'idempotency_conflict: nothing written');

-- B14 (4): identical values (PA2, new key) → noop:true, no audit row, row untouched (updated_by stays PA), the
-- response is stored and replays identically
select is(pg_temp.ps(pg_temp.fx('PA2'), pg_temp.k(40), pg_temp.h(40), 3000, 5000, 90),
          pg_temp.ok_resp(true, 3000, 5000, 90),
  'identical values → {ok:true, noop:true, the 3 values}');
select is(pg_temp.w39(), 'rows=1 staff=3000 tv=5000 linger=90 by=PA audit=1 idem=2',
  'noop: row untouched (updated_by still PA), 0 audit rows, the response stored (idempotency row)');
select is(
  pg_temp.q39(format($q$ select (response = %L::jsonb)::text from public.idempotency_keys where actor_id = %L and key = %L $q$,
                     pg_temp.ok_resp(true, 3000, 5000, 90)::text, pg_temp.fx('PA2'), pg_temp.k(40))),
  'true',
  'noop: stored response = the noop response');
select is(pg_temp.ps(pg_temp.fx('PA2'), pg_temp.k(40), pg_temp.h(40), 3000, 5000, 90),
          pg_temp.ok_resp(true, 3000, 5000, 90),
  'noop replay (same key, same hash) → the identical response');

-- B15 (4): the bounds are accepted through the function; each change is one audit row with the right before/after
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(50), pg_temp.h(50), 1000, 30000, 0),
          pg_temp.ok_resp(false, 1000, 30000, 0),
  'PA 1000 / 30000 / 0 (bounds) → ok, noop:false');
select is(pg_temp.ps(pg_temp.fx('PA'), pg_temp.k(51), pg_temp.h(51), 30000, 1000, 600),
          pg_temp.ok_resp(false, 30000, 1000, 600),
  'PA 30000 / 1000 / 600 (bounds) → ok, noop:false');
select is(pg_temp.w39(), 'rows=1 staff=30000 tv=1000 linger=600 by=PA audit=3 idem=4',
  'stored 30000 / 1000 / 600; 3 audit rows in all');
select is(
  pg_temp.q39(format($q$ select format('before=%%s after=%%s', before, after) from public.audit_events
                          where action = 'platform.settings_changed' and request_id = %L $q$, pg_temp.k(51))),
  format('before=%s after=%s', pg_temp.vals(1000, 30000, 0), pg_temp.vals(30000, 1000, 600)),
  'audit before = the row the call locked (1000 / 30000 / 0), after = the new values');

-- B16 (3): PA2 restores the defaults (H-6): ok, updated_by PA2, 4 audit rows
select is(pg_temp.ps(pg_temp.fx('PA2'), pg_temp.k(60), pg_temp.h(60), 2000, 2000, 60),
          pg_temp.ok_resp(false, 2000, 2000, 60),
  'PA2 2000 / 2000 / 60 → ok, noop:false');
select is(pg_temp.w39(), 'rows=1 staff=2000 tv=2000 linger=60 by=PA2 audit=4 idem=5',
  'defaults restored, updated_by = PA2; 4 audit rows (one per non-noop call)');
select is(
  pg_temp.q39($q$ select format('rows=%s actor_roles=%s centers_null=%s reasons_null=%s keysets=%s',
                                count(*), string_agg(distinct a.actor_role, ','), bool_and(a.center_id is null),
                                bool_and(a.reason is null), string_agg(distinct kb.ks || '|' || ka.ks, ';'))
                    from public.audit_events a
                    left join lateral (select string_agg(k, ',' order by k collate "C") as ks
                                         from jsonb_object_keys(a.before) k) kb on true
                    left join lateral (select string_agg(k, ',' order by k collate "C") as ks
                                         from jsonb_object_keys(a.after) k) ka on true
                   where a.action = 'platform.settings_changed' $q$),
  'rows=4 actor_roles=platform_admin centers_null=t reasons_null=t '
  'keysets=staff_poll_interval_ms,tv_poll_interval_ms,tv_served_linger_s|staff_poll_interval_ms,tv_poll_interval_ms,tv_served_linger_s',
  'AC-21: every platform.settings_changed row: actor_role platform_admin, center_id null, reason null, before/after key sets exactly the 3 values');

select * from finish();
rollback;
