-- 03 step A5 (M2 part 1): member functions. Section "memberships" (this step); A6 appends the ledger section.
-- Spec: Data model → M2 functions (admin_check_member, admin_create_or_attach_member, admin_update_member_name,
-- admin_set_membership_status; shared step (3) for membership-addressed writes), 02 order (0)–(7) and A-11
-- stored / not-stored codes, D-22 (authZ + mutation + exactly one audit row + idempotency in one transaction),
-- D-23 (no name / phone / PIN in audit rows), D-41 (no writes to one's own membership), D-42 (consent record).
-- ACs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-16, AC-17, AC-18, AC-19 (write side).
--
-- Calls run as service_role with service-role claims (as console-admin will), so a function that reads
-- auth.uid() instead of p_actor fails here. Business errors must RETURN {"ok":false,"code":…}; pg_temp.call turns
-- an unexpected raise into {"raised": sqlstate, …} so the case reports not ok instead of aborting. A missing
-- function (42883) still aborts the file: the expected red before A5's build is
--   function public.admin_check_member(uuid, uuid) does not exist
-- (the first call is the admin_check_member matrix).
--
-- Stored vs not stored (A-11, spec M2 table): codes decided before idem_claim (gate, invalid_*, consent_required,
-- reason_required, shared step (3): not_found / forbidden / center_inactive / own membership) write nothing at all,
-- idempotency row included; codes decided after the claim (already_member, new-account invalid_request, no_change)
-- leave exactly one idempotency row and nothing else.
--
-- Signatures (spec M2; every write starts with p_actor uuid, p_request_id uuid, p_request_hash text):
--   admin_check_member(p_actor uuid, p_center_id uuid) returns text ('ok' or a code)
--   admin_create_or_attach_member(p_actor, p_request_id, p_request_hash, p_center_id uuid, p_phone_e164 text,
--       p_display_name text, p_consent boolean, p_notice_version text, p_new_user_id uuid, p_temp_pin_hash text)
--       returns jsonb
--   admin_update_member_name(p_actor, p_request_id, p_request_hash, p_membership_id uuid, p_display_name text)
--       returns jsonb
--   admin_set_membership_status(p_actor, p_request_id, p_request_hash, p_membership_id uuid,
--       p_status public.membership_status, p_reason text) returns jsonb
--
-- Fixtures: test-utils/isolation_prelude_03.psql (personas M, MAB, M2, S, SM, CA, CB, PA, T, MC, CC; centers A, B
-- active, C inactive; +91 90000 030xx) plus CP (center_admin@A with a pending PIN, 03012) and two own memberships
-- for AC-18 (CA@A active, PA@A paused). New accounts created through the functions use the member pool
-- +91 90000 619nn (D-38 pool 6xxxx–9xxxx); p_new_user_id stands for the GoTrue user console-admin creates first,
-- so auth.users rows (no profile) are pre-created for them. Everything is rolled back; no fixture wallet is used.
-- Keys: 1xx create matrix, 2xx create cases, 3xx rename, 4xx status, 5xx own membership, 6xx rollback.
begin;
create extension if not exists pgtap with schema extensions;
select plan(299);

\ir test-utils/isolation_prelude_03.psql

-- extra personas and own memberships ----------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000003012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3012@users.wellnesspass.invalid', '919000003012');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000003012', 'E2E Iso3 Pending Admin', '+919000003012');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000003012', 'x', true);
insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-00000000a307', '00000000-0000-4000-8000-000000003012', 'center_admin', '00000000-0000-4000-8000-0000000c3001', '00000000-0000-4000-8000-000000003008');
-- AC-18: CA holds a membership at A (active), PA holds one at A (paused)
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
   consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
values
  ('00000000-0000-4000-8000-00000000d308', '00000000-0000-4000-8000-000000003006', '00000000-0000-4000-8000-0000000c3001', '+919000003006', 'E2E Iso3 Admin A Own',    'active', null,  now(), '00000000-0000-4000-8000-000000003008', 'platform_admin', 'r1-draft', '00000000-0000-4000-8000-000000003008'),
  ('00000000-0000-4000-8000-00000000d309', '00000000-0000-4000-8000-000000003008', '00000000-0000-4000-8000-0000000c3001', '+919000003008', 'E2E Iso3 Platform Own',   'paused', now(), now(), '00000000-0000-4000-8000-000000003006', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003006');
insert into pg_temp.iso_fx (label, id) values
  ('CP',     '00000000-0000-4000-8000-000000003012'),
  ('m:CA@A', '00000000-0000-4000-8000-00000000d308'),
  ('m:PA@A', '00000000-0000-4000-8000-00000000d309');

-- helpers ----------------------------------------------------------------------------------------------------
-- request key n → fixed uuid; request hash n → 64 lowercase hex (sha256), as console-admin sends
create function pg_temp.k(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-00001900' || lpad(p_n::text, 4, '0'))::uuid $$;
create function pg_temp.h(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t19-request-' || p_n, 'UTF8')), 'hex') $$;
-- new account n → pre-created GoTrue user id, member-pool phone +91 90000 619nn
create function pg_temp.u(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000619' || lpad(p_n::text, 2, '0'))::uuid $$;
create function pg_temp.ph(p_n int) returns text language sql immutable as $$
  select '+9190000619' || lpad(p_n::text, 2, '0') $$;
-- bcrypt-shaped test value for the spec regex ^\$2[aby]\$[0-9]{2}\$.{53}$ (not a hash of any PIN)
create function pg_temp.bh(p_cost text) returns text language sql immutable as $$
  select '$2b$' || p_cost || '$' || rpad('E2EtestOnlyNotARealBcryptHash', 53, 'x') $$;
-- center / membership label → uuid; 'NULL' → null, 'UNKNOWN' → an id nothing has
create function pg_temp.c(p_label text) returns uuid language sql stable as $$
  select case p_label when 'NULL' then null::uuid when 'UNKNOWN' then '00000000-0000-4000-8000-0000000cdead'::uuid
                      else pg_temp.fx(p_label) end $$;
create function pg_temp.mid(p_label text) returns uuid language sql stable as $$
  select case p_label when 'NULL' then null::uuid when 'UNKNOWN' then '00000000-0000-4000-8000-00000000dead'::uuid
                      else pg_temp.fx(p_label) end $$;
create function pg_temp.e(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;

insert into auth.users (id, instance_id, aud, role, email, phone)
select pg_temp.u(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'u-619' || lpad(n::text, 2, '0') || '@users.wellnesspass.invalid', ltrim(pg_temp.ph(n), '+')
  from generate_series(1, 60) n;

-- run one statement returning a single jsonb as service_role; unexpected raise → {"raised": …}
create function pg_temp.call(p_sql text) returns jsonb language plpgsql as $$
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
  return r;
end $$;

create function pg_temp.q_check(p_actor uuid, p_center uuid) returns text language sql as $$
  select format('select to_jsonb(public.admin_check_member(%L::uuid, %L::uuid))', p_actor, p_center) $$;
create function pg_temp.q_coa(p_actor uuid, p_key uuid, p_hash text, p_center uuid, p_phone text, p_name text,
                              p_consent boolean, p_version text, p_new uuid, p_pin text) returns text language sql as $$
  select format('select public.admin_create_or_attach_member(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, '
                '%L::text, %L::boolean, %L::text, %L::uuid, %L::text)',
                p_actor, p_key, p_hash, p_center, p_phone, p_name, p_consent, p_version, p_new, p_pin) $$;
-- the usual create call: consent true, notice version r1-draft, bcrypt-shaped hash
create function pg_temp.q_new(p_actor text, p_key int, p_center uuid, p_phone text, p_name text, p_new uuid)
returns text language sql as $$
  select pg_temp.q_coa(pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_key), p_center, p_phone, p_name,
                       true, 'r1-draft', p_new, pg_temp.bh('08')) $$;
create function pg_temp.q_name(p_actor uuid, p_key uuid, p_hash text, p_membership uuid, p_name text)
returns text language sql as $$
  select format('select public.admin_update_member_name(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                p_actor, p_key, p_hash, p_membership, p_name) $$;
create function pg_temp.q_status(p_actor uuid, p_key uuid, p_hash text, p_membership uuid, p_status text,
                                 p_reason text) returns text language sql as $$
  select format('select public.admin_set_membership_status(%L::uuid, %L::uuid, %L::text, %L::uuid, '
                '%L::public.membership_status, %L::text)',
                p_actor, p_key, p_hash, p_membership, p_status, p_reason) $$;

-- fingerprint of everything these functions may write (idempotency_keys optional)
create function pg_temp.state(p_idem boolean) returns text language sql as $$
  select concat_ws(' | ',
    'profiles ' || (select count(*) || ' ' || md5(coalesce(string_agg(p::text, ',' order by p.id), '')) from public.profiles p),
    'pins ' || (select count(*) || ' ' || md5(coalesce(string_agg(a::text, ',' order by a.user_id), '')) from public.auth_pins a),
    'memberships ' || (select count(*) || ' ' || md5(coalesce(string_agg(m::text, ',' order by m.id), ''))
                         from public.center_memberships m),
    'status_changes ' || (select count(*) from public.membership_status_changes),
    'ledger ' || (select count(*) from public.credit_ledger),
    'audit ' || (select count(*) from public.audit_events),
    case when p_idem then 'idem ' || (select count(*) from public.idempotency_keys) end) $$;
create function pg_temp.counts() returns jsonb language sql as $$
  select jsonb_build_object('profiles', (select count(*) from public.profiles),
                            'pins', (select count(*) from public.auth_pins),
                            'memberships', (select count(*) from public.center_memberships),
                            'status_changes', (select count(*) from public.membership_status_changes),
                            'ledger', (select count(*) from public.credit_ledger),
                            'audit', (select count(*) from public.audit_events),
                            'idem', (select count(*) from public.idempotency_keys)) $$;
create function pg_temp.delta(p_a jsonb, p_b jsonb) returns jsonb language sql immutable as $$
  select jsonb_object_agg(k, (p_b ->> k)::bigint - (p_a ->> k)::bigint) from jsonb_object_keys(p_a) k $$;
create function pg_temp.dz(p_changes jsonb) returns jsonb language sql immutable as $$
  select '{"profiles": 0, "pins": 0, "memberships": 0, "status_changes": 0, "ledger": 0, "audit": 0, "idem": 0}'::jsonb
         || p_changes $$;

-- not stored: 2 TAP lines, exact body, then nothing written (idempotency row included)
create function pg_temp.refused(p_desc text, p_sql text, p_body jsonb) returns setof text language plpgsql as $$
declare s0 text; r jsonb;
begin
  s0 := pg_temp.state(true);
  r := pg_temp.call(p_sql);
  return next is(r, p_body, p_desc || ' → ' || coalesce(p_body ->> 'code', p_body::text));
  return next is(pg_temp.state(true), s0,
                 p_desc || ': writes nothing (no profiles, pins, memberships, status changes, ledger, audit or idempotency rows)');
end $$;
-- stored after the claim: 2 TAP lines, exact body, then only one idempotency row (all other rows byte-identical)
create function pg_temp.stored(p_desc text, p_sql text, p_body jsonb) returns setof text language plpgsql as $$
declare s0 text; c0 jsonb; r jsonb;
begin
  s0 := pg_temp.state(false);
  c0 := pg_temp.counts();
  r := pg_temp.call(p_sql);
  return next is(r, p_body, p_desc || ' → ' || coalesce(p_body ->> 'code', p_body::text));
  return next ok(pg_temp.state(false) = s0 and pg_temp.delta(c0, pg_temp.counts()) = pg_temp.dz('{"idem": 1}'),
                 p_desc || ': stored (1 idempotency row), nothing else written');
end $$;
-- replay of an earlier key: 2 TAP lines, the earlier body, then nothing written at all
create function pg_temp.replayed(p_desc text, p_sql text, p_body jsonb) returns setof text language plpgsql as $$
declare s0 text; r jsonb;
begin
  s0 := pg_temp.state(true);
  r := pg_temp.call(p_sql);
  return next is(r, p_body, p_desc || ': identical body');
  return next is(pg_temp.state(true), s0, p_desc || ': writes nothing');
end $$;

create temp table t19_r (label text primary key, r jsonb);
create temp table t19_audit0 as select coalesce(max(id), 0) as max_id, count(*) as n from public.audit_events;

-- ============================================================================================================
-- AC-5 / AC-19: actor × center. Each row runs admin_check_member, then admin_create_or_attach_member for a new
-- pool phone; both must give `expected` ('ok' = success). Every refusal here is decided before the claim.
-- CA = center_admin@A; CC = center_admin only of inactive C (its role grants nothing); CP = center_admin@A with a
-- pending PIN; T = member with a pending PIN; S staff, SM staff + member, M member.
create temp table t19_cm (n int primary key, actor text, center text, expected text);
insert into pg_temp.t19_cm (n, actor, center, expected) values
  ( 1, 'CA', 'A',       'ok'),
  ( 2, 'CA', 'B',       'forbidden'),
  ( 3, 'CA', 'C',       'forbidden'),
  ( 4, 'CA', 'UNKNOWN', 'forbidden'),
  ( 5, 'CC', 'C',       'forbidden'),
  ( 6, 'CC', 'A',       'forbidden'),
  ( 7, 'PA', 'A',       'ok'),
  ( 8, 'PA', 'B',       'ok'),
  ( 9, 'PA', 'C',       'center_inactive'),
  (10, 'PA', 'UNKNOWN', 'not_found'),
  (11, 'S',  'A',       'forbidden'),
  (12, 'SM', 'A',       'forbidden'),
  (13, 'M',  'A',       'forbidden'),
  (14, 'T',  'A',       'pin_change_required'),
  (15, 'CP', 'A',       'pin_change_required'),
  (16, 'PA', 'NULL',    'invalid_request'),
  (17, 'CB', 'B',       'ok'),
  (18, 'CB', 'A',       'forbidden');
create temp table t19_cm_result (n int primary key, check_code text, mutation_code text);

create function pg_temp.run_check_matrix() returns setof text language plpgsql as $$
declare m record; r jsonb;
begin
  for m in select * from pg_temp.t19_cm order by n loop
    r := pg_temp.call(pg_temp.q_check(pg_temp.fx(m.actor), pg_temp.c(m.center)));
    insert into pg_temp.t19_cm_result (n, check_code) values (m.n, r #>> '{}');
    return next is(r #>> '{}', m.expected,
      format('AC-5/19 admin_check_member #%s: %s at %s → %s', m.n, m.actor, m.center, m.expected));
  end loop;
end $$;

create function pg_temp.run_create_matrix() returns setof text language plpgsql as $$
declare m record; r jsonb; c0 jsonb; s0 text; v_desc text;
begin
  for m in select * from pg_temp.t19_cm order by n loop
    v_desc := format('AC-5/19 create_or_attach_member #%s: %s at %s (new phone)', m.n, m.actor, m.center);
    c0 := pg_temp.counts();
    s0 := pg_temp.state(true);
    r := pg_temp.call(pg_temp.q_new(m.actor, 100 + m.n, pg_temp.c(m.center), pg_temp.ph(m.n),
                                    'E2E Tmp Member 619' || lpad(m.n::text, 2, '0'), pg_temp.u(m.n)));
    insert into pg_temp.t19_r (label, r) values ('cm' || m.n, r);
    update pg_temp.t19_cm_result
       set mutation_code = case when r ->> 'ok' = 'true' then 'ok' else r ->> 'code' end
     where n = m.n;
    if m.expected = 'ok' then
      return next is(r - 'membershipId', jsonb_build_object('ok', true, 'userId', pg_temp.u(m.n), 'existingAccount', false),
                     v_desc || ' → {ok:true, userId = p_new_user_id, membershipId, existingAccount:false}');
      return next is(pg_temp.delta(c0, pg_temp.counts()),
                     pg_temp.dz('{"profiles": 1, "pins": 1, "memberships": 1, "audit": 1, "idem": 1}'),
                     v_desc || ': writes 1 profile, 1 auth_pins row, 1 membership, 1 audit row, 1 idempotency row');
    else
      return next is(r, pg_temp.e(m.expected), v_desc || ' → ' || m.expected);
      return next is(pg_temp.state(true), s0, v_desc || ': writes nothing (no profile, pin, membership, audit or idempotency row)');
    end if;
  end loop;
end $$;

-- admin_check_member (18 + 3) ---------------------------------------------------------------------------------
create temp table t19_s0 as select pg_temp.state(true) as s;
select * from pg_temp.run_check_matrix();
select is(pg_temp.call(pg_temp.q_check(null, pg_temp.fx('A'))) #>> '{}', 'invalid_request',
  'AC-5 admin_check_member: null actor → invalid_request');
select is(pg_temp.call(pg_temp.q_check(pg_temp.fx('CA'), null)) #>> '{}', 'invalid_request',
  'AC-5 admin_check_member: CA with null center → invalid_request');
select is(pg_temp.state(true), (select s from pg_temp.t19_s0),
  'admin_check_member is read-only: the whole check matrix wrote nothing');

-- admin_create_or_attach_member matrix (36 + 3) ---------------------------------------------------------------
select * from pg_temp.run_create_matrix();
select is_empty($$
  select format('#%s check=%s mutation=%s', n, check_code, mutation_code) from pg_temp.t19_cm_result
   where check_code is distinct from mutation_code order by n
$$, 'AC-5: admin_check_member returns the mutation''s code for every actor × center row (mismatches listed)');
select * from pg_temp.refused('AC-5 create_or_attach_member: null actor',
  pg_temp.q_coa(null, pg_temp.k(119), pg_temp.h(119), pg_temp.fx('A'), pg_temp.ph(19), 'E2E Tmp Member 61919',
                true, 'r1-draft', pg_temp.u(19), pg_temp.bh('08')),
  pg_temp.e('invalid_request'));

-- AC-1 create: rows, consent, audit (11) -----------------------------------------------------------------------
create temp table t19_m1 as
  select m.* from public.center_memberships m where m.user_id = '00000000-0000-4000-8000-000000061901';
select is((select r ->> 'membershipId' from pg_temp.t19_r where label = 'cm1'),
  (select id::text from pg_temp.t19_m1), 'AC-1: response membershipId = the new membership (CA at A)');
select is((select jsonb_build_object('name', display_name, 'phone', phone_e164) from public.profiles where id = pg_temp.u(1)),
  jsonb_build_object('name', 'E2E Tmp Member 61901', 'phone', pg_temp.ph(1)),
  'AC-1: profiles row for the new account: id = p_new_user_id, the typed name, the phone');
select is((select jsonb_build_object('hash', pin_hash, 'must_change_pin', must_change_pin) from public.auth_pins where user_id = pg_temp.u(1)),
  jsonb_build_object('hash', pg_temp.bh('08'), 'must_change_pin', true),
  'AC-1: auth_pins row holds the temporary hash with must_change_pin = true');
select is((select jsonb_build_object('user_id', user_id, 'center_id', center_id, 'phone_e164', phone_e164,
                                     'display_name', display_name, 'status', status, 'status_changed_at', status_changed_at,
                                     'consent_at_now', consent_confirmed_at = now(), 'consent_by', consent_confirmed_by,
                                     'consent_role', consent_actor_role, 'notice', consent_notice_version, 'created_by', created_by)
             from pg_temp.t19_m1),
  jsonb_build_object('user_id', pg_temp.u(1), 'center_id', pg_temp.fx('A'), 'phone_e164', pg_temp.ph(1),
                     'display_name', 'E2E Tmp Member 61901', 'status', 'active', 'status_changed_at', null,
                     'consent_at_now', true, 'consent_by', pg_temp.fx('CA'), 'consent_role', 'center_admin',
                     'notice', 'r1-draft', 'created_by', pg_temp.fx('CA')),
  'AC-1 / D-42: membership active, display name = typed name, phone, consent now()/actor/role center_admin/r1-draft, created_by');
select is((select count(*)::int from public.audit_events where object_id = (select id from pg_temp.t19_m1)), 1,
  'AC-1 / AC-17: exactly 1 audit row for the new membership');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a where a.object_id = (select id from pg_temp.t19_m1)
            order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'member.created',
    'object_type', 'membership', 'object_id', (select id from pg_temp.t19_m1), 'center_id', pg_temp.fx('A'),
    'reason', null, 'before', null,
    'after', jsonb_build_object('user_id', pg_temp.u(1), 'center_id', pg_temp.fx('A'), 'status', 'active',
                                'new_account', true, 'must_change_pin', true, 'consent_confirmed', true,
                                'notice_version', 'r1-draft'),
    'request_id', pg_temp.k(101)),
  'AC-1 / O-7: member.created row: actor, center_admin, membership/id, center, no reason, after = {user_id, center_id, status, new_account, must_change_pin, consent_confirmed:true, notice_version:r1-draft}');
select is((select jsonb_build_object('hash', request_hash, 'response', response) from public.idempotency_keys
            where actor_id = pg_temp.fx('CA') and key = pg_temp.k(101)),
  jsonb_build_object('hash', pg_temp.h(101), 'response', (select r from pg_temp.t19_r where label = 'cm1')),
  'AC-16: the final response is stored under (actor, key) with the request hash');
select is((select jsonb_build_object('by', m.consent_confirmed_by, 'role', m.consent_actor_role, 'created_by', m.created_by,
                                     'audit_role', (select a.actor_role from public.audit_events a where a.object_id = m.id order by a.id limit 1))
             from public.center_memberships m where m.user_id = pg_temp.u(7)),
  jsonb_build_object('by', pg_temp.fx('PA'), 'role', 'platform_admin', 'created_by', pg_temp.fx('PA'), 'audit_role', 'platform_admin'),
  'AC-1 / D-42: a platform admin''s create records consent actor role platform_admin (membership and audit)');
select is((select jsonb_build_object('center_id', center_id, 'status', status) from public.center_memberships
            where user_id = pg_temp.u(8)),
  jsonb_build_object('center_id', pg_temp.fx('B'), 'status', 'active'), 'AC-1: PA creates at B → active membership at B');
insert into pg_temp.t19_r values ('trim',
  pg_temp.call(pg_temp.q_new('CA', 220, pg_temp.fx('A'), pg_temp.ph(20), '  E2E Tmp Member 61920  ', pg_temp.u(20))));
select is((select r - 'membershipId' from pg_temp.t19_r where label = 'trim'),
  jsonb_build_object('ok', true, 'userId', pg_temp.u(20), 'existingAccount', false),
  'AC-1: a name with surrounding spaces is accepted');
select is((select display_name from public.center_memberships where user_id = pg_temp.u(20)), 'E2E Tmp Member 61920',
  'AC-1: membership display_name = btrim(typed name)');

-- AC-2 attach an existing account (14) --------------------------------------------------------------------------
-- M (member@A) gets a lockout first: attach must leave profile name, PIN hash, must_change_pin and lockout alone.
update public.auth_pins set failed_attempts = 3, locked_until = now() + interval '10 minutes'
 where user_id = '00000000-0000-4000-8000-000000003001';
create temp table t19_snap as
  select 'M' as who, (select to_jsonb(p) from public.profiles p where p.id = '00000000-0000-4000-8000-000000003001') as profile,
         (select to_jsonb(a) from public.auth_pins a where a.user_id = '00000000-0000-4000-8000-000000003001') as pin
  union all
  select 'S', (select to_jsonb(p) from public.profiles p where p.id = '00000000-0000-4000-8000-000000003004'),
         (select to_jsonb(a) from public.auth_pins a where a.user_id = '00000000-0000-4000-8000-000000003004');
create temp table t19_c0 as select pg_temp.counts() as c;
insert into pg_temp.t19_r values ('attachM',
  pg_temp.call(pg_temp.q_new('CB', 201, pg_temp.fx('B'), '+919000003001', 'E2E Tmp Attached At B', pg_temp.u(21))));
select is((select r - 'membershipId' from pg_temp.t19_r where label = 'attachM'),
  jsonb_build_object('ok', true, 'userId', pg_temp.fx('M'), 'existingAccount', true),
  'AC-2: CB attaches M (member at A) at B → {ok:true, userId = M, membershipId, existingAccount:true}, nothing else');
select is((select r ->> 'membershipId' from pg_temp.t19_r where label = 'attachM'),
  (select id::text from public.center_memberships where user_id = pg_temp.fx('M') and center_id = pg_temp.fx('B')),
  'AC-2: response membershipId = M''s new membership at B');
select is(pg_temp.delta((select c from pg_temp.t19_c0), pg_temp.counts()),
  pg_temp.dz('{"memberships": 1, "audit": 1, "idem": 1}'),
  'AC-2: attach writes 1 membership, 1 audit row, 1 idempotency row; no profile, no auth_pins row');
select is((select to_jsonb(p) from public.profiles p where p.id = pg_temp.fx('M')), (select profile from pg_temp.t19_snap where who = 'M'),
  'AC-2 / O-1: M''s profile (name E2E Iso3 Member, phone) is unchanged');
select is((select to_jsonb(a) from public.auth_pins a where a.user_id = pg_temp.fx('M')), (select pin from pg_temp.t19_snap where who = 'M'),
  'AC-2: M''s auth_pins row (hash, must_change_pin, failed attempts, lockout) is unchanged; the temporary PIN is discarded');
select ok(not exists (select 1 from public.profiles where id = pg_temp.u(21)) and not exists (select 1 from public.auth_pins where user_id = pg_temp.u(21)),
  'AC-2: p_new_user_id is ignored on attach (no profile or pin for it)');
select is((select jsonb_build_object('display_name', display_name, 'phone_e164', phone_e164, 'status', status,
                                     'consent_at_now', consent_confirmed_at = now(), 'consent_by', consent_confirmed_by,
                                     'consent_role', consent_actor_role, 'notice', consent_notice_version, 'created_by', created_by)
             from public.center_memberships where user_id = pg_temp.fx('M') and center_id = pg_temp.fx('B')),
  jsonb_build_object('display_name', 'E2E Tmp Attached At B', 'phone_e164', '+919000003001', 'status', 'active',
                     'consent_at_now', true, 'consent_by', pg_temp.fx('CB'), 'consent_role', 'center_admin',
                     'notice', 'r1-draft', 'created_by', pg_temp.fx('CB')),
  'AC-2 / O-1 / D-42: the B membership carries the typed name, the profile phone, active, and CB''s consent record');
select is((select display_name from public.center_memberships where id = pg_temp.fx('m:M@A')), 'E2E Iso3 Member',
  'AC-2 / O-1: M''s membership at A keeps its own name');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.object_id = (select id from public.center_memberships where user_id = pg_temp.fx('M') and center_id = pg_temp.fx('B'))
            order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('CB'), 'actor_role', 'center_admin', 'action', 'member.attached',
    'object_type', 'membership',
    'object_id', (select id from public.center_memberships where user_id = pg_temp.fx('M') and center_id = pg_temp.fx('B')),
    'center_id', pg_temp.fx('B'), 'reason', null, 'before', null,
    'after', jsonb_build_object('user_id', pg_temp.fx('M'), 'center_id', pg_temp.fx('B'), 'status', 'active',
                                'existing_account', true, 'consent_confirmed', true, 'notice_version', 'r1-draft'),
    'request_id', pg_temp.k(201)),
  'AC-2 / O-7: exactly one member.attached row: after = {user_id, center_id, status, existing_account:true, consent_confirmed:true, notice_version}');
insert into pg_temp.t19_r values ('attachS',
  pg_temp.call(pg_temp.q_new('PA', 202, pg_temp.fx('B'), '+919000003004', 'E2E Tmp Staff As Member', pg_temp.u(22))));
select is((select r - 'membershipId' from pg_temp.t19_r where label = 'attachS'),
  jsonb_build_object('ok', true, 'userId', pg_temp.fx('S'), 'existingAccount', true),
  'AC-2: PA attaches S (staff@A, no membership) at B → existingAccount:true');
select ok((select to_jsonb(p) from public.profiles p where p.id = pg_temp.fx('S')) = (select profile from pg_temp.t19_snap where who = 'S')
          and (select to_jsonb(a) from public.auth_pins a where a.user_id = pg_temp.fx('S')) = (select pin from pg_temp.t19_snap where who = 'S'),
  'AC-2: S''s profile name and auth_pins row are unchanged');
select is((select display_name from public.center_memberships where user_id = pg_temp.fx('S') and center_id = pg_temp.fx('B')),
  'E2E Tmp Staff As Member', 'AC-2: S''s membership at B has the typed name (profile keeps E2E Iso3 Staff A)');
select is((select jsonb_build_object('role', min(a.actor_role), 'action', min(a.action), 'n', count(*))
             from public.audit_events a where a.request_id = pg_temp.k(202) and a.actor_id = pg_temp.fx('PA')),
  '{"role": "platform_admin", "action": "member.attached", "n": 1}'::jsonb,
  'AC-2: PA''s attach writes exactly one member.attached row with actor_role platform_admin');
select ok(not exists (select 1 from public.role_assignments where user_id = pg_temp.fx('S') and center_id = pg_temp.fx('B')),
  'AC-2: attaching a member grants no role');

-- AC-3 consent, AC-1 input validation: all before the claim (36) ------------------------------------------------
select * from pg_temp.refused('AC-3: consent false (new phone)',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(230), pg_temp.h(230), pg_temp.fx('A'), pg_temp.ph(30), 'E2E Tmp Member 61930',
                false, 'r1-draft', pg_temp.u(30), pg_temp.bh('08')), pg_temp.e('consent_required'));
select * from pg_temp.refused('AC-3: consent null (new phone)',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(231), pg_temp.h(231), pg_temp.fx('A'), pg_temp.ph(31), 'E2E Tmp Member 61931',
                null, 'r1-draft', pg_temp.u(31), pg_temp.bh('08')), pg_temp.e('consent_required'));
select * from pg_temp.refused('AC-3: consent false (existing account SM attached at B)',
  pg_temp.q_coa(pg_temp.fx('CB'), pg_temp.k(232), pg_temp.h(232), pg_temp.fx('B'), '+919000003005', 'E2E Tmp Member 61932',
                false, 'r1-draft', pg_temp.u(32), pg_temp.bh('08')), pg_temp.e('consent_required'));
select * from pg_temp.refused('D-42: notice version "R1-Draft" (regex)',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(233), pg_temp.h(233), pg_temp.fx('A'), pg_temp.ph(33), 'E2E Tmp Member 61933',
                true, 'R1-Draft', pg_temp.u(33), pg_temp.bh('08')), pg_temp.e('invalid_request'));
select * from pg_temp.refused('D-42: notice version of 33 chars',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(234), pg_temp.h(234), pg_temp.fx('A'), pg_temp.ph(34), 'E2E Tmp Member 61934',
                true, repeat('a', 33), pg_temp.u(34), pg_temp.bh('08')), pg_temp.e('invalid_request'));
select * from pg_temp.refused('D-42: notice version null',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(235), pg_temp.h(235), pg_temp.fx('A'), pg_temp.ph(35), 'E2E Tmp Member 61935',
                true, null, pg_temp.u(35), pg_temp.bh('08')), pg_temp.e('invalid_request'));
select * from pg_temp.refused('AC-1: phone without +91 ("9000061936")',
  pg_temp.q_new('CA', 236, pg_temp.fx('A'), '9000061936', 'E2E Tmp Member 61936', pg_temp.u(36)), pg_temp.e('invalid_phone'));
select * from pg_temp.refused('AC-1: phone "+915000061937" (not a mobile)',
  pg_temp.q_new('CA', 237, pg_temp.fx('A'), '+915000061937', 'E2E Tmp Member 61937', pg_temp.u(37)), pg_temp.e('invalid_phone'));
select * from pg_temp.refused('AC-1: phone of 11 digits ("+91900006193")',
  pg_temp.q_new('CA', 238, pg_temp.fx('A'), '+91900006193', 'E2E Tmp Member 61938', pg_temp.u(38)), pg_temp.e('invalid_phone'));
select * from pg_temp.refused('AC-1: phone null',
  pg_temp.q_new('CA', 239, pg_temp.fx('A'), null, 'E2E Tmp Member 61939', pg_temp.u(39)), pg_temp.e('invalid_phone'));
select * from pg_temp.refused('AC-1: name null',
  pg_temp.q_new('CA', 240, pg_temp.fx('A'), pg_temp.ph(40), null, pg_temp.u(40)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-1: name " A " (1 char after trim)',
  pg_temp.q_new('CA', 241, pg_temp.fx('A'), pg_temp.ph(41), ' A ', pg_temp.u(41)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-1: name of 81 chars',
  pg_temp.q_new('CA', 242, pg_temp.fx('A'), pg_temp.ph(42), 'E2E Tmp ' || repeat('n', 73), pg_temp.u(42)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-1 / A-13: name holding a phone ("E2E Tmp +919000061943")',
  pg_temp.q_new('CA', 243, pg_temp.fx('A'), pg_temp.ph(43), 'E2E Tmp +919000061943', pg_temp.u(43)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-1 / A-13: name holding a bcrypt prefix ("E2E Tmp $2b$ x")',
  pg_temp.q_new('CA', 244, pg_temp.fx('A'), pg_temp.ph(44), 'E2E Tmp $2b$ x', pg_temp.u(44)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-2: invalid name on attach too (SM at B, name "A")',
  pg_temp.q_new('CB', 245, pg_temp.fx('B'), '+919000003005', 'A', pg_temp.u(45)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('(0) malformed request hash',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(246), 'not-a-sha256', pg_temp.fx('A'), pg_temp.ph(46), 'E2E Tmp Member 61946',
                true, 'r1-draft', pg_temp.u(46), pg_temp.bh('08')), pg_temp.e('invalid_request'));
select * from pg_temp.refused('(0) null request id',
  pg_temp.q_coa(pg_temp.fx('CA'), null, pg_temp.h(247), pg_temp.fx('A'), pg_temp.ph(47), 'E2E Tmp Member 61947',
                true, 'r1-draft', pg_temp.u(47), pg_temp.bh('08')), pg_temp.e('invalid_request'));

-- AC-4 already_member and new-account invalid_request: decided after the claim, stored (14) -----------------------
select * from pg_temp.stored('AC-4: PA adds M at A (already a member there)',
  pg_temp.q_new('PA', 250, pg_temp.fx('A'), '+919000003001', 'E2E Tmp Member 61950', pg_temp.u(50)),
  jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', pg_temp.fx('m:M@A')));
select * from pg_temp.stored('AC-4: CB adds MAB at B → membershipId of the B membership',
  pg_temp.q_new('CB', 251, pg_temp.fx('B'), '+919000003002', 'E2E Tmp Member 61951', pg_temp.u(51)),
  jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', pg_temp.fx('m:MAB@B')));
select * from pg_temp.stored('AC-4: PA adds MAB at A → membershipId of the A membership only',
  pg_temp.q_new('PA', 252, pg_temp.fx('A'), '+919000003002', 'E2E Tmp Member 61952', pg_temp.u(52)),
  jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', pg_temp.fx('m:MAB@A')));
select * from pg_temp.stored('AC-4: CA adds the account created in #1 at A again',
  pg_temp.q_new('CA', 253, pg_temp.fx('A'), pg_temp.ph(1), 'E2E Tmp Member 61953', pg_temp.u(53)),
  jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', (select id from pg_temp.t19_m1)));
select * from pg_temp.stored('AC-1: new phone, p_new_user_id null',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(254), pg_temp.h(254), pg_temp.fx('A'), pg_temp.ph(54), 'E2E Tmp Member 61954',
                true, 'r1-draft', null, pg_temp.bh('08')), pg_temp.e('invalid_request'));
select * from pg_temp.stored('AC-1: new phone, temporary hash "x" (not bcrypt-shaped)',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(255), pg_temp.h(255), pg_temp.fx('A'), pg_temp.ph(55), 'E2E Tmp Member 61955',
                true, 'r1-draft', pg_temp.u(55), 'x'), pg_temp.e('invalid_request'));
select * from pg_temp.stored('AC-1: new phone, temporary hash null',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(256), pg_temp.h(256), pg_temp.fx('A'), pg_temp.ph(56), 'E2E Tmp Member 61956',
                true, 'r1-draft', pg_temp.u(56), null), pg_temp.e('invalid_request'));

-- AC-16 create / attach replay and conflict (10) ----------------------------------------------------------------
select * from pg_temp.replayed('AC-16: replay of create #1 (same key + hash)',
  pg_temp.q_new('CA', 101, pg_temp.fx('A'), pg_temp.ph(1), 'E2E Tmp Member 61901', pg_temp.u(1)),
  (select r from pg_temp.t19_r where label = 'cm1'));
select * from pg_temp.replayed('AC-16: replay of the attach of M at B',
  pg_temp.q_new('CB', 201, pg_temp.fx('B'), '+919000003001', 'E2E Tmp Attached At B', pg_temp.u(21)),
  (select r from pg_temp.t19_r where label = 'attachM'));
select * from pg_temp.replayed('AC-16: replay of a stored already_member',
  pg_temp.q_new('PA', 250, pg_temp.fx('A'), '+919000003001', 'E2E Tmp Member 61950', pg_temp.u(50)),
  jsonb_build_object('ok', false, 'code', 'already_member', 'membershipId', pg_temp.fx('m:M@A')));
select * from pg_temp.refused('AC-16: key of create #1 with another request hash',
  pg_temp.q_coa(pg_temp.fx('CA'), pg_temp.k(101), pg_temp.h(999), pg_temp.fx('A'), pg_temp.ph(57), 'E2E Tmp Member 61957',
                true, 'r1-draft', pg_temp.u(57), pg_temp.bh('08')), pg_temp.e('idempotency_conflict'));
select * from pg_temp.refused('AC-16: key of a stored already_member with another request hash',
  pg_temp.q_coa(pg_temp.fx('PA'), pg_temp.k(250), pg_temp.h(998), pg_temp.fx('A'), pg_temp.ph(58), 'E2E Tmp Member 61958',
                true, 'r1-draft', pg_temp.u(58), pg_temp.bh('08')), pg_temp.e('idempotency_conflict'));

-- ============================================================================================================
-- AC-6 rename (admin_update_member_name) on M2@A (paused) by CA (26) -------------------------------------------
create temp table t19_c1 as select pg_temp.counts() as c;
insert into pg_temp.t19_r values ('rename',
  pg_temp.call(pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(301), pg_temp.h(301), pg_temp.fx('m:M2@A'), '  E2E Tmp Renamed Two  ')));
select is((select r from pg_temp.t19_r where label = 'rename'),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:M2@A')), 'AC-6: CA renames M2@A → {ok:true, membershipId}');
select is((select jsonb_build_object('display_name', display_name, 'status', status) from public.center_memberships where id = pg_temp.fx('m:M2@A')),
  '{"display_name": "E2E Tmp Renamed Two", "status": "paused"}'::jsonb,
  'AC-6: display_name = btrim(new name); status untouched (a paused membership can be renamed)');
select is((select display_name from public.profiles where id = pg_temp.fx('M2')), 'E2E Iso3 Member Two',
  'AC-6 / O-1: the profile name is unchanged (only center_memberships.display_name)');
select is(pg_temp.delta((select c from pg_temp.t19_c1), pg_temp.counts()), pg_temp.dz('{"audit": 1, "idem": 1}'),
  'AC-6 / AC-17: rename writes 1 audit row and 1 idempotency row, no other row');
select is((select to_jsonb(a) - 'id' - 'occurred_at' - 'before' from public.audit_events a where a.request_id = pg_temp.k(301)
            order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'member.renamed',
    'object_type', 'membership', 'object_id', pg_temp.fx('m:M2@A'), 'center_id', pg_temp.fx('A'), 'reason', null,
    'after', '{"changed": ["display_name"]}'::jsonb, 'request_id', pg_temp.k(301)),
  'AC-6: exactly one member.renamed row: membership/id, center, no reason, after = {"changed":["display_name"]}');
select ok((select bool_and((to_jsonb(a))::text !~ '(Renamed Two|Member Two)') from public.audit_events a where a.request_id = pg_temp.k(301)),
  'AC-6 / D-23: the member.renamed row holds neither the old nor the new name');
select * from pg_temp.stored('AC-6: same name again (new key)',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(302), pg_temp.h(302), pg_temp.fx('m:M2@A'), 'E2E Tmp Renamed Two'),
  pg_temp.e('no_change'));
select * from pg_temp.stored('AC-6: same name with surrounding spaces (same trimmed value)',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(303), pg_temp.h(303), pg_temp.fx('m:M2@A'), '   E2E Tmp Renamed Two '),
  pg_temp.e('no_change'));
select * from pg_temp.refused('AC-6: name null',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(304), pg_temp.h(304), pg_temp.fx('m:M2@A'), null), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-6: name "  A  " (1 char after trim)',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(305), pg_temp.h(305), pg_temp.fx('m:M2@A'), '  A  '), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-6: name of 81 chars',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(306), pg_temp.h(306), pg_temp.fx('m:M2@A'), 'E2E Tmp ' || repeat('r', 73)), pg_temp.e('invalid_name'));
select * from pg_temp.refused('AC-6 / A-13: name holding a phone',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(307), pg_temp.h(307), pg_temp.fx('m:M2@A'), 'E2E Tmp +919000061907'), pg_temp.e('invalid_name'));
select * from pg_temp.replayed('AC-16: replay of the rename',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(301), pg_temp.h(301), pg_temp.fx('m:M2@A'), '  E2E Tmp Renamed Two  '),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:M2@A')));
select * from pg_temp.refused('AC-16: rename key with another request hash',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(301), pg_temp.h(997), pg_temp.fx('m:M2@A'), 'E2E Tmp Renamed Other'),
  pg_temp.e('idempotency_conflict'));
select * from pg_temp.refused('(0) rename with null actor',
  pg_temp.q_name(null, pg_temp.k(308), pg_temp.h(308), pg_temp.fx('m:M2@A'), 'E2E Tmp Renamed Three'), pg_temp.e('invalid_request'));
select * from pg_temp.refused('(0) rename with malformed request hash',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(309), 'ABC', pg_temp.fx('m:M2@A'), 'E2E Tmp Renamed Three'), pg_temp.e('invalid_request'));

-- AC-5/19 rename: actor × membership (32). Shared step (3): gate, null id → invalid_request, unknown → not_found,
-- center admin not admin at the membership's center → forbidden, platform admin at an inactive center →
-- center_inactive; all before the claim.
create temp table t19_mm (n int primary key, actor text, membership text, status text, expected text);
insert into pg_temp.t19_mm (n, actor, membership, status, expected) values
  ( 1, 'CA', 'm:M@A',   'paused', 'ok'),
  ( 2, 'CA', 'm:MAB@B', 'paused', 'forbidden'),
  ( 3, 'CA', 'm:MC@C',  'paused', 'forbidden'),
  ( 4, 'CC', 'm:MC@C',  'paused', 'forbidden'),
  ( 5, 'PA', 'm:MAB@B', 'paused', 'ok'),
  ( 6, 'PA', 'm:MC@C',  'paused', 'center_inactive'),
  ( 7, 'PA', 'UNKNOWN', 'paused', 'not_found'),
  ( 8, 'CA', 'UNKNOWN', 'paused', 'not_found'),
  ( 9, 'S',  'm:M@A',   'active', 'forbidden'),
  (10, 'SM', 'm:M@A',   'active', 'forbidden'),
  (11, 'M',  'm:M@A',   'active', 'forbidden'),
  (12, 'T',  'm:T@A',   'paused', 'pin_change_required'),
  (13, 'CP', 'm:M@A',   'active', 'pin_change_required'),
  (14, 'PA', 'NULL',    'paused', 'invalid_request'),
  (15, 'CB', 'm:MAB@B', 'active', 'ok'),
  (16, 'CB', 'm:M@A',   'active', 'forbidden');

create function pg_temp.run_rename_matrix() returns setof text language plpgsql as $$
declare m record; r jsonb; c0 jsonb; s0 text; v_desc text; v_name text;
begin
  for m in select * from pg_temp.t19_mm order by n loop
    v_desc := format('AC-5/19 update_member_name #%s: %s on %s', m.n, m.actor, m.membership);
    v_name := 'E2E Tmp Rename ' || (350 + m.n);
    c0 := pg_temp.counts();
    s0 := pg_temp.state(true);
    r := pg_temp.call(pg_temp.q_name(pg_temp.fx(m.actor), pg_temp.k(350 + m.n), pg_temp.h(350 + m.n),
                                     pg_temp.mid(m.membership), v_name));
    if m.expected = 'ok' then
      return next is(r, jsonb_build_object('ok', true, 'membershipId', pg_temp.mid(m.membership)), v_desc || ' → ok');
      return next ok(pg_temp.delta(c0, pg_temp.counts()) = pg_temp.dz('{"audit": 1, "idem": 1}')
                     and (select display_name from public.center_memberships where id = pg_temp.mid(m.membership)) = v_name,
                     v_desc || ': name written, 1 audit row, 1 idempotency row');
    else
      return next is(r, pg_temp.e(m.expected), v_desc || ' → ' || m.expected);
      return next is(pg_temp.state(true), s0, v_desc || ': writes nothing (idempotency row included)');
    end if;
  end loop;
end $$;
select * from pg_temp.run_rename_matrix();

-- ============================================================================================================
-- AC-7 pause / resume (admin_set_membership_status) on SM@A (active, balance 2) by CA (40) ----------------------
create temp table t19_c2 as select pg_temp.counts() as c;
create temp table t19_sm as select display_name, (select coalesce(sum(quantity), 0) from public.credit_ledger
                                                   where membership_id = '00000000-0000-4000-8000-00000000d305') as balance
  from public.center_memberships where id = '00000000-0000-4000-8000-00000000d305';
insert into pg_temp.t19_r values ('pause',
  pg_temp.call(pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(401), pg_temp.h(401), pg_temp.fx('m:SM@A'), 'paused', 'E2E Tmp pause reason')));
select is((select r from pg_temp.t19_r where label = 'pause'),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:SM@A'), 'status', 'paused'),
  'AC-7: CA pauses SM@A → {ok:true, membershipId, status:"paused"}');
select is((select jsonb_build_object('status', status, 'changed_at_set', status_changed_at is not null, 'display_name', display_name)
             from public.center_memberships where id = pg_temp.fx('m:SM@A')),
  jsonb_build_object('status', 'paused', 'changed_at_set', true, 'display_name', (select display_name from pg_temp.t19_sm)),
  'AC-7: status paused, status_changed_at set, name untouched');
select is(pg_temp.delta((select c from pg_temp.t19_c2), pg_temp.counts()), pg_temp.dz('{"status_changes": 1, "audit": 1, "idem": 1}'),
  'AC-7 / AC-17: pause writes 1 status-change row, 1 audit row, 1 idempotency row; no ledger row');
select is((select coalesce(sum(quantity), 0) from public.credit_ledger where membership_id = pg_temp.fx('m:SM@A')),
  (select balance from pg_temp.t19_sm), 'AC-7: balance untouched by pause (SUM = 2)');
select is((select jsonb_build_object('membership_id', s.membership_id, 'user_id', s.user_id, 'center_id', s.center_id,
                                     'status', s.status, 'reason', s.reason, 'actor_id', s.actor_id, 'actor_role', s.actor_role)
             from public.membership_status_changes s where s.membership_id = pg_temp.fx('m:SM@A') order by s.created_at, s.id limit 1),
  jsonb_build_object('membership_id', pg_temp.fx('m:SM@A'), 'user_id', pg_temp.fx('SM'), 'center_id', pg_temp.fx('A'),
                     'status', 'paused', 'reason', 'E2E Tmp pause reason', 'actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin'),
  'AC-7 / D-36: one membership_status_changes row: paused, reason, actor, actor role');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a where a.request_id = pg_temp.k(401)
            order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'member.paused',
    'object_type', 'membership', 'object_id', pg_temp.fx('m:SM@A'), 'center_id', pg_temp.fx('A'),
    'reason', 'E2E Tmp pause reason', 'before', '{"status": "active"}'::jsonb, 'after', '{"status": "paused"}'::jsonb,
    'request_id', pg_temp.k(401)),
  'AC-7: exactly one member.paused row with reason, before {status:active}, after {status:paused}');
select * from pg_temp.stored('AC-7: pause again (already paused)',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(402), pg_temp.h(402), pg_temp.fx('m:SM@A'), 'paused', 'E2E Tmp pause again'),
  pg_temp.e('no_change'));
select * from pg_temp.refused('AC-7: resume with reason null',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(403), pg_temp.h(403), pg_temp.fx('m:SM@A'), 'active', null), pg_temp.e('reason_required'));
select * from pg_temp.refused('AC-7: resume with reason "ab"',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(404), pg_temp.h(404), pg_temp.fx('m:SM@A'), 'active', 'ab'), pg_temp.e('reason_required'));
select * from pg_temp.refused('AC-7: resume with reason "   ab   " (2 chars after trim)',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(405), pg_temp.h(405), pg_temp.fx('m:SM@A'), 'active', '   ab   '), pg_temp.e('reason_required'));
select * from pg_temp.refused('AC-7: resume with reason of 201 chars',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(406), pg_temp.h(406), pg_temp.fx('m:SM@A'), 'active', repeat('r', 201)), pg_temp.e('reason_required'));
select * from pg_temp.refused('AC-7: pause (MAB@A, active) with reason null',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(407), pg_temp.h(407), pg_temp.fx('m:MAB@A'), 'paused', null), pg_temp.e('reason_required'));
select * from pg_temp.refused('AC-7: pause (MAB@A, active) with reason "ab"',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(408), pg_temp.h(408), pg_temp.fx('m:MAB@A'), 'paused', 'ab'), pg_temp.e('reason_required'));
select * from pg_temp.refused('AC-7: status null',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(409), pg_temp.h(409), pg_temp.fx('m:SM@A'), null, 'E2E Tmp no status'), pg_temp.e('invalid_request'));
-- resume: move status_changed_at back a day (owner) so the resume visibly sets it again
update public.center_memberships set status_changed_at = now() - interval '1 day' where id = pg_temp.fx('m:SM@A');
create temp table t19_c3 as select pg_temp.counts() as c;
insert into pg_temp.t19_r values ('resume',
  pg_temp.call(pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(410), pg_temp.h(410), pg_temp.fx('m:SM@A'), 'active', 'E2E Tmp resume reason')));
select is((select r from pg_temp.t19_r where label = 'resume'),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:SM@A'), 'status', 'active'),
  'AC-7: CA resumes SM@A → {ok:true, membershipId, status:"active"}');
select is((select jsonb_build_object('status', status, 'changed_recently', status_changed_at > now() - interval '1 hour')
             from public.center_memberships where id = pg_temp.fx('m:SM@A')),
  '{"status": "active", "changed_recently": true}'::jsonb, 'AC-7: status active, status_changed_at set to now');
select is(pg_temp.delta((select c from pg_temp.t19_c3), pg_temp.counts()), pg_temp.dz('{"status_changes": 1, "audit": 1, "idem": 1}'),
  'AC-7 / AC-17: resume writes 1 status-change row, 1 audit row, 1 idempotency row');
select is((select coalesce(sum(quantity), 0) from public.credit_ledger where membership_id = pg_temp.fx('m:SM@A')),
  (select balance from pg_temp.t19_sm), 'AC-7: balance untouched by resume');
select is((select jsonb_build_object('status', s.status, 'reason', s.reason, 'actor_id', s.actor_id, 'actor_role', s.actor_role)
             from public.membership_status_changes s where s.membership_id = pg_temp.fx('m:SM@A') and s.status = 'active'
            order by s.id limit 1),
  jsonb_build_object('status', 'active', 'reason', 'E2E Tmp resume reason', 'actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin'),
  'AC-7: one status-change row for the resume (active, reason, actor)');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a where a.request_id = pg_temp.k(410)
            order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'member.resumed',
    'object_type', 'membership', 'object_id', pg_temp.fx('m:SM@A'), 'center_id', pg_temp.fx('A'),
    'reason', 'E2E Tmp resume reason', 'before', '{"status": "paused"}'::jsonb, 'after', '{"status": "active"}'::jsonb,
    'request_id', pg_temp.k(410)),
  'AC-7: exactly one member.resumed row with reason, before {status:paused}, after {status:active}');
select * from pg_temp.stored('AC-7: resume again (already active)',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(411), pg_temp.h(411), pg_temp.fx('m:SM@A'), 'active', 'E2E Tmp resume again'),
  pg_temp.e('no_change'));
select * from pg_temp.replayed('AC-16: replay of the pause after the resume (stored response, state not re-paused)',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(401), pg_temp.h(401), pg_temp.fx('m:SM@A'), 'paused', 'E2E Tmp pause reason'),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:SM@A'), 'status', 'paused'));
select is((select status::text from public.center_memberships where id = pg_temp.fx('m:SM@A')), 'active',
  'AC-16: after the replay SM@A is still active');
select * from pg_temp.refused('AC-16: pause key with another request hash',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(401), pg_temp.h(996), pg_temp.fx('m:SM@A'), 'paused', 'E2E Tmp pause other'),
  pg_temp.e('idempotency_conflict'));
select * from pg_temp.refused('(0) status with null actor',
  pg_temp.q_status(null, pg_temp.k(412), pg_temp.h(412), pg_temp.fx('m:SM@A'), 'paused', 'E2E Tmp pause reason'), pg_temp.e('invalid_request'));
select * from pg_temp.refused('(0) status with malformed request hash',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(413), repeat('g', 64), pg_temp.fx('m:SM@A'), 'paused', 'E2E Tmp pause reason'),
  pg_temp.e('invalid_request'));
select is((select count(*)::int from public.membership_status_changes where membership_id = pg_temp.fx('m:SM@A')), 2,
  'AC-7: SM@A has exactly 2 status-change rows (pause, resume); no_change, refusals and replays wrote none');

-- AC-5/19 pause / resume: actor × membership (32). Rows in order: CA pauses M@A, PA pauses MAB@B, CB resumes it.
create function pg_temp.run_status_matrix() returns setof text language plpgsql as $$
declare m record; r jsonb; c0 jsonb; s0 text; v_desc text;
begin
  for m in select * from pg_temp.t19_mm order by n loop
    v_desc := format('AC-5/19 set_membership_status #%s: %s sets %s on %s', m.n, m.actor, m.status, m.membership);
    c0 := pg_temp.counts();
    s0 := pg_temp.state(true);
    r := pg_temp.call(pg_temp.q_status(pg_temp.fx(m.actor), pg_temp.k(450 + m.n), pg_temp.h(450 + m.n),
                                       pg_temp.mid(m.membership), m.status, 'E2E Tmp reason ' || (450 + m.n)));
    if m.expected = 'ok' then
      return next is(r, jsonb_build_object('ok', true, 'membershipId', pg_temp.mid(m.membership), 'status', m.status),
                     v_desc || ' → ok');
      return next ok(pg_temp.delta(c0, pg_temp.counts()) = pg_temp.dz('{"status_changes": 1, "audit": 1, "idem": 1}')
                     and (select status::text from public.center_memberships where id = pg_temp.mid(m.membership)) = m.status,
                     v_desc || ': status written, 1 status-change row, 1 audit row, 1 idempotency row');
    else
      return next is(r, pg_temp.e(m.expected), v_desc || ' → ' || m.expected);
      return next is(pg_temp.state(true), s0, v_desc || ': writes nothing (idempotency row included)');
    end if;
  end loop;
end $$;
select * from pg_temp.run_status_matrix();

-- ============================================================================================================
-- AC-18 / D-41 own membership: rename / pause / resume → forbidden before the claim; another admin may (19) ------
select * from pg_temp.refused('AC-18: CA renames own membership at A',
  pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(501), pg_temp.h(501), pg_temp.fx('m:CA@A'), 'E2E Tmp Own Name'), pg_temp.e('forbidden'));
select * from pg_temp.refused('AC-18: CA pauses own (active) membership',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(502), pg_temp.h(502), pg_temp.fx('m:CA@A'), 'paused', 'E2E Tmp own pause'), pg_temp.e('forbidden'));
select * from pg_temp.refused('AC-18: CA resumes own (active) membership (forbidden, not no_change)',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(503), pg_temp.h(503), pg_temp.fx('m:CA@A'), 'active', 'E2E Tmp own resume'), pg_temp.e('forbidden'));
select * from pg_temp.refused('AC-18: PA renames own membership at A',
  pg_temp.q_name(pg_temp.fx('PA'), pg_temp.k(504), pg_temp.h(504), pg_temp.fx('m:PA@A'), 'E2E Tmp Own Name'), pg_temp.e('forbidden'));
select * from pg_temp.refused('AC-18: PA pauses own (paused) membership (forbidden, not no_change)',
  pg_temp.q_status(pg_temp.fx('PA'), pg_temp.k(505), pg_temp.h(505), pg_temp.fx('m:PA@A'), 'paused', 'E2E Tmp own pause'), pg_temp.e('forbidden'));
select * from pg_temp.refused('AC-18: PA resumes own (paused) membership',
  pg_temp.q_status(pg_temp.fx('PA'), pg_temp.k(506), pg_temp.h(506), pg_temp.fx('m:PA@A'), 'active', 'E2E Tmp own resume'), pg_temp.e('forbidden'));
select is(pg_temp.call(pg_temp.q_name(pg_temp.fx('PA'), pg_temp.k(511), pg_temp.h(511), pg_temp.fx('m:CA@A'), 'E2E Tmp Admin Renamed')),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:CA@A')), 'AC-18 guard: PA renames CA''s membership → ok');
select is(pg_temp.call(pg_temp.q_status(pg_temp.fx('PA'), pg_temp.k(512), pg_temp.h(512), pg_temp.fx('m:CA@A'), 'paused', 'E2E Tmp admin pause')),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:CA@A'), 'status', 'paused'), 'AC-18 guard: PA pauses CA''s membership → ok');
select is(pg_temp.call(pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(513), pg_temp.h(513), pg_temp.fx('m:PA@A'), 'active', 'E2E Tmp admin resume')),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:PA@A'), 'status', 'active'), 'AC-18 guard: CA resumes PA''s membership → ok');
select is(pg_temp.call(pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(514), pg_temp.h(514), pg_temp.fx('m:PA@A'), 'E2E Tmp Platform Renamed')),
  jsonb_build_object('ok', true, 'membershipId', pg_temp.fx('m:PA@A')), 'AC-18 guard: CA renames PA''s membership → ok');
select * from pg_temp.refused('AC-18: CA still cannot resume own membership after PA paused it',
  pg_temp.q_status(pg_temp.fx('CA'), pg_temp.k(515), pg_temp.h(515), pg_temp.fx('m:CA@A'), 'active', 'E2E Tmp own resume'), pg_temp.e('forbidden'));
select is((select jsonb_build_object('ca', (select jsonb_build_object('name', display_name, 'status', status) from public.center_memberships where id = pg_temp.fx('m:CA@A')),
                                     'pa', (select jsonb_build_object('name', display_name, 'status', status) from public.center_memberships where id = pg_temp.fx('m:PA@A')))),
  '{"ca": {"name": "E2E Tmp Admin Renamed", "status": "paused"}, "pa": {"name": "E2E Tmp Platform Renamed", "status": "active"}}'::jsonb,
  'AC-18: only the other admin''s writes landed on the two own memberships');

-- ============================================================================================================
-- AC-17 audit: rollback leaves nothing; one audit row per success, none per refusal (5) ------------------------
create temp sequence t19_ac17_seen;
savepoint ac17;
do $$
declare r jsonb;
begin
  r := pg_temp.call(pg_temp.q_name(pg_temp.fx('CA'), pg_temp.k(600), pg_temp.h(600), pg_temp.fx('m:MAB@A'), 'E2E Tmp Rolled Back'));
  if (r ->> 'ok') = 'true'
     and (select count(*) from public.audit_events where request_id = pg_temp.k(600)) = 1 then
    perform nextval('pg_temp.t19_ac17_seen');
  end if;
end $$;
rollback to savepoint ac17;
select ok((select is_called from pg_temp.t19_ac17_seen),
  'AC-17 precondition: inside the savepoint the rename returned ok and wrote 1 audit row');
select is((select jsonb_build_object(
             'name', (select display_name from public.center_memberships where id = pg_temp.fx('m:MAB@A')),
             'audit', (select count(*) from public.audit_events where request_id = pg_temp.k(600)),
             'idem', (select count(*) from public.idempotency_keys where key = pg_temp.k(600)))),
  '{"name": "E2E Iso3 Member AB", "audit": 0, "idem": 0}'::jsonb,
  'AC-17: after rollback the name is unchanged, 0 audit rows, 0 idempotency rows');
-- every key this file used: ok response ⇔ exactly one audit row (same actor + request id); refusal ⇒ none
select is_empty($$
  select format('key %s ok=%s audit=%s', i.key, i.response ->> 'ok',
                (select count(*) from public.audit_events a where a.request_id = i.key and a.actor_id = i.actor_id))
    from public.idempotency_keys i
   where i.key::text like '00000000-0000-4000-8000-00001900%'
     and (select count(*) from public.audit_events a where a.request_id = i.key and a.actor_id = i.actor_id)
         <> case when i.response ->> 'ok' = 'true' then 1 else 0 end
   order by i.key
$$, 'AC-17: every successful call has exactly 1 audit row and every stored refusal none (mismatches listed)');
select is((select count(*)::int from public.audit_events where id > (select max_id from pg_temp.t19_audit0)),
  (select count(*)::int from public.idempotency_keys
    where key::text like '00000000-0000-4000-8000-00001900%' and response ->> 'ok' = 'true'),
  'AC-17: audit rows written by this file = successful calls (none for any refusal, replay or rollback)');
select is_empty($$
  select a.id::text from public.audit_events a
   where a.id > (select max_id from pg_temp.t19_audit0)
     and ((to_jsonb(a) - 'reason')::text ~ '(\+91|919000|E2E |\$2[aby]\$)'
          or (to_jsonb(a) - 'reason')::text ~* 'display_name"\s*:')
$$, 'AC-17 / D-23: no audit row written here holds a name, phone or PIN hash');

select * from finish();
rollback;
