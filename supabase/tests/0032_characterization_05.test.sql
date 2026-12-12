-- 05 step A2: characterization first (spec Test strategy §2; plan A2; AC-16 "04 unchanged"). Expected GREEN on the
-- 04 HEAD and GREEN after M1–M3: it pins 04 behaviour that 05 must keep.
--   (1) ledger_history full column list in attnum order (name + type; 05: no change);
--   (2) my_memberships and member_roster column lists (name + type);
--   (3) member_check_in ok body keys, tea/shake keys and audit after-keys for an accept with NO earlier visit;
--   (4) the 0026 refusal order matrix for members with no stale visit (an active visit of today is not stale);
--   (5) credit_ledger_reserved_types refuses a raw refund on an ACTIVE visit → 22023 (unchanged after M1: a refund
--       needs a cancelled visit, D-55);
--   (6) D-45 debit rules at a glance.
-- Deliberately NOT characterized: "an active visit from an earlier service day → active_visit_exists". 05 changes
-- that (lazy close, D-54); it is a red case in 0036 (A10).
-- Fixtures: test-utils/checkin_prelude_04.psql only (pgTAP personas +91 90000 030nn, n = 50..59 here; centers
-- "E2E Ck5 …" / slugs e2e-ck5-…; menu labels "E2E Ck5 …"), all in-transaction and rolled back (H-1). No fixture user,
-- center or wallet is read or written (last case). SQLSTATE-only assertions in (5)/(6): message wording is not pinned.
begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

\ir test-utils/checkin_prelude_04.psql

-- helpers ----------------------------------------------------------------------------------------------------------
create temp table t32_r (name text primary key, j jsonb);
create function pg_temp.j32(p_name text) returns jsonb language sql stable as $$
  select j from pg_temp.t32_r where name = p_name $$;
create function pg_temp.r32(p_name text) returns jsonb language sql stable as $$
  select j->'r' from pg_temp.t32_r where name = p_name $$;
create function pg_temp.rd32(p_r jsonb, p_d jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('r', p_r, 'd', p_d) $$;
-- sorted keys of a jsonb object (null for anything else)
create function pg_temp.keys32(p jsonb) returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'object'
              then array(select k from jsonb_object_keys(p) k order by k collate "C") end $$;
-- "name:type" of every live column of a relation, in attnum order (typname: independent of search_path)
create function pg_temp.cols32(p_rel text) returns text[] language sql stable as $$
  select array(select a.attname::text || ':' || t.typname::text
                 from pg_attribute a join pg_type t on t.oid = a.atttypid
                where a.attrelid = to_regclass(p_rel) and a.attnum > 0 and not a.attisdropped
                order by a.attnum) $$;
-- try32(setup[], probe): runs the setup statements and the probe as the owner inside a subtransaction that is always
-- rolled back (no row and no pending deferred visits_complete event survives). Returns 'ok', the probe's
-- '<sqlstate>', or 'setup failed: <sqlstate> <message>'.
create function pg_temp.try32(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  perform pg_temp.ck_owner();
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception when others then
      v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
      raise exception 'try32 rollback' using errcode = 'WP032';
    end;
    begin
      execute p_probe;
      v := 'ok';
    exception when others then
      v := sqlstate;
    end;
    raise exception 'try32 rollback' using errcode = 'WP032';
  exception when sqlstate 'WP032' then
    null;
  end;
  return v;
end $$;
-- raw ledger row for membership label 'm<n>@<center>' (user u<n>, center), optional visit id
create function pg_temp.le32(p_m text, p_type text, p_qty int, p_visit uuid) returns text language sql stable as $$
  select format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id) '
                'values (%L, %L, %L, %L, %s, %L)',
                pg_temp.ck(p_m), pg_temp.ck('u' || substring(p_m from '^m(\d+)@')), pg_temp.ck(split_part(p_m, '@', 2)),
                p_type, p_qty, p_visit) $$;

-- setup (owner) ----------------------------------------------------------------------------------------------------
create temp table t32_fixture (w text);
insert into pg_temp.t32_fixture select pg_temp.ck_fixture_wallets();
do $$
begin
  perform pg_temp.ck_center('K', 'e2e-ck5-k', 'E2E Ck5 K', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('Z', 'e2e-ck5-z', 'E2E Ck5 Z', 'Asia/Kolkata', false);
  perform pg_temp.ck_item('K', 'tea',      'tea_flavor',      'e2e-ck5-ginger',  'E2E Ck5 Ginger',  true);
  perform pg_temp.ck_item('K', 'teaoff',   'tea_flavor',      'e2e-ck5-mint',    'E2E Ck5 Mint',    false);
  perform pg_temp.ck_item('K', 'hot',      'tea_temperature', 'e2e-ck5-warm',    'E2E Ck5 Warm',    true);
  perform pg_temp.ck_item('K', 'shake',    'shake',           'e2e-ck5-vanilla', 'E2E Ck5 Vanilla', true);
  perform pg_temp.ck_item('K', 'shakeoff', 'shake',           'e2e-ck5-mango',   'E2E Ck5 Mango',   false);
  perform pg_temp.ck_item('Z', 'tea',      'tea_flavor',      'e2e-ck5-ginger',  'E2E Ck5 Ginger Z',  true);
  perform pg_temp.ck_item('Z', 'hot',      'tea_temperature', 'e2e-ck5-warm',    'E2E Ck5 Warm Z',    true);
  perform pg_temp.ck_item('Z', 'shake',    'shake',           'e2e-ck5-vanilla', 'E2E Ck5 Vanilla Z', true);
  perform pg_temp.ck_member(50, 'K', 3);              -- (3) accept with no earlier visit; (5), (6) use its visit
  perform pg_temp.ck_member(51, 'K', 1);              -- PIN change pending (set below)
  perform pg_temp.ck_member(52, 'K', 15);             -- plain member, balance 15
  perform pg_temp.ck_member(53, 'Z', 3);              -- member at inactive Z
  perform pg_temp.ck_user(54);                        -- no membership anywhere
  perform pg_temp.ck_member(55, 'K', 3, 'paused');    -- paused, balance 3
  perform pg_temp.ck_member(56, 'K', 0);              -- balance 0
  perform pg_temp.ck_member(57, 'Z', 3, 'paused');    -- paused at inactive Z
  perform pg_temp.ck_member(58, 'K', 3);              -- checks in, then paused
  perform pg_temp.ck_member(59, 'K', 3);              -- checks in, then active visit + unavailable item
end $$;
-- own statement: a STABLE pg_temp.ck() inside the same DO block does not see the labels inserted there (CI run
-- 48227556852: "ck: unknown label u51"); ck_user(51) returns the existing id without writing.
update public.auth_pins set must_change_pin = true where user_id = pg_temp.ck_user(51);
select is((select must_change_pin from public.auth_pins where user_id = pg_temp.ck('u51')), true,
  'setup: u51 has a PIN change pending');

-- (1) ledger_history (1) -------------------------------------------------------------------------------------------
select is(pg_temp.cols32('public.ledger_history'),
  array['id:uuid', 'membership_id:uuid', 'user_id:uuid', 'center_id:uuid', 'entry_type:ledger_entry_type',
        'quantity:int4', 'order_ref:text', 'voids_entry_id:uuid', 'voided_by_entry_id:uuid', 'voided_at:timestamptz',
        'created_at:timestamptz', 'visit_id:uuid', 'visit_token_no:int4', 'visit_status:visit_status',
        'visit_credit_returned:bool'],
  'ledger_history full column list in attnum order (name:type), 04 = 05 = 07-A minus the two flags: no reason, no actor (D-36)');

-- (2) my_memberships, member_roster (2) ----------------------------------------------------------------------------
select is(pg_temp.cols32('public.my_memberships'),
  array['membership_id:uuid', 'center_id:uuid', 'center_name:text', 'center_slug:text', 'center_location:text',
        'status:membership_status', 'balance:int4'],
  'my_memberships column list in attnum order (name:type)');
select is(pg_temp.cols32('public.member_roster'),
  array['id:uuid', 'center_id:uuid', 'user_id:uuid', 'display_name:text', 'phone_e164:text',
        'status:membership_status', 'status_changed_at:timestamptz', 'created_at:timestamptz',
        'consent_confirmed_at:timestamptz', 'consent_confirmed_by:uuid', 'consent_actor_role:text',
        'consent_notice_version:text', 'balance:int4', 'has_live_opening_balance:bool'],
  'member_roster column list in attnum order (name:type)');

-- (3) accept with no earlier visit: body keys, audit after-keys (9) ------------------------------------------------
select is((select count(*)::int from public.visits v where v.user_id = pg_temp.ck('u50')), 0,
  'setup: u50 has no earlier visit (no stale visit, nothing to close)');
insert into pg_temp.t32_r values ('acc', pg_temp.ck_run(pg_temp.ck_ci('u50', 3200, 'K', 'tea', 'hot', 'shake', false, 2100)));
select is(pg_temp.j32('acc')->'d', pg_temp.ck_accept(),
  'accept: Δ visits +1, orders +2, credit_ledger +1, audit_events +1, idempotency_keys +1');
select is(pg_temp.keys32(pg_temp.r32('acc')),
  array['acceptedAt', 'balance', 'centerId', 'centerName', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId'],
  'accept: ok body keys exactly {ok, visitId, centerId, centerName, tokenNo, serviceDay, acceptedAt, balance, tea, shake}');
select is(pg_temp.keys32(pg_temp.r32('acc')->'tea'),
  array['flavorId', 'label', 'orderId', 'state', 'surprise', 'temperatureLabel'],
  'accept: tea keys exactly {orderId, state, flavorId, label, temperatureLabel, surprise}');
select is(pg_temp.keys32(pg_temp.r32('acc')->'shake'),
  array['label', 'orderId', 'shakeId', 'state'],
  'accept: shake keys exactly {orderId, state, shakeId, label}');
select is(
  jsonb_build_object('ok', pg_temp.r32('acc')->'ok', 'balance', pg_temp.r32('acc')->'balance',
                     'tokenNo', pg_temp.r32('acc')->'tokenNo', 'tea', pg_temp.r32('acc')->'tea'->'state',
                     'shake', pg_temp.r32('acc')->'shake'->'state', 'centerName', pg_temp.r32('acc')->'centerName'),
  jsonb_build_object('ok', true, 'balance', 2, 'tokenNo', 1, 'tea', 'queued', 'shake', 'locked', 'centerName', 'E2E Ck5 K'),
  'accept: ok true, balance 3 − 1 = 2, token 1 (fresh center), tea queued, shake locked, centerName');
select is(
  (select string_agg(format('action=%s role=%s otype=%s oid=%s center=%s reason_null=%s',
                            a.action, a.actor_role, a.object_type,
                            a.object_id = pg_temp.ck_visit(pg_temp.ck('u50'), pg_temp.ck('K')),
                            a.center_id = pg_temp.ck('K'), a.reason is null), ',')
     from public.audit_events a where a.actor_id = pg_temp.ck('u50')),
  'action=visit.checked_in role=self otype=visit oid=t center=t reason_null=t',
  'accept: exactly one audit row: visit.checked_in, actor_role self, object = the visit, center, no reason');
select is(
  (select pg_temp.keys32(a.after) from public.audit_events a where a.actor_id = pg_temp.ck('u50')),
  array['balance_after', 'entry_id', 'membership_id', 'service_day', 'shake_code', 'surprise', 'tea_code',
        'temperature_code', 'token_no'],
  'accept: audit after-keys exactly {membership_id, entry_id, token_no, service_day, tea_code, temperature_code, shake_code, surprise, balance_after}');
select is(
  (select string_agg(format('action=%s resp=%s', k.action, k.response = pg_temp.r32('acc')), ',')
     from public.idempotency_keys k where k.actor_id = pg_temp.ck('u50')),
  'action=visit.check_in resp=t',
  'accept: one idempotency row, action visit.check_in, response = the ok body');
select pg_temp.ck_check('accept: the visit is complete (set constraints visits_complete immediate passes)');

-- (4) refusal order matrix, no stale visit (14) --------------------------------------------------------------------
insert into pg_temp.t32_r values
  ('x1',  pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('u51'), pg_temp.ck_k(3210), pg_temp.ck_h(3210), 'e2e-ck5-unknown', null, null, null, null, null))),
  ('x2',  pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('u51'), pg_temp.ck_k(3211), null, 'e2e-ck5-k', pg_temp.ck('K:tea'), false, pg_temp.ck('K:hot'), pg_temp.ck('K:shake'), 1000))),
  ('x3',  pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('u52'), pg_temp.ck_k(3212), pg_temp.ck_h(3212), 'e2e-ck5-unknown', null, null, null, null, null))),
  ('x4',  pg_temp.ck_run(pg_temp.ck_ci('u53', 3213, 'Z', null, null, null, null))),
  ('x5',  pg_temp.ck_run(pg_temp.ck_ci('u54', 3214, 'K', null, null, null, null))),
  ('x6',  pg_temp.ck_run(pg_temp.ck_ci('u52', 3215, 'K', null, null, null, null))),
  ('x7',  pg_temp.ck_run(pg_temp.ck_ci('u55', 3216, 'K', 'tea', 'hot', null))),
  ('x8',  pg_temp.ck_run(pg_temp.ck_ci('u55', 3217, 'K', 'tea', 'hot', 'shake', true))),
  ('x9',  pg_temp.ck_run(pg_temp.ck_ci('u56', 3218, 'K', 'tea', null, 'shake'))),
  ('x10', pg_temp.ck_run(pg_temp.ck_ci('u57', 3219, 'Z', 'tea', 'hot', 'shake')));
select is(pg_temp.j32(x.n), pg_temp.rd32(x.r, pg_temp.ck_zero()), format('order matrix: %s, nothing written (not stored)', x.d))
  from (values
    (1, 'x1', pg_temp.ck_err('pin_change_required'), 'PIN pending + unknown slug + empty order → pin_change_required (step 2 before 3)'),
    (2, 'x2', pg_temp.ck_err('invalid_request'), 'PIN pending + null hash → invalid_request (step 0 first)'),
    (3, 'x3', pg_temp.ck_err('center_not_found'), 'unknown slug + empty order → center_not_found (before shake_required)'),
    (4, 'x4', pg_temp.ck_err('center_inactive'), 'inactive center + empty order → center_inactive (before shake_required)'),
    (5, 'x5', jsonb_build_object('ok', false, 'code', 'not_member', 'centerName', 'E2E Ck5 K'),
        'not a member + empty order → not_member {centerName} (before shake_required)'),
    (6, 'x6', pg_temp.ck_err('shake_required'), 'no shake + surprise null + no temperature → shake_required (before invalid_order)'),
    (7, 'x7', pg_temp.ck_err('shake_required'), 'paused + no shake → shake_required (step 3 before the paused check)'),
    (8, 'x8', pg_temp.ck_err('invalid_order'), 'paused + flavor and surprise → invalid_order (step 3 before step 5)'),
    (9, 'x9', pg_temp.ck_err('invalid_order'), 'balance 0 + no temperature → invalid_order (step 3 before no_credits)'),
    (10, 'x10', pg_temp.ck_err('center_inactive'), 'inactive center + paused membership → center_inactive')
  ) as x(i, n, r, d) order by x.i;
-- stored refusals: paused / no credits / active visit of TODAY (not stale) before the menu check
insert into pg_temp.t32_r values
  ('y0', pg_temp.ck_run(pg_temp.ck_ci('u58', 3220, 'K', 'tea', 'hot', 'shake'))),
  ('z0', pg_temp.ck_run(pg_temp.ck_ci('u59', 3221, 'K', 'tea', 'hot', 'shake')));
select is(array[pg_temp.j32('y0')->'d', pg_temp.j32('z0')->'d'], array[pg_temp.ck_accept(), pg_temp.ck_accept()],
  'order matrix setup: u58 and u59 check in at K (accepted)');
select pg_temp.ck_check('order matrix setup: both visits complete');
do $$
begin
  update public.center_memberships set status = 'paused', status_changed_at = now() where id = pg_temp.ck('m58@K');
end $$;
insert into pg_temp.t32_r values
  ('y1', pg_temp.ck_run(pg_temp.ck_ci('u58', 3222, 'K', 'tea', 'hot', 'shake'))),
  ('y2', pg_temp.ck_run(pg_temp.ck_ci('u55', 3223, 'K', 'teaoff', 'hot', 'shake'))),
  ('y3', pg_temp.ck_run(pg_temp.ck_ci('u56', 3224, 'K', 'teaoff', 'hot', 'shake'))),
  ('y4', pg_temp.ck_run(pg_temp.ck_ci('u59', 3225, 'K', 'tea', 'hot', 'shakeoff')));
select is(pg_temp.j32('y1'),
  pg_temp.rd32(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Ck5 K'), pg_temp.ck_idem_only()),
  'order matrix: paused + active visit of today → membership_paused (before active_visit_exists), stored');
select is(pg_temp.j32('y2'),
  pg_temp.rd32(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Ck5 K'), pg_temp.ck_idem_only()),
  'order matrix: paused + unavailable item → membership_paused (before menu_item_unavailable), stored');
select is(pg_temp.j32('y3'),
  pg_temp.rd32(jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', 'E2E Ck5 K', 'balance', 0), pg_temp.ck_idem_only()),
  'order matrix: balance 0 + unavailable item → no_credits {centerName, balance 0} (before menu_item_unavailable), stored');
select is(pg_temp.j32('y4'),
  pg_temp.rd32(jsonb_build_object('ok', false, 'code', 'active_visit_exists',
                                  'visitId', pg_temp.ck_visit(pg_temp.ck('u59'), pg_temp.ck('K')),
                                  'tokenNo', (select v.token_no from public.visits v where v.id = pg_temp.ck_visit(pg_temp.ck('u59'), pg_temp.ck('K'))),
                                  'centerName', 'E2E Ck5 K'),
               pg_temp.ck_idem_only()),
  'order matrix: active visit of today + unavailable item → active_visit_exists {visitId, tokenNo, centerName} (before the menu), stored; the visit stays active');

-- (5) raw refund on an ACTIVE visit (1) ----------------------------------------------------------------------------
select is(
  pg_temp.try32(null, pg_temp.le32('m50@K', 'refund', 1, pg_temp.ck_visit(pg_temp.ck('u50'), pg_temp.ck('K')))),
  '22023', 'credit_ledger_reserved_types: raw refund +1 naming an active visit of the same membership → 22023');

-- (6) D-45 debit rules at a glance (6) -----------------------------------------------------------------------------
select is(
  pg_temp.try32(null, pg_temp.le32('m52@K', 'debit', -1, null)),
  '22023', 'D-45: raw debit −1 with a null visit_id → 22023');
select is(
  pg_temp.try32(null, pg_temp.le32('m52@K', 'debit', -1, pg_temp.ck_visit(pg_temp.ck('u50'), pg_temp.ck('K')))),
  '22023', 'D-45: raw debit −1 on another membership naming u50''s visit → 22023');
select is(
  pg_temp.try32(null, pg_temp.le32('m50@K', 'debit', -2, pg_temp.ck_visit(pg_temp.ck('u50'), pg_temp.ck('K')))),
  '22023', 'D-45: raw debit −2 for an active visit of this transaction → 22023');
select is(
  pg_temp.try32(null, pg_temp.le32('m50@K', 'debit', -1, pg_temp.ck_visit(pg_temp.ck('u50'), pg_temp.ck('K')))),
  '23505', 'D-45: a second debit −1 for the same visit → 23505 (one debit per visit)');
select is(
  pg_temp.try32(
    array[format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, status, '
                 'ended_at, accepted_at, request_id) values (%L, %L, %L, %L, (now() at time zone ''Asia/Kolkata'')::date, '
                 '99, ''active'', null, now() - interval ''1 hour'', gen_random_uuid())',
                 '00000000-0000-4000-8000-0000000b3201', pg_temp.ck('m52@K'), pg_temp.ck('u52'), pg_temp.ck('K'))],
    pg_temp.le32('m52@K', 'debit', -1, '00000000-0000-4000-8000-0000000b3201'::uuid)),
  '22023', 'D-45: raw debit −1 for an active visit accepted in an earlier transaction (accepted_at < now()) → 22023');
select is(
  (select format('visits=%s debits=%s bad=%s',
                 count(*),
                 (select count(*) from public.credit_ledger e where e.entry_type = 'debit' and e.center_id = pg_temp.ck('K')),
                 count(*) filter (where (select count(*) from public.credit_ledger e
                                          where e.visit_id = v.id and e.entry_type = 'debit' and e.quantity = -1
                                            and e.membership_id = v.membership_id) <> 1))
     from public.visits v where v.center_id = pg_temp.ck('K')),
  'visits=3 debits=3 bad=0',
  'D-45: at K count(debit) = count(visits) = 3; every visit exactly one −1 debit at its own membership');

-- balances and fixture wallets (1) ---------------------------------------------------------------------------------
select is(
  array(select format('%s=%s', l, pg_temp.ck_balance(pg_temp.ck(l)))
          from unnest(array['m50@K', 'm52@K', 'm55@K', 'm56@K', 'm58@K', 'm59@K']) with ordinality x(l, i) order by i)
  || pg_temp.ck_fixture_wallets() || (select w from pg_temp.t32_fixture),
  array['m50@K=2', 'm52@K=15', 'm55@K=3', 'm56@K=0', 'm58@K=2', 'm59@K=2']
  || (select w from pg_temp.t32_fixture) || (select w from pg_temp.t32_fixture),
  'balances: accepted −1 each, refused wallets unchanged; fixture wallets unchanged');

reset role;
select * from finish();
rollback;
