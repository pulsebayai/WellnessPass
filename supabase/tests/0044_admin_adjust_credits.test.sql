-- 07 step A3 (M2 part 6): public.admin_adjust_credits, the only writer of `adjustment` ledger entries (D-63; spec
-- AC-1, AC-2, AC-3 writes and refusals, AC-4 SQL half, AC-5 sequential half; Test strategy §3 rows 1–5).
-- Spec: Data model → M2 "public.admin_adjust_credits" steps 0–7 (check order of step 3, stored vs not stored codes,
-- lock order idempotency key → membership FOR UPDATE → center FOR SHARE, one credit.adjusted audit row).
-- Signature: public.admin_adjust_credits(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--     p_membership_id uuid, p_quantity integer, p_reason text, p_visit_id uuid) returns jsonb
-- Responses (asserted as exact jsonb): ok {ok:true, entryId, balance, visitId}; refusals {ok:false, code} plus
--   would_go_negative {balance}, not_refundable {visitStatus}, already_refunded {entryId}.
--   Not stored (no idempotency row): invalid_request, pin_change_required, forbidden, not_found, center_inactive
--   (platform admin, before the claim), invalid_quantity, reason_required, invalid_visit.
--   Stored ('ledger.adjust'): ok, would_go_negative, not_refundable, already_refunded (center_inactive after the claim
--   is the A7 race (e)).
-- Harness (0035 pattern, H-4): every call runs as service_role with service-role claims (as console-admin), then, as
-- the owner, `set constraints all immediate` + `all deferred`, so the deferred credit_ledger_adjustment_complete
-- (A2) checks every write on its line. pg_temp.c44raw records the response and the row deltas of the call
-- (credit_ledger, credit_ledger_notes, audit_events, idempotency_keys; this file is the only session, so the deltas
-- are exact) in pg_temp.r44. A call that raises (42883 while the function is missing) is {"raised": sqlstate, …},
-- its effects rolled back: one not-ok line, never a file abort.
-- Fixtures: test-utils/isolation_prelude_04.psql (03 personas: M@A 15, M2@A 3 paused, MAB@A 0, MAB@B 5, MC@C 11
-- (C inactive); staff S@A; center admins CA@A, CB@B, CC@C (C inactive); platform admin PA; T pending PIN). seed04()
-- is NOT called. Added here (+91 90000 044xx, in-transaction, rolled back, H-1): N1–N7 members at A with an opening
-- balance (N1 3, N2 200, N3–N7 5), the own memberships m:CA@A and m:PA@A (D-41), menus e2e-t44-* at A and B.
-- Visits are built by the real writers (setup line): member_check_in, queue_advance_order, queue_cancel_visit and
-- private.close_stale_visits() (timezone trick, 05 §8: a check-in at Pacific/Pago_Pago, then the center moves to
-- Pacific/Kiritimati): V3 completed (N3), V4 cancelled staff_cancelled (N4), V5 cancelled day_closed (N5), V6 active
-- (N6), V7 cancelled + staff refund (N7), VB active at B (MAB@B). Reasons carry 'E2E t44'. Fixture wallets untouched.
--
-- Red before A3 (expected, CI db): the catalog line (no such function) and every line that reads a response or a
-- write: the response is {"raised":"42883","message":"function public.admin_adjust_credits(uuid, uuid, text, uuid,
-- uuid, integer, text, uuid) does not exist"}, the stored-code deltas show idem=0, the facts lines find no row.
-- Green before A3 (guards, listed in the handoff): the setup line (05 writers only) and every "nothing written" delta
-- line of a not-stored refusal or a replay (0 rows either way).
begin;
create extension if not exists pgtap with schema extensions;
select plan(63);

\ir test-utils/isolation_prelude_04.psql

-- extra personas N1–N7 (+91 90000 044xx, H-1) ----------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone)
select format('00000000-0000-4000-8000-0000000440%s', lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       format('u-44%s@users.wellnesspass.invalid', lpad(n::text, 2, '0')), format('9190000044%s', lpad(n::text, 2, '0'))
  from generate_series(1, 7) as g(n);
insert into public.profiles (id, display_name, phone_e164)
select format('00000000-0000-4000-8000-0000000440%s', lpad(n::text, 2, '0'))::uuid, format('E2E T44 Member %s', n),
       format('+9190000044%s', lpad(n::text, 2, '0'))
  from generate_series(1, 7) as g(n);
insert into public.auth_pins (user_id, pin_hash, must_change_pin)
select format('00000000-0000-4000-8000-0000000440%s', lpad(n::text, 2, '0'))::uuid, 'x', false
  from generate_series(1, 7) as g(n);
-- N1–N7 at A (consent by CA, as the 03 prelude); display name ≠ profile name
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
   consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
select format('00000000-0000-4000-8000-0000000441%s', lpad(n::text, 2, '0'))::uuid,
       format('00000000-0000-4000-8000-0000000440%s', lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-0000000c3001', format('+9190000044%s', lpad(n::text, 2, '0')),
       format('E2E T44 Desk N%s', n), 'active', null, now(), '00000000-0000-4000-8000-000000003006',
       'center_admin', 'r1-draft', '00000000-0000-4000-8000-000000003006'
  from generate_series(1, 7) as g(n);
-- D-41: CA's own membership at A (attached by PA) and PA's own membership at A (attached by CA)
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
   consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
values
  ('00000000-0000-4000-8000-000000044108', '00000000-0000-4000-8000-000000003006', '00000000-0000-4000-8000-0000000c3001',
   '+919000003006', 'E2E T44 Desk CA', 'active', null, now(), '00000000-0000-4000-8000-000000003008', 'platform_admin',
   'r1-draft', '00000000-0000-4000-8000-000000003008'),
  ('00000000-0000-4000-8000-000000044109', '00000000-0000-4000-8000-000000003008', '00000000-0000-4000-8000-0000000c3001',
   '+919000003008', 'E2E T44 Desk PA', 'active', null, now(), '00000000-0000-4000-8000-000000003006', 'center_admin',
   'r1-draft', '00000000-0000-4000-8000-000000003006');
-- opening balances (one statement per row, as the 03 prelude): N1 3, N2 200, N3–N7 5
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044101', '00000000-0000-4000-8000-000000044001', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 3);
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044102', '00000000-0000-4000-8000-000000044002', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 200);
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044103', '00000000-0000-4000-8000-000000044003', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044104', '00000000-0000-4000-8000-000000044004', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044105', '00000000-0000-4000-8000-000000044005', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044106', '00000000-0000-4000-8000-000000044006', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000044107', '00000000-0000-4000-8000-000000044007', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
-- menus at A and B (top level, owner)
insert into public.menu_items (id, center_id, kind, code, label, sort_order) values
  ('00000000-0000-4000-8000-0000000a4401', '00000000-0000-4000-8000-0000000c3001', 'tea_flavor',      'e2e-t44-ginger',  'E2E T44 Ginger',  1),
  ('00000000-0000-4000-8000-0000000a4402', '00000000-0000-4000-8000-0000000c3001', 'tea_temperature', 'e2e-t44-hot',     'E2E T44 Hot',     1),
  ('00000000-0000-4000-8000-0000000a4403', '00000000-0000-4000-8000-0000000c3001', 'shake',           'e2e-t44-vanilla', 'E2E T44 Vanilla', 1),
  ('00000000-0000-4000-8000-0000000a4411', '00000000-0000-4000-8000-0000000c3002', 'tea_flavor',      'e2e-t44-ginger',  'E2E T44 Ginger',  1),
  ('00000000-0000-4000-8000-0000000a4412', '00000000-0000-4000-8000-0000000c3002', 'tea_temperature', 'e2e-t44-hot',     'E2E T44 Hot',     1),
  ('00000000-0000-4000-8000-0000000a4413', '00000000-0000-4000-8000-0000000c3002', 'shake',           'e2e-t44-vanilla', 'E2E T44 Vanilla', 1);

insert into pg_temp.iso_fx (label, id) values
  ('N1', '00000000-0000-4000-8000-000000044001'), ('N2', '00000000-0000-4000-8000-000000044002'),
  ('N3', '00000000-0000-4000-8000-000000044003'), ('N4', '00000000-0000-4000-8000-000000044004'),
  ('N5', '00000000-0000-4000-8000-000000044005'), ('N6', '00000000-0000-4000-8000-000000044006'),
  ('N7', '00000000-0000-4000-8000-000000044007'),
  ('m:N1@A', '00000000-0000-4000-8000-000000044101'), ('m:N2@A', '00000000-0000-4000-8000-000000044102'),
  ('m:N3@A', '00000000-0000-4000-8000-000000044103'), ('m:N4@A', '00000000-0000-4000-8000-000000044104'),
  ('m:N5@A', '00000000-0000-4000-8000-000000044105'), ('m:N6@A', '00000000-0000-4000-8000-000000044106'),
  ('m:N7@A', '00000000-0000-4000-8000-000000044107'),
  ('m:CA@A', '00000000-0000-4000-8000-000000044108'), ('m:PA@A', '00000000-0000-4000-8000-000000044109'),
  ('mi44:A:tea', '00000000-0000-4000-8000-0000000a4401'), ('mi44:A:hot', '00000000-0000-4000-8000-0000000a4402'),
  ('mi44:A:shake', '00000000-0000-4000-8000-0000000a4403'),
  ('mi44:B:tea', '00000000-0000-4000-8000-0000000a4411'), ('mi44:B:hot', '00000000-0000-4000-8000-0000000a4412'),
  ('mi44:B:shake', '00000000-0000-4000-8000-0000000a4413'),
  ('x:unknown44', '00000000-0000-4000-8000-0000000f44ff');

-- helpers -----------------------------------------------------------------------------------------------------------
-- null-safe label lookup (a missing label is null, never an abort)
create function pg_temp.id44(p text) returns uuid language sql stable as $$
  select f.id from pg_temp.iso_fx f where f.label = p $$;
-- request key n → fixed uuid; request hash n → 64 lowercase hex (sha256), as console-admin sends
create function pg_temp.k44(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9440-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h44(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t44-request-' || p_n, 'UTF8')), 'hex') $$;
create function pg_temp.err44(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;

create temp table r44 (label text primary key, actor uuid, key uuid, body jsonb, delta text);

create function pg_temp.cnt44() returns int[] language sql stable as $$
  select array[(select count(*)::int from public.credit_ledger), (select count(*)::int from public.credit_ledger_notes),
               (select count(*)::int from public.audit_events), (select count(*)::int from public.idempotency_keys)] $$;

-- one admin_adjust_credits call as service_role (service-role claims), deferred checks forced as the owner (H-4);
-- any error → {"raised": sqlstate, "message": …}, the call's effects rolled back. Records body + row deltas in r44.
create function pg_temp.c44raw(p_label text, p_actor uuid, p_key uuid, p_hash text, p_center uuid, p_m uuid,
                               p_qty int, p_reason text, p_visit uuid) returns jsonb language plpgsql as $$
declare r jsonb; b int[]; a int[];
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  b := pg_temp.cnt44();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute format('select public.admin_adjust_credits(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::integer, %L::text, %L::uuid)',
                   p_actor, p_key, p_hash, p_center, p_m, p_qty, p_reason, p_visit) into r;
    perform set_config('role', 'none', true);
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  a := pg_temp.cnt44();
  insert into pg_temp.r44 (label, actor, key, body, delta)
  values (p_label, p_actor, p_key, r,
          format('ledger=%s notes=%s audit=%s idem=%s', a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4]));
  return r;
end $$;

-- by label: actor, key n (hash n unless p_hash_n), center, membership, quantity, reason, visit
create function pg_temp.c44(p_label text, p_actor text, p_n int, p_center text, p_m text, p_qty int, p_reason text,
                            p_visit text default null, p_hash_n int default null) returns jsonb language sql as $$
  select pg_temp.c44raw(p_label, pg_temp.id44(p_actor), pg_temp.k44(p_n), pg_temp.h44(coalesce(p_hash_n, p_n)),
                        pg_temp.id44(p_center), pg_temp.id44(p_m), p_qty, p_reason, pg_temp.id44(p_visit)) $$;

create function pg_temp.b44(p_label text) returns jsonb language sql stable as $$
  select r.body from pg_temp.r44 r where r.label = p_label $$;
create function pg_temp.d44(p_label text) returns text language sql stable as $$
  select r.delta from pg_temp.r44 r where r.label = p_label $$;
create function pg_temp.e44(p_label text) returns uuid language plpgsql stable as $$
begin
  return (select r.body ->> 'entryId' from pg_temp.r44 r where r.label = p_label)::uuid;
exception when others then
  return null;
end $$;

-- the rows of one recorded call: its ledger entry (by the response's entryId), the notes row of that entry, the
-- audit rows with request_id = the key, the idempotency row (actor, key)
create function pg_temp.f44(p_label text) returns jsonb language plpgsql as $$
declare r record; v_e uuid := pg_temp.e44(p_label);
begin
  perform set_config('role', 'none', true);
  select * into r from pg_temp.r44 x where x.label = p_label;
  return jsonb_build_object(
    'ledger', (select jsonb_build_object('membership_id', e.membership_id, 'user_id', e.user_id, 'center_id', e.center_id,
                                         'entry_type', e.entry_type, 'quantity', e.quantity, 'visit_id', e.visit_id,
                                         'subscription_id', e.subscription_id, 'voids_entry_id', e.voids_entry_id,
                                         'order_ref', e.order_ref)
                 from public.credit_ledger e where e.id = v_e),
    'notes', (select jsonb_agg(jsonb_build_object('user_id', n.user_id, 'center_id', n.center_id, 'reason', n.reason,
                                                  'actor_id', n.actor_id, 'actor_role', n.actor_role,
                                                  'request_id', n.request_id))
                from public.credit_ledger_notes n where n.entry_id = v_e),
    'audit', (select jsonb_agg(jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                                  'object_type', a.object_type, 'object_id', a.object_id,
                                                  'center_id', a.center_id, 'reason', a.reason, 'before', a.before,
                                                  'after', a.after))
                from public.audit_events a where a.request_id = r.key),
    'idem', (select jsonb_build_object('action', i.action, 'response', i.response)
               from public.idempotency_keys i where i.actor_id = r.actor and i.key = r.key));
end $$;

-- the expected rows (spec AC-1 / AC-3 / M2 step 6): one adjustment of the membership, one notes row (trimmed reason,
-- actor, actor_role, request_id), one credit.adjusted audit row with before {balance} and after {membership_id,
-- entry_type, quantity, visit_id, token_no, balance_after}, the idempotency row 'ledger.adjust' storing the response
create function pg_temp.xf44(p_label text, p_m text, p_qty int, p_visit text, p_reason text, p_role text,
                             p_before int, p_after int) returns jsonb language plpgsql as $$
declare r record; m record; v_e uuid := pg_temp.e44(p_label); v_tok int;
begin
  perform set_config('role', 'none', true);
  select * into r from pg_temp.r44 x where x.label = p_label;
  select * into m from public.center_memberships cm where cm.id = pg_temp.id44(p_m);
  v_tok := (select v.token_no from public.visits v where v.id = pg_temp.id44(p_visit));
  return jsonb_build_object(
    'ledger', jsonb_build_object('membership_id', m.id, 'user_id', m.user_id, 'center_id', m.center_id,
                                 'entry_type', 'adjustment', 'quantity', p_qty, 'visit_id', pg_temp.id44(p_visit),
                                 'subscription_id', null, 'voids_entry_id', null, 'order_ref', null),
    'notes', jsonb_build_array(jsonb_build_object('user_id', m.user_id, 'center_id', m.center_id, 'reason', p_reason,
                                                  'actor_id', r.actor, 'actor_role', p_role, 'request_id', r.key)),
    'audit', jsonb_build_array(jsonb_build_object(
               'actor_id', r.actor, 'actor_role', p_role, 'action', 'credit.adjusted', 'object_type', 'ledger_entry',
               'object_id', v_e, 'center_id', m.center_id, 'reason', p_reason,
               'before', jsonb_build_object('balance', p_before),
               'after', jsonb_build_object('membership_id', m.id, 'entry_type', 'adjustment', 'quantity', p_qty,
                                           'visit_id', pg_temp.id44(p_visit), 'token_no', v_tok,
                                           'balance_after', p_after))),
    'idem', jsonb_build_object('action', 'ledger.adjust', 'response', r.body));
end $$;

-- setup writers (05/04 functions as service_role; H-4 forced): any error → {"raised": …}
create function pg_temp.svc44(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'none', true);
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

-- member_check_in of user p_user at center p_c ('A' | 'B'); registers v44:<label>, o44:<label>:tea / :shake
create function pg_temp.ci44(p_user text, p_n int, p_c text, p_label text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  r := pg_temp.svc44(format(
    'select public.member_check_in(%L::uuid, %L::uuid, %L::text, %L, %L::uuid, false, %L::uuid, %L::uuid, null::integer)',
    pg_temp.id44(p_user), pg_temp.k44(p_n), pg_temp.h44(p_n), case p_c when 'A' then 'e2e-iso3-a' else 'e2e-iso3-b' end,
    pg_temp.id44('mi44:' || p_c || ':tea'), pg_temp.id44('mi44:' || p_c || ':hot'), pg_temp.id44('mi44:' || p_c || ':shake')));
  if coalesce((r ->> 'ok')::boolean, false) then
    insert into pg_temp.iso_fx (label, id) values
      (p_label, (r ->> 'visitId')::uuid),
      (p_label || ':tea', (r -> 'tea' ->> 'orderId')::uuid),
      (p_label || ':shake', (r -> 'shake' ->> 'orderId')::uuid);
  end if;
  return r;
end $$;

create function pg_temp.adv44(p_n int, p_order text, p_expected text) returns jsonb language sql as $$
  select pg_temp.svc44(format(
    'select public.queue_advance_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.order_state)',
    pg_temp.id44('S'), pg_temp.k44(p_n), pg_temp.h44(p_n), pg_temp.id44(p_order), p_expected)) $$;
-- 11 A5 (E-5): queued is left only through public.queue_start_order (S becomes the owner; S then steps through ready)
create function pg_temp.st44(p_n int, p_order text) returns jsonb language sql as $$
  select pg_temp.svc44(format('select public.queue_start_order(%L::uuid, %L::uuid, %L::text, %L::uuid)',
    pg_temp.id44('S'), pg_temp.k44(p_n), pg_temp.h44(p_n), pg_temp.id44(p_order))) $$;
create function pg_temp.cancel44(p_n int, p_visit text, p_refund boolean) returns jsonb language sql as $$
  select pg_temp.svc44(format(
    'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
    pg_temp.id44('S'), pg_temp.k44(p_n), pg_temp.h44(p_n), pg_temp.id44(p_visit), 'E2E t44 setup cancel', p_refund)) $$;

-- builds V3..V7 and VB through the real writers; 'ok' or the first failure
create function pg_temp.setup44() returns text language plpgsql as $$
declare r jsonb; v_tz text; v_n int; v_shape text;
begin
  perform set_config('role', 'none', true);
  -- V5: check-in at A as a Pacific/Pago_Pago center, A moves to Pacific/Kiritimati, the scheduled close ends it
  select c.timezone into v_tz from public.centers c where c.id = pg_temp.id44('A');
  update public.centers set timezone = 'Pacific/Pago_Pago' where id = pg_temp.id44('A');
  r := pg_temp.ci44('N5', 905, 'A', 'v44:5');
  if not coalesce((r ->> 'ok')::boolean, false) then return 'check-in N5: ' || r::text; end if;
  update public.centers set timezone = 'Pacific/Kiritimati' where id = pg_temp.id44('A');
  v_n := private.close_stale_visits();
  if v_n <> 1 then return 'close_stale_visits closed ' || v_n; end if;
  update public.centers set timezone = v_tz where id = pg_temp.id44('A');
  -- V3: served to the end (visit completed / served)
  r := pg_temp.ci44('N3', 903, 'A', 'v44:3');
  if not coalesce((r ->> 'ok')::boolean, false) then return 'check-in N3: ' || r::text; end if;
  r := pg_temp.st44(931, 'v44:3:tea');               if r ->> 'ok' is distinct from 'true' then return 'start 931: ' || r::text; end if;
  r := pg_temp.adv44(932, 'v44:3:tea', 'preparing'); if r ->> 'ok' is distinct from 'true' then return 'adv 932: ' || r::text; end if;
  r := pg_temp.adv44(936, 'v44:3:tea', 'ready');     if r ->> 'ok' is distinct from 'true' then return 'adv 936: ' || r::text; end if;
  r := pg_temp.adv44(933, 'v44:3:tea', 'served');    if r ->> 'ok' is distinct from 'true' then return 'adv 933: ' || r::text; end if;
  r := pg_temp.st44(934, 'v44:3:shake');             if r ->> 'ok' is distinct from 'true' then return 'start 934: ' || r::text; end if;
  r := pg_temp.adv44(935, 'v44:3:shake', 'preparing'); if r ->> 'ok' is distinct from 'true' then return 'adv 935: ' || r::text; end if;
  r := pg_temp.adv44(937, 'v44:3:shake', 'ready');   if r ->> 'ok' is distinct from 'true' then return 'adv 937: ' || r::text; end if;
  -- V4: staff cancel, no refund
  r := pg_temp.ci44('N4', 904, 'A', 'v44:4');
  if not coalesce((r ->> 'ok')::boolean, false) then return 'check-in N4: ' || r::text; end if;
  r := pg_temp.cancel44(941, 'v44:4', false); if r ->> 'ok' is distinct from 'true' then return 'cancel 941: ' || r::text; end if;
  -- V6: stays active
  r := pg_temp.ci44('N6', 906, 'A', 'v44:6');
  if not coalesce((r ->> 'ok')::boolean, false) then return 'check-in N6: ' || r::text; end if;
  -- V7: staff cancel with refund (the refund entry is e44:7:refund)
  r := pg_temp.ci44('N7', 907, 'A', 'v44:7');
  if not coalesce((r ->> 'ok')::boolean, false) then return 'check-in N7: ' || r::text; end if;
  r := pg_temp.cancel44(971, 'v44:7', true); if r ->> 'ok' is distinct from 'true' then return 'cancel 971: ' || r::text; end if;
  insert into pg_temp.iso_fx (label, id) values ('e44:7:refund', (r ->> 'refundEntryId')::uuid);
  -- VB: MAB checks in at B (a visit of another membership at another center)
  r := pg_temp.ci44('MAB', 908, 'B', 'v44:B');
  if not coalesce((r ->> 'ok')::boolean, false) then return 'check-in MAB@B: ' || r::text; end if;
  select string_agg(format('%s=%s/%s', x.label, v.status, coalesce(v.end_reason::text, '-')), ' ' order by x.label)
    into v_shape
    from (values ('v44:3'), ('v44:4'), ('v44:5'), ('v44:6'), ('v44:7'), ('v44:B')) as x(label)
    join public.visits v on v.id = pg_temp.id44(x.label);
  if v_shape is distinct from
     'v44:3=completed/served v44:4=cancelled/staff_cancelled v44:5=cancelled/day_closed v44:6=active/- v44:7=cancelled/staff_cancelled v44:B=active/-' then
    return 'visit shapes: ' || coalesce(v_shape, '<none>');
  end if;
  return 'ok';
end $$;

-- ===================================================================================================================
-- Catalog (1)
select is(
  (select format('%s|%s|%s', p.prosecdef, 'search_path=""' = any (p.proconfig), p.prorettype::regtype::text)
     from pg_proc p
    where p.oid = to_regprocedure('public.admin_adjust_credits(uuid,uuid,text,uuid,uuid,integer,text,uuid)')),
  't|t|jsonb',
  'M2 part 6: public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid) exists: SECURITY DEFINER, search_path '''', returns jsonb');

-- Setup (1, guard: 04/05 writers only)
select is(pg_temp.setup44(), 'ok',
  'setup: V3 completed/served, V4 cancelled/staff_cancelled, V5 cancelled/day_closed (close_stale_visits, timezone trick), V6 active, V7 cancelled + refund, VB active at B — all through the real 04/05 writers');

-- ===================================================================================================================
-- AC-1 adjust up (11)
select is(pg_temp.c44('ac1:ca:m', 'CA', 1, 'A', 'm:M@A', 1, 'E2E t44 plain +1') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 16, 'visitId', null),
  'AC-1 CA@A +1 on active M@A (15) → {ok:true, entryId, balance:16, visitId:null}');
select is(pg_temp.d44('ac1:ca:m'), 'ledger=1 notes=1 audit=1 idem=1',
  'AC-1 CA@A +1: exactly 1 ledger, 1 notes, 1 audit and 1 idempotency row');
select is(pg_temp.f44('ac1:ca:m'), pg_temp.xf44('ac1:ca:m', 'm:M@A', 1, null, 'E2E t44 plain +1', 'center_admin', 15, 16),
  'AC-1 CA@A +1 rows: adjustment +1 (visit null), notes (reason, CA, center_admin, request_id), credit.adjusted audit (before {balance 15}, after {…, balance_after 16}), idempotency ledger.adjust = response');
select is(pg_temp.c44('ac1:ca:paused', 'CA', 2, 'A', 'm:M2@A', 37, 'E2E t44 paused +37') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 40, 'visitId', null),
  'AC-1 CA@A +37 on paused M2@A (3) → ok, balance 40 (paused allowed, O-1)');
select is(pg_temp.d44('ac1:ca:paused'), 'ledger=1 notes=1 audit=1 idem=1',
  'AC-1 paused +37: exactly 1 ledger, 1 notes, 1 audit and 1 idempotency row');
select is(pg_temp.f44('ac1:ca:paused'), pg_temp.xf44('ac1:ca:paused', 'm:M2@A', 37, null, 'E2E t44 paused +37', 'center_admin', 3, 40),
  'AC-1 paused +37 rows: adjustment +37, notes, credit.adjusted audit (3 → 40), idempotency row');
select is(pg_temp.c44('ac1:ca:100', 'CA', 3, 'A', 'm:M@A', 100, 'E2E t44 upper bound') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 116, 'visitId', null),
  'AC-1 CA@A +100 (upper bound) on M@A (16) → ok, balance 116');
select is(pg_temp.d44('ac1:ca:100'), 'ledger=1 notes=1 audit=1 idem=1',
  'AC-1 +100: exactly 1 ledger, 1 notes, 1 audit and 1 idempotency row');
select is(pg_temp.c44('ac1:pa', 'PA', 4, 'A', 'm:M@A', 1, 'E2E t44 platform +1') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 117, 'visitId', null),
  'AC-1 PA +1 on M@A (116) → ok, balance 117');
select is(pg_temp.f44('ac1:pa'), pg_temp.xf44('ac1:pa', 'm:M@A', 1, null, 'E2E t44 platform +1', 'platform_admin', 116, 117),
  'AC-1 PA +1 rows: notes and audit actor_role platform_admin (116 → 117)');
select is(pg_temp.d44('ac1:pa'), 'ledger=1 notes=1 audit=1 idem=1',
  'AC-1 PA +1: exactly 1 ledger, 1 notes, 1 audit and 1 idempotency row');

-- AC-1 reason trim with the 05 JS-trim set (3)
select is(pg_temp.c44('ac1:trim:short', 'CA', 5, 'A', 'm:M@A', 1, E'\t\u00A0ok\uFEFF'),
          pg_temp.err44('reason_required'),
  'AC-1 reason TAB+NBSP "ok" U+FEFF → 400 reason_required (the 05 JS-trim set removes TAB, NBSP and U+FEFF: 2 chars left; untrimmed it would be 5)');
select is(pg_temp.c44('ac1:trim:long', 'CA', 6, 'A', 'm:M@A', 2, E'\t E2E t44 Member left﻿ ') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 119, 'visitId', null),
  'AC-1 reason TAB+NBSP "E2E t44 Member left" U+FEFF+space → accepted (+2, balance 119)');
select is(pg_temp.f44('ac1:trim:long'), pg_temp.xf44('ac1:trim:long', 'm:M@A', 2, null, 'E2E t44 Member left', 'center_admin', 117, 119),
  'AC-1 trimmed reason stored as "E2E t44 Member left" in notes and audit (05 JS-trim set)');

-- ===================================================================================================================
-- AC-2 adjust down / would_go_negative (9)
select is(pg_temp.c44('ac2:neg', 'CA', 11, 'A', 'm:N1@A', -4, 'E2E t44 paper card -4'),
          jsonb_build_object('ok', false, 'code', 'would_go_negative', 'balance', 3),
  'AC-2 CA −4 on N1@A (balance 3) → {ok:false, code:would_go_negative, balance:3}');
select is(pg_temp.d44('ac2:neg'), 'ledger=0 notes=0 audit=0 idem=1',
  'AC-2 would_go_negative is stored (1 idempotency row) and nothing else is written');
select is(pg_temp.c44('ac2:neg:replay', 'CA', 11, 'A', 'm:N1@A', -4, 'E2E t44 paper card -4'), pg_temp.b44('ac2:neg'),
  'AC-2 replay of the same key and body → the stored would_go_negative body, identical');
select is(pg_temp.d44('ac2:neg:replay'), 'ledger=0 notes=0 audit=0 idem=0',
  'AC-2 replay writes nothing (guard)');
select is(pg_temp.c44('ac2:zero', 'CA', 12, 'A', 'm:N1@A', -3, 'E2E t44 paper card -3') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 0, 'visitId', null),
  'AC-2 CA −3 on N1@A (balance 3) → ok, balance 0 (never below 0, but 0 is allowed)');
select is(pg_temp.f44('ac2:zero'), pg_temp.xf44('ac2:zero', 'm:N1@A', -3, null, 'E2E t44 paper card -3', 'center_admin', 3, 0),
  'AC-2 −3 rows: adjustment −3, notes, credit.adjusted audit (3 → 0), idempotency row');
select is(jsonb_build_array(
            pg_temp.c44('ac2:-100', 'CA', 13, 'A', 'm:N2@A', -100, 'E2E t44 lower bound') - 'entryId',
            pg_temp.c44('ac2:+100', 'CA', 14, 'A', 'm:N2@A', 100, 'E2E t44 back up') - 'entryId'),
          jsonb_build_array(jsonb_build_object('ok', true, 'balance', 100, 'visitId', null),
                            jsonb_build_object('ok', true, 'balance', 200, 'visitId', null)),
  'AC-2 bounds: −100 on N2@A (200) → ok 100; +100 → ok 200');
select is(jsonb_build_array(
            pg_temp.c44('q:-101', 'CA', 15, 'A', 'm:N2@A', -101, 'E2E t44 bounds'),
            pg_temp.c44('q:101', 'CA', 16, 'A', 'm:N2@A', 101, 'E2E t44 bounds'),
            pg_temp.c44('q:0', 'CA', 17, 'A', 'm:N2@A', 0, 'E2E t44 bounds'),
            pg_temp.c44('q:null', 'CA', 18, 'A', 'm:N2@A', null, 'E2E t44 bounds')),
          jsonb_build_array(pg_temp.err44('invalid_quantity'), pg_temp.err44('invalid_quantity'),
                            pg_temp.err44('invalid_quantity'), pg_temp.err44('invalid_quantity')),
  'AC-2 / AC-4 quantity −101, 101, 0, null → invalid_quantity');
select is(array[pg_temp.d44('q:-101'), pg_temp.d44('q:101'), pg_temp.d44('q:0'), pg_temp.d44('q:null')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[4]),
  'AC-2 / AC-4 invalid_quantity is not stored and writes nothing (guard)');

-- ===================================================================================================================
-- AC-3 adjustment for a visit (18)
select is(pg_temp.c44('ac3:completed', 'CA', 21, 'A', 'm:N3@A', 1, 'E2E t44 shake served twice', 'v44:3') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 5, 'visitId', pg_temp.id44('v44:3')),
  'AC-3 CA +1 linked to N3''s completed visit V3 (balance 4) → {ok:true, entryId, balance:5, visitId:V3}');
select is(pg_temp.f44('ac3:completed'),
          pg_temp.xf44('ac3:completed', 'm:N3@A', 1, 'v44:3', 'E2E t44 shake served twice', 'center_admin', 4, 5),
  'AC-3 completed visit rows: adjustment +1 with visit_id V3, notes, credit.adjusted audit with after.visit_id V3 and after.token_no = V3''s token');
select is(pg_temp.d44('ac3:completed'), 'ledger=1 notes=1 audit=1 idem=1',
  'AC-3 completed visit: exactly 1 ledger, 1 notes, 1 audit and 1 idempotency row');
select is(pg_temp.c44('ac3:cancelled', 'CA', 22, 'A', 'm:N4@A', 1, 'E2E t44 late credit back', 'v44:4') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 5, 'visitId', pg_temp.id44('v44:4')),
  'AC-3 CA +1 linked to N4''s staff-cancelled visit V4 (no refund) → ok, balance 5');
select is(pg_temp.f44('ac3:cancelled'),
          pg_temp.xf44('ac3:cancelled', 'm:N4@A', 1, 'v44:4', 'E2E t44 late credit back', 'center_admin', 4, 5),
  'AC-3 staff-cancelled visit rows: adjustment +1 with visit_id V4, token in the audit row');
select is(pg_temp.c44('ac3:dayclosed', 'PA', 23, 'A', 'm:N5@A', 1, 'E2E t44 no-show next morning', 'v44:5') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 5, 'visitId', pg_temp.id44('v44:5')),
  'AC-3 PA +1 linked to N5''s day_closed visit V5 → ok, balance 5');
select is(pg_temp.f44('ac3:dayclosed'),
          pg_temp.xf44('ac3:dayclosed', 'm:N5@A', 1, 'v44:5', 'E2E t44 no-show next morning', 'platform_admin', 4, 5),
  'AC-3 day_closed visit rows: adjustment +1 with visit_id V5, actor_role platform_admin');
select is(pg_temp.c44('ac3:active', 'CA', 24, 'A', 'm:N6@A', 1, 'E2E t44 still queued', 'v44:6'),
          jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', 'active'),
  'AC-3 linked to N6''s ACTIVE visit V6 → {ok:false, code:not_refundable, visitStatus:active}');
select is(pg_temp.d44('ac3:active'), 'ledger=0 notes=0 audit=0 idem=1',
  'AC-3 not_refundable is stored (1 idempotency row), nothing else written');
select is(pg_temp.c44('ac3:active:replay', 'CA', 24, 'A', 'm:N6@A', 1, 'E2E t44 still queued', 'v44:6'),
          pg_temp.b44('ac3:active'),
  'AC-3 replay of the not_refundable key → identical stored body');
select is(pg_temp.c44('ac3:refunded', 'CA', 25, 'A', 'm:N7@A', 1, 'E2E t44 already refunded', 'v44:7'),
          jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.id44('e44:7:refund')),
  'AC-3 linked to N7''s visit V7 already refunded by staff → {ok:false, code:already_refunded, entryId: the refund}');
select is(pg_temp.d44('ac3:refunded'), 'ledger=0 notes=0 audit=0 idem=1',
  'AC-3 already_refunded (staff refund) is stored, nothing else written');
select is(pg_temp.c44('ac3:twice', 'CA', 26, 'A', 'm:N3@A', 1, 'E2E t44 second credit back', 'v44:3'),
          jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.e44('ac3:completed')),
  'AC-3 a second adjustment naming V3 (new key) → {ok:false, code:already_refunded, entryId: the first adjustment}');
select is(pg_temp.d44('ac3:twice'), 'ledger=0 notes=0 audit=0 idem=1',
  'AC-3 second adjustment for V3: stored refusal, nothing else written');
select is(jsonb_build_array(
            pg_temp.c44('iv:other', 'CA', 27, 'A', 'm:N3@A', 1, 'E2E t44 wrong visit', 'v44:4'),
            pg_temp.c44('iv:unknown', 'CA', 28, 'A', 'm:N3@A', 1, 'E2E t44 wrong visit', 'x:unknown44'),
            pg_temp.c44('iv:centerB', 'CA', 29, 'A', 'm:N3@A', 1, 'E2E t44 wrong visit', 'v44:B')),
          jsonb_build_array(pg_temp.err44('invalid_visit'), pg_temp.err44('invalid_visit'), pg_temp.err44('invalid_visit')),
  'AC-3 visitId of another membership (V4), unknown, or a visit at another center (VB) → invalid_visit');
select is(array[pg_temp.d44('iv:other'), pg_temp.d44('iv:unknown'), pg_temp.d44('iv:centerB')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[3]),
  'AC-3 invalid_visit: before the claim, no idempotency row, nothing written (guard)');
select is(jsonb_build_array(
            pg_temp.c44('iq:2', 'CA', 30, 'A', 'm:N6@A', 2, 'E2E t44 two back', 'v44:6'),
            pg_temp.c44('iq:-1', 'CA', 31, 'A', 'm:N6@A', -1, 'E2E t44 minus one', 'v44:6')),
          jsonb_build_array(pg_temp.err44('invalid_quantity'), pg_temp.err44('invalid_quantity')),
  'AC-3 quantity 2 or −1 with a visitId → invalid_quantity (exactly +1, A-1)');
select is(array[pg_temp.d44('iq:2'), pg_temp.d44('iq:-1')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[2]),
  'AC-3 invalid_quantity with a visit: nothing written (guard)');

-- ===================================================================================================================
-- AC-4 refusals and authZ at SQL level, step 0 and step 3 order (14)
select is(jsonb_build_array(
            pg_temp.c44raw('ir:actor', null, pg_temp.k44(41), pg_temp.h44(41), pg_temp.id44('A'), pg_temp.id44('m:M@A'), 1, 'E2E t44 shape', null),
            pg_temp.c44raw('ir:key', pg_temp.id44('CA'), null, pg_temp.h44(42), pg_temp.id44('A'), pg_temp.id44('m:M@A'), 1, 'E2E t44 shape', null),
            pg_temp.c44raw('ir:hash', pg_temp.id44('CA'), pg_temp.k44(43), 'abc', pg_temp.id44('A'), pg_temp.id44('m:M@A'), 1, 'E2E t44 shape', null),
            pg_temp.c44raw('ir:nohash', pg_temp.id44('CA'), pg_temp.k44(44), null, pg_temp.id44('A'), pg_temp.id44('m:M@A'), 1, 'E2E t44 shape', null),
            pg_temp.c44raw('ir:center', pg_temp.id44('CA'), pg_temp.k44(45), pg_temp.h44(45), null, pg_temp.id44('m:M@A'), 1, 'E2E t44 shape', null),
            pg_temp.c44raw('ir:membership', pg_temp.id44('CA'), pg_temp.k44(46), pg_temp.h44(46), pg_temp.id44('A'), null, 1, 'E2E t44 shape', null)),
          jsonb_build_array(pg_temp.err44('invalid_request'), pg_temp.err44('invalid_request'), pg_temp.err44('invalid_request'),
                            pg_temp.err44('invalid_request'), pg_temp.err44('invalid_request'), pg_temp.err44('invalid_request')),
  'AC-4 step 0: null actor, null key, malformed hash, null hash, null centerId, null membershipId → invalid_request');
select is(array[pg_temp.d44('ir:actor'), pg_temp.d44('ir:key'), pg_temp.d44('ir:hash'), pg_temp.d44('ir:nohash'),
                pg_temp.d44('ir:center'), pg_temp.d44('ir:membership')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[6]),
  'AC-4 invalid_request: nothing written (guard)');
select is(jsonb_build_array(
            pg_temp.c44('g:T', 'T', 51, 'A', 'm:M@A', 1, 'E2E t44 gate'),
            pg_temp.c44('g:S', 'S', 52, 'A', 'm:M@A', 1, 'E2E t44 gate'),
            pg_temp.c44('g:M', 'M', 53, 'A', 'm:M@A', 1, 'E2E t44 gate'),
            pg_temp.c44('g:CB', 'CB', 54, 'A', 'm:M@A', 1, 'E2E t44 gate'),
            pg_temp.c44('g:CC', 'CC', 55, 'A', 'm:M@A', 1, 'E2E t44 gate')),
          jsonb_build_array(pg_temp.err44('pin_change_required'), pg_temp.err44('forbidden'), pg_temp.err44('forbidden'),
                            pg_temp.err44('forbidden'), pg_temp.err44('forbidden')),
  'AC-4 gate: pending PIN T → pin_change_required; staff S, member M, CB (center admin of B), CC (center admin of inactive C only) → forbidden');
select is(array[pg_temp.d44('g:T'), pg_temp.d44('g:S'), pg_temp.d44('g:M'), pg_temp.d44('g:CB'), pg_temp.d44('g:CC')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[5]),
  'AC-4 gate refusals: not stored, nothing written (guard)');
select is(jsonb_build_array(
            pg_temp.c44('nf:unknown', 'CA', 61, 'A', 'x:unknown44', 1, 'E2E t44 stale page'),
            pg_temp.c44('nf:atB', 'CA', 62, 'A', 'm:MAB@B', 1, 'E2E t44 stale page'),
            pg_temp.c44('nf:centerX', 'CA', 63, 'x:unknown44', 'm:M@A', 1, 'E2E t44 stale page'),
            pg_temp.c44('nf:CB:unknown', 'CB', 64, 'B', 'x:unknown44', 1, 'E2E t44 stale page')),
          jsonb_build_array(pg_temp.err44('not_found'), pg_temp.err44('not_found'), pg_temp.err44('not_found'),
                            pg_temp.err44('not_found')),
  'AC-4 not_found: unknown membership; membership at B with centerId A (D-30 stale page); centerId unknown for M@A; CB with an unknown membership (not_found before the CA check)');
select is(array[pg_temp.d44('nf:unknown'), pg_temp.d44('nf:atB'), pg_temp.d44('nf:centerX'), pg_temp.d44('nf:CB:unknown')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[4]),
  'AC-4 not_found: nothing written (guard)');
select is(jsonb_build_array(
            pg_temp.c44('fb:CA:atB', 'CA', 71, 'B', 'm:MAB@B', 1, 'E2E t44 not my center'),
            pg_temp.c44('fb:CA:own', 'CA', 72, 'A', 'm:CA@A', 1, 'E2E t44 own wallet'),
            pg_temp.c44('fb:PA:own', 'PA', 73, 'A', 'm:PA@A', 1, 'E2E t44 own wallet'),
            pg_temp.c44('fb:CA:own:qty0', 'CA', 74, 'A', 'm:CA@A', 0, 'E2E t44 own wallet'),
            pg_temp.c44('fb:CA:own:noreason', 'CA', 75, 'A', 'm:CA@A', 1, null)),
          jsonb_build_array(pg_temp.err44('forbidden'), pg_temp.err44('forbidden'), pg_temp.err44('forbidden'),
                            pg_temp.err44('forbidden'), pg_temp.err44('forbidden')),
  'AC-4 forbidden: CA at B (not CA''s center); own membership as CA and as PA (D-41); own membership + quantity 0 and own + null reason → forbidden (step-3 order: D-41 before quantity and reason)');
select is(array[pg_temp.d44('fb:CA:atB'), pg_temp.d44('fb:CA:own'), pg_temp.d44('fb:PA:own'), pg_temp.d44('fb:CA:own:qty0'),
                pg_temp.d44('fb:CA:own:noreason')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[5]),
  'AC-4 forbidden: not stored, nothing written (guard)');
select is(jsonb_build_array(
            pg_temp.c44('ci:PA', 'PA', 81, 'C', 'm:MC@C', 1, 'E2E t44 closed center'),
            pg_temp.c44('ci:PA:qty0', 'PA', 82, 'C', 'm:MC@C', 0, 'E2E t44 closed center')),
          jsonb_build_array(pg_temp.err44('center_inactive'), pg_temp.err44('center_inactive')),
  'AC-4 PA at inactive C → center_inactive before the claim (also with quantity 0: the center check comes first)');
select is(array[pg_temp.d44('ci:PA'), pg_temp.d44('ci:PA:qty0')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[2]),
  'AC-4 center_inactive (PA, before the claim): no idempotency row, nothing written (guard)');
select is(jsonb_build_array(
            pg_temp.c44('rr:null', 'CA', 91, 'A', 'm:M@A', 1, null),
            pg_temp.c44('rr:2', 'CA', 92, 'A', 'm:M@A', 1, 'ab'),
            pg_temp.c44('rr:201', 'CA', 93, 'A', 'm:M@A', 1, repeat('x', 201)),
            pg_temp.c44('rr:spaces', 'CA', 94, 'A', 'm:M@A', 1, '   ab   '),
            pg_temp.c44('rr:ideo', 'CA', 95, 'A', 'm:M@A', 1, E'　ab　'),
            pg_temp.c44('rr:qtyfirst', 'CA', 96, 'A', 'm:M@A', 0, null)),
          jsonb_build_array(pg_temp.err44('reason_required'), pg_temp.err44('reason_required'), pg_temp.err44('reason_required'),
                            pg_temp.err44('reason_required'), pg_temp.err44('reason_required'), pg_temp.err44('invalid_quantity')),
  'AC-4 reason null, "ab", 201 chars, "   ab   ", U+3000 "ab" U+3000 → reason_required; quantity 0 with a null reason → invalid_quantity (quantity before reason)');
select is(array[pg_temp.d44('rr:null'), pg_temp.d44('rr:2'), pg_temp.d44('rr:201'), pg_temp.d44('rr:spaces'),
                pg_temp.d44('rr:ideo'), pg_temp.d44('rr:qtyfirst')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[6]),
  'AC-4 reason_required: nothing written (guard)');
select is(pg_temp.c44('rr:200', 'CA', 97, 'A', 'm:M@A', 1, repeat('y', 200)) - 'entryId',
          jsonb_build_object('ok', true, 'balance', 120, 'visitId', null),
  'AC-4 boundary: a 200-char reason is accepted (M@A 119 → 120)');
select is(pg_temp.c44('rr:3', 'CA', 98, 'A', 'm:M@A', -1, ' abc ') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 119, 'visitId', null),
  'AC-4 boundary: a 3-char reason (after trim) is accepted (M@A 120 → 119)');

-- ===================================================================================================================
-- AC-5 idempotent (6)
select is(pg_temp.c44('ac5:first', 'CA', 101, 'A', 'm:N2@A', 5, 'E2E t44 idempotent') - 'entryId',
          jsonb_build_object('ok', true, 'balance', 205, 'visitId', null),
  'AC-5 first call: CA +5 on N2@A (200) → ok, balance 205');
select is(jsonb_build_array(
            pg_temp.c44('ac5:r2', 'CA', 101, 'A', 'm:N2@A', 5, 'E2E t44 idempotent'),
            pg_temp.c44('ac5:r3', 'CA', 101, 'A', 'm:N2@A', 5, 'E2E t44 idempotent'),
            pg_temp.c44('ac5:r4', 'CA', 101, 'A', 'm:N2@A', 5, 'E2E t44 idempotent'),
            pg_temp.c44('ac5:r5', 'CA', 101, 'A', 'm:N2@A', 5, 'E2E t44 idempotent')),
          jsonb_build_array(pg_temp.b44('ac5:first'), pg_temp.b44('ac5:first'), pg_temp.b44('ac5:first'), pg_temp.b44('ac5:first')),
  'AC-5 the same key and body 4 more times (5× sequential) → identical jsonb each time');
select is(array[pg_temp.d44('ac5:first'), pg_temp.d44('ac5:r2'), pg_temp.d44('ac5:r3'), pg_temp.d44('ac5:r4'), pg_temp.d44('ac5:r5')],
          array['ledger=1 notes=1 audit=1 idem=1', 'ledger=0 notes=0 audit=0 idem=0', 'ledger=0 notes=0 audit=0 idem=0',
                'ledger=0 notes=0 audit=0 idem=0', 'ledger=0 notes=0 audit=0 idem=0'],
  'AC-5 5× sequential: one entry, one notes row, one audit row, one idempotency row in total');
select is(pg_temp.f44('ac5:first'), pg_temp.xf44('ac5:first', 'm:N2@A', 5, null, 'E2E t44 idempotent', 'center_admin', 200, 205),
  'AC-5 the one write: adjustment +5, notes, credit.adjusted audit (200 → 205), idempotency row = the first response');
select is(jsonb_build_array(
            pg_temp.c44('ac5:conflict:qty', 'CA', 101, 'A', 'm:N2@A', 6, 'E2E t44 idempotent', null, 1101),
            pg_temp.c44('ac5:conflict:reason', 'CA', 101, 'A', 'm:N2@A', 5, 'E2E t44 other reason', null, 1102)),
          jsonb_build_array(pg_temp.err44('idempotency_conflict'), pg_temp.err44('idempotency_conflict')),
  'AC-5 the same key with another body (other quantity / other reason → other request hash) → idempotency_conflict');
select is(array[pg_temp.d44('ac5:conflict:qty'), pg_temp.d44('ac5:conflict:reason')],
          array_fill('ledger=0 notes=0 audit=0 idem=0'::text, array[2]),
  'AC-5 idempotency_conflict writes nothing (guard)');

select * from finish();
rollback;
