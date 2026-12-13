-- 02 step 5 (M2): audit_events append-only + content checks, idempotency_keys checks and grants.
-- AC-18 (append-only), AC-19 (no PIN or personal data), AC-20 DB side (unique (actor_id, request_id)),
-- AC-23 (no client access to audit_events / idempotency_keys), A-2 (no client sequence privileges, D-14).
-- Constraint cases insert as the migration owner (postgres): functions insert as definer owner, and no
-- sequence grant is assumed for service_role. Test data only: +91 90000 007xx numbers (docs/test-data.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(72);

-- fixture: one audit row (owner insert) that the append-only cases try to change
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, after, request_id) values
  ('00000000-0000-4000-8000-000000000701', 'platform_admin', 'center.deactivated', 'center',
   '00000000-0000-4000-8000-0000000c0701', '00000000-0000-4000-8000-0000000c0701', 'E2E fixture reason',
   '{"is_active": false}', '00000000-0000-4000-8000-0000000e0701');

-- RLS on both tables (spec M2). Policies: idempotency_keys has none; audit_events has exactly the 07-M3 read policy
-- (07 spec Test strategy §9 #2, ruled by the owner 12 Dec 11:32: was "both have no policies"; still exact).
select ok((select relrowsecurity from pg_class where oid = 'public.audit_events'::regclass), 'RLS enabled on audit_events');
select ok((select relrowsecurity from pg_class where oid = 'public.idempotency_keys'::regclass), 'RLS enabled on idempotency_keys');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'idempotency_keys'),
  0, 'idempotency_keys has no policies');
select policies_are('public', 'audit_events', array['audit_events_select_admin'],
  'audit_events policies = exactly {audit_events_select_admin} (07-M3, D-64)');

-- AC-18 / AC-23: anon and authenticated: every op on audit_events → 42501 (no grant)
set local role anon;
select throws_ok($$ select * from public.audit_events $$, '42501', null, 'anon SELECT on audit_events → 42501');
select throws_ok($$ insert into public.audit_events (actor_role, action, object_type, object_id) values ('system', 'center.created', 'center', gen_random_uuid()) $$,
  '42501', null, 'anon INSERT on audit_events → 42501');
select throws_ok($$ update public.audit_events set reason = 'changed reason' $$, '42501', null, 'anon UPDATE on audit_events → 42501');
select throws_ok($$ delete from public.audit_events $$, '42501', null, 'anon DELETE on audit_events → 42501');
select throws_ok($$ truncate public.audit_events $$, '42501', null, 'anon TRUNCATE on audit_events → 42501');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000701","role":"authenticated"}', true);
select throws_ok($$ select * from public.audit_events $$, '42501', null, 'authenticated SELECT on audit_events → 42501');
select throws_ok($$ insert into public.audit_events (actor_role, action, object_type, object_id) values ('system', 'center.created', 'center', gen_random_uuid()) $$,
  '42501', null, 'authenticated INSERT on audit_events → 42501');
select throws_ok($$ update public.audit_events set reason = 'changed reason' $$, '42501', null, 'authenticated UPDATE on audit_events → 42501');
select throws_ok($$ delete from public.audit_events $$, '42501', null, 'authenticated DELETE on audit_events → 42501');
select throws_ok($$ truncate public.audit_events $$, '42501', null, 'authenticated TRUNCATE on audit_events → 42501');
reset role;

-- AC-18: service_role holds no UPDATE / DELETE / TRUNCATE (permission error, not the trigger)
set local role service_role;
select throws_ok($$ update public.audit_events set reason = 'changed reason' $$,
  '42501', 'permission denied for table audit_events', 'service_role UPDATE on audit_events → 42501 (no grant)');
select throws_ok($$ delete from public.audit_events $$,
  '42501', 'permission denied for table audit_events', 'service_role DELETE on audit_events → 42501 (no grant)');
select throws_ok($$ truncate public.audit_events $$,
  '42501', 'permission denied for table audit_events', 'service_role TRUNCATE on audit_events → 42501 (no grant)');
reset role;

-- AC-18: the owner is blocked by the triggers
select throws_ok($$ update public.audit_events set reason = 'changed reason' where actor_id = '00000000-0000-4000-8000-000000000701' $$,
  '42501', 'audit_events is append-only', 'owner UPDATE on audit_events → 42501 append-only (trigger)');
select throws_ok($$ delete from public.audit_events where actor_id = '00000000-0000-4000-8000-000000000701' $$,
  '42501', 'audit_events is append-only', 'owner DELETE on audit_events → 42501 append-only (trigger)');
select throws_ok($$ truncate public.audit_events $$,
  '42501', 'audit_events is append-only', 'owner TRUNCATE on audit_events → 42501 append-only (trigger)');
select is((select count(*)::int from public.audit_events
            where actor_id = '00000000-0000-4000-8000-000000000701' and reason = 'E2E fixture reason'),
  1, 'fixture audit row unchanged after denied UPDATE/DELETE/TRUNCATE');

-- AC-19: each banned top-level key, in before and in after → 23514 (audit_no_secret_keys); 16 cases
select throws_ok(
  format($$ insert into public.audit_events (actor_role, action, object_type, object_id, %I)
            values ('system', 'center.created', 'center', gen_random_uuid(), jsonb_build_object(%L, 'x')) $$, col, k),
  '23514', 'new row for relation "audit_events" violates check constraint "audit_no_secret_keys"',
  format('banned key %s in %s → 23514', k, col))
from unnest(array['before', 'after']) as c(col)
cross join unnest(array['pin', 'pin_hash', 'temp_pin', 'new_pin', 'current_pin', 'phone', 'phone_e164', 'display_name']) as b(k);

-- AC-19: a +91 mobile number nested anywhere → 23514 (audit_no_phone_or_hash)
select throws_ok(
  $$ insert into public.audit_events (actor_role, action, object_type, object_id, after)
     values ('system', 'center.created', 'center', gen_random_uuid(), '{"target": {"contact": "+919000000702"}}') $$,
  '23514', 'new row for relation "audit_events" violates check constraint "audit_no_phone_or_hash"',
  'nested +91 mobile number in after (object) → 23514');
select throws_ok(
  $$ insert into public.audit_events (actor_role, action, object_type, object_id, before)
     values ('system', 'center.created', 'center', gen_random_uuid(), '{"items": [{"note": "call +919000000703"}]}') $$,
  '23514', 'new row for relation "audit_events" violates check constraint "audit_no_phone_or_hash"',
  'nested +91 mobile number in before (array) → 23514');

-- AC-19: a bcrypt hash string anywhere → 23514 (audit_no_phone_or_hash)
select throws_ok(
  format($$ insert into public.audit_events (actor_role, action, object_type, object_id, %I)
            values ('system', 'center.created', 'center', gen_random_uuid(), jsonb_build_object('h', %L)) $$, col, h),
  '23514', 'new row for relation "audit_events" violates check constraint "audit_no_phone_or_hash"',
  format('bcrypt-shaped %s string in %s → 23514', left(h, 4), col))
from (values
  ('before', '$2b$08$e2eTestOnlyNotARealHashValue000000000000000000000000'),
  ('after',  '$2b$08$e2eTestOnlyNotARealHashValue000000000000000000000000'),
  ('after',  '$2a$10$e2eTestOnlyNotARealHashValue000000000000000000000000'),
  ('after',  '$2y$10$e2eTestOnlyNotARealHashValue000000000000000000000000')
) as t(col, h);

-- clean row inserts as owner
select lives_ok(
  $$ insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, before, after)
     values ('00000000-0000-4000-8000-000000000702', 'center_admin', 'role.added', 'role_assignment', gen_random_uuid(),
             '00000000-0000-4000-8000-0000000c0701', '{"role": null}', '{"role": "staff", "center_id": "00000000-0000-4000-8000-0000000c0701"}') $$,
  'clean audit row inserts as owner');

-- AC-20: (actor_id, request_id) unique; null request_id is not constrained
select throws_ok(
  $$ insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, request_id)
     values ('00000000-0000-4000-8000-000000000701', 'platform_admin', 'center.created', 'center', gen_random_uuid(),
             '00000000-0000-4000-8000-0000000e0701') $$,
  '23505', 'duplicate key value violates unique constraint "audit_events_request_once"',
  'duplicate (actor_id, request_id) → 23505');
select lives_ok(
  $$ insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, request_id)
     values ('00000000-0000-4000-8000-000000000703', 'system', 'center.created', 'center', gen_random_uuid(), null) $$,
  'null request_id: first row inserts');
select lives_ok(
  $$ insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, request_id)
     values ('00000000-0000-4000-8000-000000000703', 'system', 'center.created', 'center', gen_random_uuid(), null) $$,
  'null request_id: second row for the same actor inserts');

-- audit_reason_required: these actions need a reason → 23514 without one (fixture shows center.deactivated with a reason inserts)
select throws_ok(
  format($$ insert into public.audit_events (actor_role, action, object_type, object_id) values ('platform_admin', %L, 'center', gen_random_uuid()) $$, a),
  '23514', 'new row for relation "audit_events" violates check constraint "audit_reason_required"',
  format('%s without reason → 23514', a))
from unnest(array['center.deactivated', 'center.reactivated', 'role.removed', 'account.pin_reset']) as r(a);

-- A-2 (D-14): client roles hold no privilege on the identity sequence
select ok(not has_sequence_privilege(r, 'public.audit_events_id_seq', p),
  format('%s holds no %s on audit_events_id_seq', r, p))
from unnest(array['anon', 'authenticated']) as x(r)
cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) as y(p);

-- idempotency_keys.request_hash: exactly 64 lowercase hex
select throws_ok(
  format($$ insert into public.idempotency_keys (actor_id, key, action, request_hash) values (gen_random_uuid(), gen_random_uuid(), 'center.create', %L) $$, h),
  '23514', null, format('request_hash %s → 23514', d))
from (values
  (upper(repeat('ab', 32)), 'uppercase hex'),
  (repeat('a', 63), '63 chars'),
  (repeat('a', 65), '65 chars'),
  (repeat('a', 63) || 'g', 'non-hex char')
) as t(h, d);
select lives_ok(
  $$ insert into public.idempotency_keys (actor_id, key, action, request_hash)
     values (gen_random_uuid(), gen_random_uuid(), 'center.create', encode(sha256('e2e-0007'::bytea), 'hex')) $$,
  'request_hash of 64 lowercase hex inserts');

-- AC-23: anon and authenticated: every op on idempotency_keys → 42501
set local role anon;
select throws_ok($$ select * from public.idempotency_keys $$, '42501', null, 'anon SELECT on idempotency_keys → 42501');
select throws_ok($$ insert into public.idempotency_keys (actor_id, key, action, request_hash) values (gen_random_uuid(), gen_random_uuid(), 'center.create', repeat('a', 64)) $$,
  '42501', null, 'anon INSERT on idempotency_keys → 42501');
select throws_ok($$ update public.idempotency_keys set response = '{}' $$, '42501', null, 'anon UPDATE on idempotency_keys → 42501');
select throws_ok($$ delete from public.idempotency_keys $$, '42501', null, 'anon DELETE on idempotency_keys → 42501');
select throws_ok($$ truncate public.idempotency_keys $$, '42501', null, 'anon TRUNCATE on idempotency_keys → 42501');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000701","role":"authenticated"}', true);
select throws_ok($$ select * from public.idempotency_keys $$, '42501', null, 'authenticated SELECT on idempotency_keys → 42501');
select throws_ok($$ insert into public.idempotency_keys (actor_id, key, action, request_hash) values (gen_random_uuid(), gen_random_uuid(), 'center.create', repeat('a', 64)) $$,
  '42501', null, 'authenticated INSERT on idempotency_keys → 42501');
select throws_ok($$ update public.idempotency_keys set response = '{}' $$, '42501', null, 'authenticated UPDATE on idempotency_keys → 42501');
select throws_ok($$ delete from public.idempotency_keys $$, '42501', null, 'authenticated DELETE on idempotency_keys → 42501');
select throws_ok($$ truncate public.idempotency_keys $$, '42501', null, 'authenticated TRUNCATE on idempotency_keys → 42501');
reset role;

select * from finish();
rollback;
