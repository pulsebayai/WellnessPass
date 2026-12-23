-- 07-B guest functions (07-M5, D-65), grown per step (plan-07b P-B1; spec-07b Test strategy §1, §3):
--   part B3 (this part): public.queue_create_guest_visit — AC-B1 (create: rows, audit row, body), AC-B2 (shared
--     token sequence), AC-B3 (refusals at SQL level, in the spec step order, stored or not), AC-B4 (same key + body ×5).
--   part B4 (appended later): guest edges, cancel/refund refusal, close_stale_visits guest branch (AC-B5 writer half,
--     AC-B6, AC-B7). part B5 (appended last): reads (AC-B5 reads, UX-AC-B14).
-- Spec: spec-07b.md "Data model changes" → M5 part 1 (signature, steps 0–7, stored / not stored, audit row, response),
-- AC-B1..AC-B4, Test strategy §3 rows B1–B4 and "Plan-choice pins"; plan-07b.md B3 "Tests first (tester, 15 Dec)".
-- Signature under test:
--   public.queue_create_guest_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--       p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid, p_shake_id uuid) returns jsonb
-- Expected (spec M5 part 1):
--   step 0 invalid_request (null actor / key / hash / center, hash not ^[0-9a-f]{64}$) · 1 replay · 2
--   pin_change_required · 3 forbidden (no active staff/center_admin role at an active center: member, platform admin
--   without a center role, another center's admin, staff of an inactive center, unknown center) → shake_required →
--   invalid_order — none of these stored · 4 claim ('visit.guest') · 5 center FOR SHARE (center_inactive stored), menu
--   (menu_item_unavailable stored), token from the D-46 sequence, visit + 2 orders (user_id null), no ledger row · 6 one
--   visit.guest_created audit row (actor_role = the caller's role at the center) · 7 response, stored.
--   Response 200 {ok, visitId, centerId, tokenNo, serviceDay, acceptedAt, tea{orderId, state 'queued', flavorId,
--   label, temperatureLabel, surprise}, shake{orderId, state 'locked', shakeId, label}} — the 04 body minus centerName
--   and balance; values = the rows written.
-- Row deltas per call ("d"): [Δvisits, Δorders, Δcredit_ledger, Δcredit_ledger_notes, Δaudit_events,
-- Δidempotency_keys]; accept = [1,2,0,0,1,1]; not stored = [0,0,0,0,0,0]; stored refusal = [0,0,0,0,0,1].
-- Calls run as service_role with service-role claims (as queue-action does), then H-4 as the owner: every deferred
-- check forced (`set constraints all immediate`) and deferred again, so a guest visit that breaks visits_complete
-- (one tea, one shake, no ledger row, its visit.guest_created row) fails on that line. Any error (incl. 42883 for the
-- missing function) → {"raised": sqlstate, "message": …} with the call's effects rolled back: a missing function is
-- one not-ok line per case, never a file abort. Row readers that name M4 columns (visits.kind) catch their own errors.
-- No jsonb key order, no row order, no EXPLAIN. "Surprise me" pins only "one of the center's active flavors".
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only; writes nothing on load). pgTAP personas
-- +91 90000 030nn (ck_user): S = u93 (staff at G, H, E, X), CA = u94 (center admin at G), M = u95 (member at G, no
-- role), PA = u98 (platform admin, no center role), CB = u99 (center admin at B), SC = u41 (staff at the inactive C),
-- T = u42 (staff at G, PIN change pending), u96 / u97 (members at H, for the token sequence). Centers (fresh,
-- "E2E G49 …", slugs e2e-g49-*): G Pacific/Kiritimati (UTC+14: the center-local day differs from the UTC date for
-- 14 h of every day), B, H, E (no active tea flavor), X (token cap), C (inactive). Menus "E2E G49 …". Guests have no
-- account: no persona, membership or wallet is written for a guest. In-transaction, rolled back. No fixture user,
-- center or wallet is read or written.
-- Red before B3 (M5 part 1 absent; CI db): every call raises 42883 `function public.queue_create_guest_visit(uuid,
-- uuid, text, uuid, uuid, boolean, uuid, uuid) does not exist` (caught: one not-ok line each, incl. the "nothing
-- written" refusal lines, whose response is {"raised": "42883"}); the AC-B2 line (the guest token is missing); the cap
-- line (42883, not 23514).
begin;
create extension if not exists pgtap with schema extensions;
select plan(76);

\ir test-utils/checkin_prelude_04.psql

-- helpers -----------------------------------------------------------------------------------------------------------
-- persona names → prelude labels
create temp table t49_who (p text primary key, l text not null);
insert into pg_temp.t49_who (p, l) values
  ('S', 'u93'), ('CA', 'u94'), ('M', 'u95'), ('PA', 'u98'), ('CB', 'u99'), ('SC', 'u41'), ('T', 'u42');
-- label (or persona) → id; null when unknown (never raises)
create function pg_temp.fx49(p_label text) returns uuid language sql stable as $$
  select f.id from pg_temp.ck_fx f
   where f.label = coalesce((select w.l from pg_temp.t49_who w where w.p = p_label), p_label) $$;
-- id → label ('<null>' / '<unlabelled>')
create function pg_temp.lbl49(p_id uuid) returns text language sql stable as $$
  select case when p_id is null then '<null>'
              else coalesce((select f.label from pg_temp.ck_fx f where f.id = p_id), '<unlabelled>') end $$;
create function pg_temp.k49(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9049-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h49(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-g49-request-' || p_n, 'UTF8')), 'hex') $$;
-- sorted keys of a jsonb object (null for anything else)
create function pg_temp.keys49(p jsonb) returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'object'
              then array(select k from jsonb_object_keys(p) k order by k collate "C") end $$;
create function pg_temp.tsn49(p timestamptz) returns text language sql stable as $$
  select case when p is null then 'null' when p = now() then 'now' else 'old' end $$;

-- SQL text of one queue_create_guest_visit call (typed literals; nulls allowed everywhere)
create function pg_temp.gq49(p_actor uuid, p_key uuid, p_hash text, p_center uuid, p_tea uuid, p_surprise boolean,
                             p_temp uuid, p_shake uuid) returns text language sql immutable as $$
  select format('select public.queue_create_guest_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, '
                '%L::boolean, %L::uuid, %L::uuid)',
                p_actor, p_key, p_hash, p_center, p_tea, p_surprise, p_temp, p_shake) $$;
-- item argument: null → null; 'UNKNOWN' → an id nothing has; 'X:key' → that label; 'key' → '<center>:key'
create function pg_temp.itm49(p_center text, p_item text) returns uuid language sql stable as $$
  select case when p_item is null then null
              when p_item = 'UNKNOWN' then '00000000-0000-4000-8000-0000000c49ff'::uuid
              when position(':' in p_item) > 0 then pg_temp.fx49(p_item)
              else pg_temp.fx49(p_center || ':' || p_item) end $$;
-- by labels: actor persona, key n, center label ('UNKNOWN' → an id no center has), tea / temperature / shake item,
-- surprise; hash n defaults to key n
create function pg_temp.g49(p_actor text, p_key int, p_center text, p_tea text, p_surprise boolean, p_temp text,
                            p_shake text, p_hash int default null) returns text language sql stable as $$
  select pg_temp.gq49(pg_temp.fx49(p_actor), pg_temp.k49(p_key), pg_temp.h49(coalesce(p_hash, p_key)),
                      case when p_center = 'UNKNOWN' then '00000000-0000-4000-8000-0000000c49fe'::uuid
                           else pg_temp.fx49(p_center) end,
                      pg_temp.itm49(p_center, p_tea), p_surprise, pg_temp.itm49(p_center, p_temp),
                      pg_temp.itm49(p_center, p_shake)) $$;

-- one statement returning one jsonb, as service_role with service-role claims (as queue-action), then H-4 as the owner
create function pg_temp.call49(p_sql text) returns jsonb language plpgsql as $$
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
  perform pg_temp.ck_owner();
  return r;
end $$;
create function pg_temp.counts49() returns int[] language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return array[(select count(*) from public.visits)::int, (select count(*) from public.orders)::int,
               (select count(*) from public.credit_ledger)::int, (select count(*) from public.credit_ledger_notes)::int,
               (select count(*) from public.audit_events)::int, (select count(*) from public.idempotency_keys)::int];
end $$;
-- {"r": response, "d": [Δvisits, Δorders, Δcredit_ledger, Δcredit_ledger_notes, Δaudit_events, Δidempotency_keys]}
create function pg_temp.run49(p_sql text) returns jsonb language plpgsql as $$
declare b int[]; a int[]; r jsonb;
begin
  b := pg_temp.counts49();
  r := pg_temp.call49(p_sql);
  a := pg_temp.counts49();
  return jsonb_build_object('r', r, 'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4],
                                                           a[5] - b[5], a[6] - b[6]));
end $$;
create temp table t49_r (name text primary key, j jsonb);
create function pg_temp.save49(p_name text, p_sql text) returns void language plpgsql as $$
begin
  insert into pg_temp.t49_r (name, j) values (p_name, pg_temp.run49(p_sql));
end $$;
create function pg_temp.r49(p_name text) returns jsonb language sql stable as $$
  select j -> 'r' from pg_temp.t49_r where name = p_name $$;
create function pg_temp.d49(p_name text) returns jsonb language sql stable as $$
  select j -> 'd' from pg_temp.t49_r where name = p_name $$;
create function pg_temp.err49(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;
create function pg_temp.zero49() returns jsonb language sql immutable as $$ select '[0,0,0,0,0,0]'::jsonb $$;
create function pg_temp.idem49() returns jsonb language sql immutable as $$ select '[0,0,0,0,0,1]'::jsonb $$;
create function pg_temp.accept49() returns jsonb language sql immutable as $$ select '[1,2,0,0,1,1]'::jsonb $$;

-- the idempotency row of (actor persona, key n) as jsonb {action, hash: same|other, response}; '"none"' when absent
create function pg_temp.idrow49(p_actor text, p_key int) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.ck_owner();
  select jsonb_build_object('action', i.action,
                            'hash', case when i.request_hash = pg_temp.h49(p_key) then 'same' else 'other' end,
                            'response', i.response)
    into v
    from public.idempotency_keys i where i.actor_id = pg_temp.fx49(p_actor) and i.key = pg_temp.k49(p_key);
  return coalesce(v, '"none"'::jsonb);
end $$;

-- the visit written under request key n (owner): its id, or null
create function pg_temp.vid49(p_key int) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.ck_owner();
  select x.id into v from public.visits x where x.request_id = pg_temp.k49(p_key);
  return v;
end $$;
-- the visits row(s) under request key n as text (owner; reads visits.kind inside dynamic SQL, errors caught)
create function pg_temp.vrow49(p_key int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  begin
    execute format($q$
      select string_agg(format('kind=%%s membership=%%s user=%%s center=%%s status=%%s day=%%s token=%%s accepted=%%s '
                               'ms=%%s end=%%s ended=%%s',
                               x.kind, coalesce(x.membership_id::text, 'null'), coalesce(x.user_id::text, 'null'),
                               pg_temp.lbl49(x.center_id), x.status,
                               case when x.service_day = private.service_day(c.timezone, now()) then 'center-today'
                                    else x.service_day::text end,
                               x.token_no, pg_temp.tsn49(x.accepted_at), coalesce(x.scan_to_submit_ms::text, 'null'),
                               coalesce(x.end_reason::text, 'null'), pg_temp.tsn49(x.ended_at)), ' | ')
        from public.visits x join public.centers c on c.id = x.center_id
       where x.request_id = %L $q$, pg_temp.k49(p_key)) into v;
  exception when others then
    return 'raised ' || sqlstate || ' ' || sqlerrm;
  end;
  return coalesce(v, '<no visit>');
end $$;
-- the orders of the visit under request key n as text (owner), tea first
create function pg_temp.orows49(p_key int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select string_agg(format('%s=%s user=%s center=%s item=%s/%s/%s temp=%s/%s/%s surprise=%s',
                           o.kind, o.state, coalesce(o.user_id::text, 'null'), pg_temp.lbl49(o.center_id),
                           pg_temp.lbl49(o.item_id), o.item_code, o.item_label, pg_temp.lbl49(o.temperature_id),
                           coalesce(o.temperature_code, 'null'), coalesce(o.temperature_label, 'null'), o.surprise::text),
                    ' | ' order by o.kind::text collate "C" desc)
    into v
    from public.orders o join public.visits x on x.id = o.visit_id
   where x.request_id = pg_temp.k49(p_key);
  return coalesce(v, '<no orders>');
end $$;
-- visits under request key n, and the ledger and notes rows naming them (owner); the visit count keeps the line from
-- passing vacuously when no visit was written
create function pg_temp.lrows49(p_key int) returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return format('visits=%s ledger=%s notes=%s',
                (select count(*) from public.visits x where x.request_id = pg_temp.k49(p_key)),
                (select count(*) from public.credit_ledger e join public.visits x on x.id = e.visit_id
                  where x.request_id = pg_temp.k49(p_key)),
                (select count(*) from public.credit_ledger_notes n
                  where n.request_id = pg_temp.k49(p_key)));
end $$;
-- every audit row written under request key n (all actions), as jsonb objects of their audited columns (owner)
create function pg_temp.aud49(p_key int) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                        'object_type', a.object_type, 'object_id', a.object_id,
                                        'center_id', a.center_id, 'reason', a.reason, 'request_id', a.request_id,
                                        'before', a.before, 'after', a.after) order by a.id)
      from public.audit_events a where a.request_id = pg_temp.k49(p_key)), '[]'::jsonb);
end $$;
-- the expected single visit.guest_created row of the visit under key n (codes and token from the order rows written)
create function pg_temp.eaud49(p_actor text, p_role text, p_key int, p_center text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.ck_owner();
  select jsonb_build_array(jsonb_build_object(
           'actor_id', pg_temp.fx49(p_actor), 'actor_role', p_role, 'action', 'visit.guest_created',
           'object_type', 'visit', 'object_id', x.id, 'center_id', pg_temp.fx49(p_center), 'reason', null,
           'request_id', pg_temp.k49(p_key), 'before', null,
           'after', jsonb_build_object('kind', 'guest', 'token_no', x.token_no,
                                       'service_day', private.service_day(c.timezone, now()),
                                       'tea_code', t.item_code, 'temperature_code', t.temperature_code,
                                       'shake_code', s.item_code, 'surprise', t.surprise)))
    into r
    from public.visits x
    join public.centers c on c.id = x.center_id
    left join public.orders t on t.visit_id = x.id and t.kind = 'tea'
    left join public.orders s on s.visit_id = x.id and s.kind = 'shake'
   where x.request_id = pg_temp.k49(p_key);
  return coalesce(r, '"<no visit>"'::jsonb);
end $$;
-- the spec ok body built from the rows of the visit under key n (without acceptedAt)
create function pg_temp.ebody49(p_key int) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.ck_owner();
  select jsonb_build_object(
           'ok', true, 'visitId', x.id, 'centerId', x.center_id, 'tokenNo', x.token_no, 'serviceDay', x.service_day,
           'tea', jsonb_build_object('orderId', t.id, 'state', t.state::text, 'flavorId', t.item_id,
                                     'label', t.item_label, 'temperatureLabel', t.temperature_label,
                                     'surprise', t.surprise),
           'shake', jsonb_build_object('orderId', s.id, 'state', s.state::text, 'shakeId', s.item_id,
                                       'label', s.item_label))
    into r
    from public.visits x
    left join public.orders t on t.visit_id = x.id and t.kind = 'tea'
    left join public.orders s on s.visit_id = x.id and s.kind = 'shake'
   where x.request_id = pg_temp.k49(p_key);
  return coalesce(r, '"<no visit>"'::jsonb);
end $$;
-- acceptedAt of a saved response against visits.accepted_at: 'base/now' when equal and = now()
create function pg_temp.acc49(p_name text, p_key int) returns text language plpgsql as $$
declare v_at timestamptz; v_r text := pg_temp.r49(p_name) ->> 'acceptedAt';
begin
  perform pg_temp.ck_owner();
  select x.accepted_at into v_at from public.visits x where x.request_id = pg_temp.k49(p_key);
  return case when v_r is null or v_at is null then 'missing'
              when v_r::timestamptz = v_at then 'base/' || pg_temp.tsn49(v_at)
              else 'DIFF' end;
end $$;

-- setup (owner) -----------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('G', 'e2e-g49-g', 'E2E G49 G', 'Pacific/Kiritimati', true);   -- UTC+14
  perform pg_temp.ck_center('B', 'e2e-g49-b', 'E2E G49 B', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('H', 'e2e-g49-h', 'E2E G49 H', 'Asia/Kolkata', true);         -- token sequence
  perform pg_temp.ck_center('E', 'e2e-g49-e', 'E2E G49 E', 'Asia/Kolkata', true);         -- no active flavor
  perform pg_temp.ck_center('X', 'e2e-g49-x', 'E2E G49 X', 'Asia/Kolkata', true);         -- token cap
  perform pg_temp.ck_center('C', 'e2e-g49-c', 'E2E G49 C', 'Asia/Kolkata', false);        -- inactive
  perform pg_temp.ck_item(c, 'tea',   'tea_flavor',      'e2e-g49-ginger',  'E2E G49 Ginger' || sfx,  true),
          pg_temp.ck_item(c, 'hot',   'tea_temperature', 'e2e-g49-warm',    'E2E G49 Warm' || sfx,    true),
          pg_temp.ck_item(c, 'shake', 'shake',           'e2e-g49-vanilla', 'E2E G49 Vanilla' || sfx, true)
    from (values ('G', ''), ('B', ' B'), ('H', ' H'), ('X', ' X'), ('C', ' C')) as x(c, sfx);
  perform pg_temp.ck_item('G', 'tea2',     'tea_flavor', 'e2e-g49-lemon',    'E2E G49 Lemon',     true);
  perform pg_temp.ck_item('G', 'teaoff',   'tea_flavor', 'e2e-g49-oldmint',  'E2E G49 Old Mint',  false);
  perform pg_temp.ck_item('G', 'shakeoff', 'shake',      'e2e-g49-oldchoco', 'E2E G49 Old Choco', false);
  perform pg_temp.ck_item('E', 'teaoff', 'tea_flavor',      'e2e-g49-oldmint', 'E2E G49 Old Mint E', false);
  perform pg_temp.ck_item('E', 'hot',    'tea_temperature', 'e2e-g49-warm',    'E2E G49 Warm E',     true);
  perform pg_temp.ck_item('E', 'shake',  'shake',           'e2e-g49-vanilla', 'E2E G49 Vanilla E',  true);
  perform pg_temp.ck_member(95, 'G', 5);   -- M: member at G, no role
  perform pg_temp.ck_member(96, 'H', 5);   -- token sequence: member check-ins at H
  perform pg_temp.ck_member(97, 'H', 5);
  perform pg_temp.ck_user(93);             -- S
  perform pg_temp.ck_user(94);             -- CA
  perform pg_temp.ck_user(98);             -- PA
  perform pg_temp.ck_user(99);             -- CB
  perform pg_temp.ck_user(41);             -- SC
  perform pg_temp.ck_user(42);             -- T
end $$;
-- own statements: pg_temp.ck is STABLE and does not see labels inserted in the same DO block (0032 note)
insert into public.role_assignments (user_id, role, center_id) values
  (pg_temp.ck('u93'), 'staff', pg_temp.ck('G')),
  (pg_temp.ck('u93'), 'staff', pg_temp.ck('H')),
  (pg_temp.ck('u93'), 'staff', pg_temp.ck('E')),
  (pg_temp.ck('u93'), 'staff', pg_temp.ck('X')),
  (pg_temp.ck('u94'), 'center_admin', pg_temp.ck('G')),
  (pg_temp.ck('u98'), 'platform_admin', null),
  (pg_temp.ck('u99'), 'center_admin', pg_temp.ck('B')),
  (pg_temp.ck('u41'), 'staff', pg_temp.ck('C')),
  (pg_temp.ck('u42'), 'staff', pg_temp.ck('G'));
update public.auth_pins set must_change_pin = true where user_id = pg_temp.ck('u42');

-- =====================================================================================================================
-- part B3: AC-B1 create (S, then CA through the center role) (7 + 7) ------------------------------------------------
select pg_temp.save49('s1', pg_temp.g49('S', 1, 'G', 'tea', false, 'hot', 'shake'));

select is(pg_temp.vrow49(1) || ' d=' || coalesce(pg_temp.d49('s1')::text, '<null>'),
  format('kind=guest membership=null user=null center=G status=active day=center-today token=1 accepted=now ms=null end=null ended=null d=%s',
         pg_temp.accept49()::text),
  'AC-B1 0049: S create → visits row (kind guest, no membership, no user, center G, active, G''s center-local day (Pacific/Kiritimati), token 1 at a fresh center, accepted now, scan_to_submit_ms null); deltas [1,2,0,0,1,1]');
select is(pg_temp.orows49(1),
  'tea=queued user=null center=G item=G:tea/e2e-g49-ginger/E2E G49 Ginger temp=G:hot/e2e-g49-warm/E2E G49 Warm surprise=false'
  || ' | shake=locked user=null center=G item=G:shake/e2e-g49-vanilla/E2E G49 Vanilla temp=<null>/null/null surprise=false',
  'AC-B1 0049: S create → orders: tea queued + shake locked, user_id null, center G, labels snapshotted from the menu rows');
select is(pg_temp.lrows49(1),
  'visits=1 ledger=0 notes=0',
  'AC-B1 0049: S create → 0 ledger: no credit_ledger row names the guest visit and no credit_ledger_notes row (deltas above: ledger 0, notes 0)');
select is(pg_temp.aud49(1), pg_temp.eaud49('S', 'staff', 1, 'G'),
  'AC-B1 0049: S create → audit row: exactly one visit.guest_created row (actor S, actor_role staff, object visit, center G, reason null, before null, request_id = the key; after = kind, token, service day, codes, surprise)');
select is(pg_temp.keys49(pg_temp.aud49(1) -> 0 -> 'after'),
  array['kind', 'service_day', 'shake_code', 'surprise', 'tea_code', 'temperature_code', 'token_no'],
  'AC-B1 0049: S create → after keys exactly {kind, token_no, service_day, tea_code, temperature_code, shake_code, surprise} (no person, D-23)');
select is(jsonb_build_object('top', to_jsonb(pg_temp.keys49(pg_temp.r49('s1'))),
                             'tea', to_jsonb(pg_temp.keys49(pg_temp.r49('s1') -> 'tea')),
                             'shake', to_jsonb(pg_temp.keys49(pg_temp.r49('s1') -> 'shake'))),
  jsonb_build_object('top', to_jsonb(array['acceptedAt', 'centerId', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId']),
                     'tea', to_jsonb(array['flavorId', 'label', 'orderId', 'state', 'surprise', 'temperatureLabel']),
                     'shake', to_jsonb(array['label', 'orderId', 'shakeId', 'state'])),
  'AC-B1 0049: S create → body keys exactly {ok, visitId, centerId, tokenNo, serviceDay, acceptedAt, tea{6}, shake{4}} (the 04 body minus centerName and balance)');
select is(jsonb_build_object('body', pg_temp.r49('s1') - 'acceptedAt', 'acceptedAt', pg_temp.acc49('s1', 1)),
  jsonb_build_object('body', pg_temp.ebody49(1), 'acceptedAt', 'base/now'),
  'AC-B1 0049: S create → body values = the rows (visit, center, token, center-local day, order ids, states, menu ids and labels); acceptedAt = visits.accepted_at = now()');

select pg_temp.save49('ca1', pg_temp.g49('CA', 2, 'G', 'tea2', false, 'hot', 'shake'));

select is(pg_temp.vrow49(2) || ' d=' || coalesce(pg_temp.d49('ca1')::text, '<null>'),
  format('kind=guest membership=null user=null center=G status=active day=center-today token=2 accepted=now ms=null end=null ended=null d=%s',
         pg_temp.accept49()::text),
  'AC-B1 0049: CA create → visits row (guest at G through the center_admin role, token 2 = next of G''s day); deltas [1,2,0,0,1,1]');
select is(pg_temp.orows49(2),
  'tea=queued user=null center=G item=G:tea2/e2e-g49-lemon/E2E G49 Lemon temp=G:hot/e2e-g49-warm/E2E G49 Warm surprise=false'
  || ' | shake=locked user=null center=G item=G:shake/e2e-g49-vanilla/E2E G49 Vanilla temp=<null>/null/null surprise=false',
  'AC-B1 0049: CA create → orders: tea queued (Lemon) + shake locked, user_id null, labels snapshotted');
select is(pg_temp.lrows49(2),
  'visits=1 ledger=0 notes=0',
  'AC-B1 0049: CA create → 0 ledger: no credit_ledger / credit_ledger_notes row');
select is(pg_temp.aud49(2), pg_temp.eaud49('CA', 'center_admin', 2, 'G'),
  'AC-B1 0049: CA create → audit row: exactly one visit.guest_created row with actor_role center_admin (the caller''s role at G)');
select is(pg_temp.keys49(pg_temp.aud49(2) -> 0 -> 'after'),
  array['kind', 'service_day', 'shake_code', 'surprise', 'tea_code', 'temperature_code', 'token_no'],
  'AC-B1 0049: CA create → after keys exactly the 7 keys');
select is(jsonb_build_object('top', to_jsonb(pg_temp.keys49(pg_temp.r49('ca1'))),
                             'tea', to_jsonb(pg_temp.keys49(pg_temp.r49('ca1') -> 'tea')),
                             'shake', to_jsonb(pg_temp.keys49(pg_temp.r49('ca1') -> 'shake'))),
  jsonb_build_object('top', to_jsonb(array['acceptedAt', 'centerId', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId']),
                     'tea', to_jsonb(array['flavorId', 'label', 'orderId', 'state', 'surprise', 'temperatureLabel']),
                     'shake', to_jsonb(array['label', 'orderId', 'shakeId', 'state'])),
  'AC-B1 0049: CA create → body keys exactly as AC-B1');
select is(jsonb_build_object('body', pg_temp.r49('ca1') - 'acceptedAt', 'acceptedAt', pg_temp.acc49('ca1', 2)),
  jsonb_build_object('body', pg_temp.ebody49(2), 'acceptedAt', 'base/now'),
  'AC-B1 0049: CA create → body values = the rows; acceptedAt = visits.accepted_at = now()');

-- AC-B1 surprise (1) --------------------------------------------------------------------------------------------------
select pg_temp.save49('s3', pg_temp.g49('S', 3, 'G', null, true, 'hot', 'shake'));
select is(
  (select format('d=%s ok=%s flavor_is_active_G_flavor=%s body_flavor=order=%s body_label=order=%s body_surprise=%s order_surprise=%s audit_surprise=%s audit_tea_code=order=%s',
                 pg_temp.d49('s3')::text, r ->> 'ok',
                 (exists (select 1 from public.menu_items i
                           where i.id = t.item_id and i.center_id = pg_temp.fx49('G') and i.kind = 'tea_flavor'
                             and i.is_active))::text,
                 ((r -> 'tea' ->> 'flavorId')::uuid is not distinct from t.item_id)::text,
                 ((r -> 'tea' ->> 'label') is not distinct from t.item_label)::text,
                 r -> 'tea' ->> 'surprise', t.surprise::text,
                 pg_temp.aud49(3) -> 0 -> 'after' ->> 'surprise',
                 ((pg_temp.aud49(3) -> 0 -> 'after' ->> 'tea_code') is not distinct from t.item_code)::text)
     from (select pg_temp.r49('s3') as r) q
     left join public.visits x on x.request_id = pg_temp.k49(3)
     left join public.orders t on t.visit_id = x.id and t.kind = 'tea'),
  format('d=%s ok=true flavor_is_active_G_flavor=true body_flavor=order=true body_label=order=true body_surprise=true order_surprise=true audit_surprise=true audit_tea_code=order=true',
         pg_temp.accept49()::text),
  'AC-B1 0049: surprise → one of the center''s active flavors (G:tea or G:tea2, never the inactive one); body flavorId/label = the order row the server wrote; surprise true in body, order and audit');

-- AC-B2 shared token sequence (1) -------------------------------------------------------------------------------------
select pg_temp.save49('h1', pg_temp.ck_ci('u96', 4901, 'H', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.save49('h2', pg_temp.g49('S', 4, 'H', 'tea', false, 'hot', 'shake'));
select pg_temp.save49('h3', pg_temp.ck_ci('u97', 4903, 'H', 'tea', 'hot', 'shake', false, 1000));
select is(format('member=%s/%s guest=%s/%s member=%s/%s',
                 coalesce(pg_temp.r49('h1') ->> 'tokenNo', pg_temp.r49('h1')::text), pg_temp.d49('h1')::text,
                 coalesce(pg_temp.r49('h2') ->> 'tokenNo', pg_temp.r49('h2') ->> 'raised'), pg_temp.d49('h2')::text,
                 coalesce(pg_temp.r49('h3') ->> 'tokenNo', pg_temp.r49('h3')::text), pg_temp.d49('h3')::text),
  'member=1/[1, 2, 1, 0, 1, 1] guest=2/[1, 2, 0, 0, 1, 1] member=3/[1, 2, 1, 0, 1, 1]',
  'AC-B2 0049: member, guest, member → tokens n, n+1, n+2 at one fresh center (H, n = 1): one D-46 sequence; the guest writes no ledger row, each member one debit');

-- AC-B3 refusals not stored (17): nothing written, no idempotency row ---------------------------------------------
create function pg_temp.ns49(p_name text, p_sql text) returns jsonb language plpgsql as $$
begin
  perform pg_temp.save49(p_name, p_sql);
  return jsonb_build_object('r', pg_temp.r49(p_name), 'd', pg_temp.d49(p_name));
end $$;
create function pg_temp.ens49(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('r', jsonb_build_object('ok', false, 'code', p_code), 'd', '[0,0,0,0,0,0]'::jsonb) $$;

select is(pg_temp.ns49('ir1', pg_temp.gq49(null, pg_temp.k49(10), pg_temp.h49(10), pg_temp.fx49('G'), pg_temp.fx49('G:tea'),
                                           false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'))),
  pg_temp.ens49('invalid_request'),
  'AC-B3 0049: invalid_request null actor (no idempotency row)');
select is(pg_temp.ns49('ir2', pg_temp.gq49(pg_temp.fx49('S'), null, pg_temp.h49(11), pg_temp.fx49('G'), pg_temp.fx49('G:tea'),
                                           false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'))),
  pg_temp.ens49('invalid_request'),
  'AC-B3 0049: invalid_request null idempotency key (no idempotency row)');
select is(pg_temp.ns49('ir3', pg_temp.gq49(pg_temp.fx49('S'), pg_temp.k49(12), null, pg_temp.fx49('G'), pg_temp.fx49('G:tea'),
                                           false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'))),
  pg_temp.ens49('invalid_request'),
  'AC-B3 0049: invalid_request null request hash (no idempotency row)');
select is(pg_temp.ns49('ir4', pg_temp.gq49(pg_temp.fx49('S'), pg_temp.k49(13), pg_temp.h49(13), null, pg_temp.fx49('G:tea'),
                                           false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'))),
  pg_temp.ens49('invalid_request'),
  'AC-B3 0049: invalid_request null center (no idempotency row)');
select is(pg_temp.ns49('ir5', pg_temp.gq49(pg_temp.fx49('S'), pg_temp.k49(14), upper(pg_temp.h49(14)), pg_temp.fx49('G'),
                                           pg_temp.fx49('G:tea'), false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'))),
  pg_temp.ens49('invalid_request'),
  'AC-B3 0049: invalid_request request hash not ^[0-9a-f]{64}$ (64 upper-case hex) (no idempotency row)');

select is(pg_temp.ns49('fb1', pg_temp.g49('M', 15, 'G', 'tea', false, 'hot', 'shake')), pg_temp.ens49('forbidden'),
  'AC-B3 0049: forbidden member at G without a role (no idempotency row)');
select is(pg_temp.ns49('fb2', pg_temp.g49('PA', 16, 'G', 'tea', false, 'hot', 'shake')), pg_temp.ens49('forbidden'),
  'AC-B3 0049: forbidden platform admin without a center role (no idempotency row)');
select is(pg_temp.ns49('fb3', pg_temp.g49('CB', 17, 'G', 'tea', false, 'hot', 'shake')), pg_temp.ens49('forbidden'),
  'AC-B3 0049: forbidden center admin of another center (CB) at G (no idempotency row)');
select is(pg_temp.ns49('fb4', pg_temp.g49('SC', 18, 'C', 'tea', false, 'hot', 'shake')), pg_temp.ens49('forbidden'),
  'AC-B3 0049: forbidden staff of the inactive center C at C (SC; not center_inactive: authZ comes first) (no idempotency row)');
select is(pg_temp.ns49('fb5', pg_temp.g49('S', 19, 'UNKNOWN', 'G:tea', false, 'G:hot', 'G:shake')), pg_temp.ens49('forbidden'),
  'AC-B3 0049: forbidden unknown centerId (S, menu ids of G) (no idempotency row)');
select is(pg_temp.ns49('fb6', pg_temp.g49('M', 20, 'G', 'tea', false, 'hot', null)), pg_temp.ens49('forbidden'),
  'AC-B3 0049: forbidden + null shake → forbidden (step 3 order: authZ before shake_required) (no idempotency row)');

select is(pg_temp.ns49('sr1', pg_temp.g49('S', 21, 'G', 'tea', false, 'hot', null)), pg_temp.ens49('shake_required'),
  'AC-B3 0049: shake_required null shake (no idempotency row)');
select is(pg_temp.ns49('io1', pg_temp.g49('S', 22, 'G', 'tea', false, null, 'shake')), pg_temp.ens49('invalid_order'),
  'AC-B3 0049: invalid_order null temperature (no idempotency row)');
select is(pg_temp.ns49('io2', pg_temp.g49('S', 23, 'G', 'tea', true, 'hot', 'shake')), pg_temp.ens49('invalid_order'),
  'AC-B3 0049: invalid_order surprise true with a flavor (no idempotency row)');
select is(pg_temp.ns49('io3', pg_temp.g49('S', 24, 'G', null, false, 'hot', 'shake')), pg_temp.ens49('invalid_order'),
  'AC-B3 0049: invalid_order surprise false with a null flavor (no idempotency row)');
select is(pg_temp.ns49('io4', pg_temp.g49('S', 25, 'G', 'tea', null, 'hot', 'shake')), pg_temp.ens49('invalid_order'),
  'AC-B3 0049: invalid_order surprise null (no idempotency row)');
select is(pg_temp.ns49('pc1', pg_temp.g49('T', 26, 'G', 'tea', false, 'hot', 'shake')), pg_temp.ens49('pin_change_required'),
  'AC-B3 0049: pin_change_required staff at G with a pending PIN change (step 2, before authZ) (no idempotency row)');

-- AC-B3 menu_item_unavailable, stored (4): first call writes only the idempotency row (response stored), the replay
-- with the same key and hash returns the identical jsonb and writes nothing
create function pg_temp.st49(p_name text, p_actor text, p_key int, p_sql text) returns jsonb language plpgsql as $$
begin
  perform pg_temp.save49(p_name, p_sql);
  perform pg_temp.save49(p_name || ':replay', p_sql);
  return jsonb_build_object('r', pg_temp.r49(p_name), 'd', pg_temp.d49(p_name), 'idem', pg_temp.idrow49(p_actor, p_key),
                            'replay_same', pg_temp.r49(p_name || ':replay') = pg_temp.r49(p_name),
                            'replay_d', pg_temp.d49(p_name || ':replay'));
end $$;
create function pg_temp.est49() returns jsonb language sql immutable as $$
  select jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'menu_item_unavailable'), 'd', '[0,0,0,0,0,1]'::jsonb,
                            'idem', jsonb_build_object('action', 'visit.guest', 'hash', 'same',
                                                       'response', jsonb_build_object('ok', false, 'code', 'menu_item_unavailable')),
                            'replay_same', true, 'replay_d', '[0,0,0,0,0,0]'::jsonb) $$;

select is(pg_temp.st49('mu1', 'S', 30, pg_temp.g49('S', 30, 'G', 'tea', false, 'hot', 'shakeoff')), pg_temp.est49(),
  'AC-B3 0049: menu_item_unavailable inactive item (G''s inactive shake) (idempotency row only; identical replay)');
select is(pg_temp.st49('mu2', 'S', 31, pg_temp.g49('S', 31, 'G', 'tea', false, 'hot', 'hot')), pg_temp.est49(),
  'AC-B3 0049: menu_item_unavailable wrong kind (a temperature sent as the shake) (idempotency row only; identical replay)');
select is(pg_temp.st49('mu3', 'S', 32, pg_temp.g49('S', 32, 'G', 'tea', false, 'hot', 'H:shake')), pg_temp.est49(),
  'AC-B3 0049: menu_item_unavailable another center''s item (H''s shake at G) (idempotency row only; identical replay)');
select is(pg_temp.st49('mu4', 'S', 33, pg_temp.g49('S', 33, 'E', null, true, 'hot', 'shake')), pg_temp.est49(),
  'AC-B3 0049: menu_item_unavailable "Surprise me" with no active flavor (center E) (idempotency row only; identical replay)');

-- AC-B3 idempotency_conflict (1): S's key 1 (accepted above) with another body (hash) → conflict, nothing written
select is(pg_temp.ns49('ic1', pg_temp.g49('S', 1, 'G', 'tea2', false, 'hot', 'shake', 34)), pg_temp.ens49('idempotency_conflict'),
  'AC-B3 0049: idempotency_conflict same key, different body (no new row; the stored key keeps its response)');

-- AC-B3 token cap (1): an owner-built complete guest visit with token 9999 today at X (its tea, shake and
-- visit.guest_created row; dynamic SQL, errors caught), then S's create → 10000 breaks the token CHECK → 23514 raised
-- (SQLSTATE pinned, message not), the call rolled back: nothing written, no idempotency row
create temp table t49_cap (status text);
do $$
declare v_x uuid := pg_temp.ck('X'); v_day date; v_v uuid := '00000000-0000-4000-8000-0000000b49cc';
begin
  select private.service_day(c.timezone, now()) into v_day from public.centers c where c.id = v_x;
  begin
    execute format($q$
      insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status,
                                 accepted_at, request_id)
      values (%L, 'guest', null, null, %L, %L, 9999, 'active', now(), gen_random_uuid()) $q$, v_v, v_x, v_day);
    insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                               temperature_id, temperature_code, temperature_label, surprise)
    select v_v, null, v_x, 'tea', 'queued', f.id, f.code, f.label, t.id, t.code, t.label, false
      from public.menu_items f, public.menu_items t
     where f.id = pg_temp.ck('X:tea') and t.id = pg_temp.ck('X:hot');
    insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise)
    select v_v, null, v_x, 'shake', 'locked', s.id, s.code, s.label, false
      from public.menu_items s where s.id = pg_temp.ck('X:shake');
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, after)
    values (null, 'system', 'visit.guest_created', 'visit', v_v, v_x,
            jsonb_build_object('kind', 'guest', 'token_no', 9999, 'service_day', v_day, 'tea_code', 'e2e-g49-ginger',
                               'temperature_code', 'e2e-g49-warm', 'shake_code', 'e2e-g49-vanilla', 'surprise', false));
    set constraints all immediate;
    set constraints all deferred;
    insert into pg_temp.t49_cap (status) values ('ok');
  exception when others then
    insert into pg_temp.t49_cap (status) values ('setup failed: ' || sqlstate || ' ' || sqlerrm);
  end;
end $$;
select pg_temp.save49('cap', pg_temp.g49('S', 40, 'X', 'tea', false, 'hot', 'shake'));
select is(format('setup=%s raised=%s d=%s idem=%s', (select status from pg_temp.t49_cap),
                 coalesce(pg_temp.r49('cap') ->> 'raised', pg_temp.r49('cap')::text), pg_temp.d49('cap')::text,
                 pg_temp.idrow49('S', 40)::text),
  'setup=ok raised=23514 d=[0, 0, 0, 0, 0, 0] idem="none"',
  'AC-B3 0049: token 9999 → 23514, nothing written (a guest after token 9999 of the day: the D-46 cap raises 23514, rolled back, no idempotency row)');

-- AC-B4 same key + same body × 5, sequential (1) ---------------------------------------------------------------------
create temp table t49_rep (i int primary key, j jsonb);
do $$
begin
  for n in 1..5 loop
    insert into pg_temp.t49_rep (i, j) values (n, pg_temp.run49(pg_temp.g49('S', 50, 'G', 'tea', false, 'hot', 'shake')));
  end loop;
end $$;
select is(
  (select format('ok=%s identical=%s d_total=%s visits=%s orders=%s audit=%s idem=%s',
                 (select j -> 'r' ->> 'ok' from pg_temp.t49_rep where i = 1),
                 ((select count(distinct j -> 'r') from pg_temp.t49_rep) = 1)::text,
                 (select jsonb_build_array(sum((j -> 'd' ->> 0)::int), sum((j -> 'd' ->> 1)::int), sum((j -> 'd' ->> 2)::int),
                                           sum((j -> 'd' ->> 3)::int), sum((j -> 'd' ->> 4)::int), sum((j -> 'd' ->> 5)::int))
                    from pg_temp.t49_rep)::text,
                 (select count(*) from public.visits x where x.request_id = pg_temp.k49(50)),
                 (select count(*) from public.orders o join public.visits x on x.id = o.visit_id
                   where x.request_id = pg_temp.k49(50)),
                 (select count(*) from public.audit_events a where a.request_id = pg_temp.k49(50)),
                 (select count(*) from public.idempotency_keys k where k.actor_id = pg_temp.fx49('S') and k.key = pg_temp.k49(50)))),
  format('ok=true identical=true d_total=%s visits=1 orders=2 audit=1 idem=1', pg_temp.accept49()::text),
  'AC-B4 0049: same key ×5 → identical jsonb, 1 visit, 2 orders, 1 audit, 1 idempotency row (calls 2–5 replay the stored response and write nothing)');

-- =====================================================================================================================
-- part B4: guest visits through the 05 writers and the visit end (AC-B5 writer half, AC-B6 function part, AC-B7) (24)
-- Spec: spec-07b.md M5 parts 2–4 (queue_cancel_visit / queue_refund_visit: a guest visit with a refund →
--   {ok:false, code:'not_refundable', visitKind:'guest'} in step (3) right after the authZ `forbidden` check, before the
--   D-41 and reason checks and before the claim, so NOT stored; close_stale_visits: guest branch locks the visit
--   FOR UPDATE SKIP LOCKED); AC-B5 (every 05 edge via queue_advance_order, staff complete the tea, tea_done →
--   not_found), AC-B6 (cancel refund:false = the 05 result; the two refusals; admin_adjust_credits → invalid_visit),
--   AC-B7; Test strategy §3 rows B5–B7; plan-07b B4 "Tests first (tester, 15 Dec)".
-- Guests are created through queue_create_guest_visit (B3) as S at G (V60–V63) and at P (V64, V65); keys 60–87 (see
-- each call), hashes = key unless stated. P starts as Pacific/Pago_Pago (UTC−11) and is moved to Pacific/Kiritimati
-- (UTC+14, always one or two dates ahead; 0036 §8 / 0050 timezone trick), which makes V64/V65 stale.
-- close_stale_visits is global: the guard pins the stale set of this file's own data before the call, the count is
-- taken from that set (0036 l.606 pattern). No jsonb key order, no row order, no EXPLAIN.
-- Red before B4 (M5 parts 2–4 absent; CI db), from the 07-A bodies (M 1002 l.384–511, M 1202 l.278–391, M 1003):
--   cancel refund:true on a guest closes it, then the refund ledger insert raises (null membership; SQLSTATE not
--   pinned) → {"raised": …}, rolled back; refund on an ACTIVE guest → {ok:false, code:'not_refundable',
--   visitStatus:'active'} STORED (idempotency row, no visitKind); refund on a CANCELLED guest → the ledger insert
--   raises; blank-reason refusals → reason_required (the guest block is missing before the reason check); the
--   same-key cancel after the stored refund refusal → idempotency_conflict; the stale guests stay active
--   (the job locks center_memberships on a null id and skips them): n=0, rows, audit and after-set lines not ok;
--   the prosrc visit-lock line not ok.
-- Green on arrival (B-6 (a): queue_advance_order, member_complete_tea and admin_adjust_credits are unchanged; listed,
--   not red evidence): the setup guard, the 5 advance edges, member_complete_tea ×3 → not_found, cancel refund:false
--   ×2, the CB forbidden line (authZ already first), admin_adjust_credits → invalid_visit, the stale-set guard.

-- setup (owner): center P (Pago Pago, moved later) with its menu; S is staff at P too
do $$
begin
  perform pg_temp.ck_center('P', 'e2e-g49-p', 'E2E G49 P', 'Pacific/Pago_Pago', true);   -- UTC−11, moved below
  perform pg_temp.ck_item('P', 'tea',   'tea_flavor',      'e2e-g49-ginger',  'E2E G49 Ginger P',  true);
  perform pg_temp.ck_item('P', 'hot',   'tea_temperature', 'e2e-g49-warm',    'E2E G49 Warm P',    true);
  perform pg_temp.ck_item('P', 'shake', 'shake',           'e2e-g49-vanilla', 'E2E G49 Vanilla P', true);
end $$;
insert into public.role_assignments (user_id, role, center_id) values (pg_temp.ck('u93'), 'staff', pg_temp.ck('P'));
-- 11 A5 (E-5): FIFO (11 AC-7) — the part B3 guests' teas (v:k1–v:k50) stay queued at G, so no tea at G can be started;
-- the edge walk (V60) and the ready-then-cancel guest (V62) live at a fresh centre Q, where S is staff and CA centre admin
do $$
begin
  perform pg_temp.ck_center('Q', 'e2e-g49-q', 'E2E G49 Q', 'Pacific/Kiritimati', true);
  perform pg_temp.ck_item('Q', 'tea',   'tea_flavor',      'e2e-g49-ginger',  'E2E G49 Ginger Q',  true);
  perform pg_temp.ck_item('Q', 'hot',   'tea_temperature', 'e2e-g49-warm',    'E2E G49 Warm Q',    true);
  perform pg_temp.ck_item('Q', 'shake', 'shake',           'e2e-g49-vanilla', 'E2E G49 Vanilla Q', true);
end $$;
insert into public.role_assignments (user_id, role, center_id) values
  (pg_temp.ck('u93'), 'staff', pg_temp.ck('Q')),
  (pg_temp.ck('u94'), 'center_admin', pg_temp.ck('Q'));

-- B4 helpers ----------------------------------------------------------------------------------------------------------
-- the order of kind p_kind of the visit under request key n (owner), or null
create function pg_temp.ord49(p_key int, p_kind text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.ck_owner();
  select o.id into v from public.orders o join public.visits x on x.id = o.visit_id
   where x.request_id = pg_temp.k49(p_key) and o.kind::text = p_kind;
  return v;
end $$;
-- states of the visit under request key n and its ledger row count (owner)
create function pg_temp.vst49(p_key int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select format('tea=%s shake=%s visit=%s/%s ledger=%s', t.state, s.state, x.status, coalesce(x.end_reason::text, 'null'),
                (select count(*) from public.credit_ledger e where e.visit_id = x.id))
    into v
    from public.visits x
    left join public.orders t on t.visit_id = x.id and t.kind = 'tea'
    left join public.orders s on s.visit_id = x.id and s.kind = 'shake'
   where x.request_id = pg_temp.k49(p_key);
  return coalesce(v, '<no visit>');
end $$;
-- SQL text of the 05 / 07-A writers on the visit under request key p_vkey (typed literals; nulls allowed)
create function pg_temp.aq49(p_actor text, p_key int, p_vkey int, p_kind text, p_from text) returns text language sql as $$
  select format('select public.queue_advance_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.order_state)',
                pg_temp.fx49(p_actor), pg_temp.k49(p_key), pg_temp.h49(p_key), pg_temp.ord49(p_vkey, p_kind), p_from) $$;
-- 11 A5: queued is left only through public.queue_start_order
create function pg_temp.sq49(p_actor text, p_key int, p_vkey int, p_kind text) returns text language sql as $$
  select format('select public.queue_start_order(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                pg_temp.fx49(p_actor), pg_temp.k49(p_key), pg_temp.h49(p_key), pg_temp.ord49(p_vkey, p_kind)) $$;
create function pg_temp.tq49(p_actor text, p_key int, p_vkey int) returns text language sql as $$
  select format('select public.member_complete_tea(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                pg_temp.fx49(p_actor), pg_temp.k49(p_key), pg_temp.h49(p_key), pg_temp.vid49(p_vkey)) $$;
create function pg_temp.cq49(p_actor text, p_key int, p_vkey int, p_reason text, p_refund boolean,
                             p_hash int default null) returns text language sql as $$
  select format('select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
                pg_temp.fx49(p_actor), pg_temp.k49(p_key), pg_temp.h49(coalesce(p_hash, p_key)), pg_temp.vid49(p_vkey),
                p_reason, p_refund::text) $$;
create function pg_temp.rq49(p_actor text, p_key int, p_vkey int, p_reason text) returns text language sql as $$
  select format('select public.queue_refund_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                pg_temp.fx49(p_actor), pg_temp.k49(p_key), pg_temp.h49(p_key), pg_temp.vid49(p_vkey), p_reason) $$;
-- a saved call with the visit's states after it and every audit row under its key
create function pg_temp.got49(p_name text, p_key int, p_vkey int) returns jsonb language plpgsql as $$
begin
  return jsonb_build_object('r', pg_temp.r49(p_name), 'd', pg_temp.d49(p_name), 'rows', pg_temp.vst49(p_vkey),
                            'audit', pg_temp.aud49(p_key));
end $$;
-- expected advance: the 05 ok body (ids and token from the rows; states pinned by p_rows and the edge), Δaudit +1 and
-- Δidempotency +1 only, p_rows, exactly one order.advanced row (actor, role at the center, before/after exact)
-- 11 A5 (U-6): + p_owner (label or null): the response's ownerId (open states only) and the audit after.owner_id (the
-- order's owner at the time, historical for tea served → completed)
create function pg_temp.eadv49(p_actor text, p_role text, p_key int, p_vkey int, p_kind text, p_from text, p_to text,
                               p_tea text, p_shake text, p_vstatus text, p_unlocked boolean, p_completed boolean,
                               p_rows text, p_owner text) returns jsonb language plpgsql as $$
declare v_id uuid; v_center uuid; v_token int; v_o uuid := pg_temp.ord49(p_vkey, p_kind);
begin
  perform pg_temp.ck_owner();
  select x.id, x.center_id, x.token_no into v_id, v_center, v_token from public.visits x where x.request_id = pg_temp.k49(p_vkey);
  return jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'noop', false, 'orderId', v_o, 'kind', p_kind, 'state', p_to, 'visitId', v_id,
                            'visitStatus', p_vstatus, 'tokenNo', v_token, 'teaState', p_tea, 'shakeState', p_shake,
                            'ownerId', case when p_to in ('preparing', 'ready') then pg_temp.fx49(p_owner) end),
    'd', '[0,0,0,0,1,1]'::jsonb,
    'rows', p_rows,
    'audit', jsonb_build_array(jsonb_build_object(
      'actor_id', pg_temp.fx49(p_actor), 'actor_role', p_role, 'action', 'order.advanced', 'object_type', 'order',
      'object_id', v_o, 'center_id', v_center, 'reason', null, 'request_id', pg_temp.k49(p_key),
      'before', jsonb_build_object('state', p_from),
      'after', jsonb_build_object('state', p_to, 'kind', p_kind, 'visit_id', v_id, 'token_no', v_token,
                                  'owner_id', pg_temp.fx49(p_owner), 'shake_unlocked', p_unlocked,
                                  'visit_completed', p_completed))));
end $$;
-- a refusal: the response, deltas, the idempotency row of (actor, key) and the visit's states after it
create function pg_temp.ref49(p_name text, p_actor text, p_key int, p_vkey int) returns jsonb language plpgsql as $$
begin
  return jsonb_build_object('r', pg_temp.r49(p_name), 'd', pg_temp.d49(p_name), 'idem', pg_temp.idrow49(p_actor, p_key),
                            'rows', pg_temp.vst49(p_vkey));
end $$;
-- expected guest refusal (spec M5 parts 2–3): exact body, nothing written, no idempotency row, the visit unchanged
create function pg_temp.eref49(p_rows text) returns jsonb language sql immutable as $$
  select jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitKind', 'guest'),
                            'd', '[0,0,0,0,0,0]'::jsonb, 'idem', '"none"'::jsonb, 'rows', p_rows) $$;
-- the stale active visits (spec definition) by label, sorted ('<unlabelled>' for data that is not this file's)
create function pg_temp.stale49() returns text[] language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return array(select coalesce(f.label, '<unlabelled>')
                 from public.visits v
                 join public.centers c on c.id = v.center_id
                 left join pg_temp.ck_fx f on f.id = v.id
                where v.status = 'active' and v.service_day < private.service_day(c.timezone, now())
                order by coalesce(f.label, '<unlabelled>') collate "C");
end $$;
-- one direct owner call of private.close_stale_visits() (as pg_cron) with H-4: {"n": count, "d": [6 deltas]} or
-- {"raised": …, "d": …}
create function pg_temp.csv49() returns jsonb language plpgsql as $$
declare b int[]; a int[]; v_n bigint; r jsonb;
begin
  b := pg_temp.counts49();
  begin
    execute 'select private.close_stale_visits()' into v_n;
    set constraints all immediate;
    set constraints all deferred;
    r := jsonb_build_object('n', v_n);
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  a := pg_temp.counts49();
  return r || jsonb_build_object('d', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5],
                                                       a[6] - b[6]));
end $$;
-- the visit.day_closed rows of the visit under request key n (owner), as aud49 objects
create function pg_temp.dca49(p_key int) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                        'object_type', a.object_type, 'object_id', a.object_id,
                                        'center_id', a.center_id, 'reason', a.reason, 'request_id', a.request_id,
                                        'before', a.before, 'after', a.after) order by a.id)
      from public.audit_events a
     where a.action = 'visit.day_closed' and a.object_id = pg_temp.vid49(p_key)), '[]'::jsonb);
end $$;
-- expected: exactly one system visit.day_closed row (D-54 shape, source schedule), token and day from the visit row
create function pg_temp.edca49(p_key int, p_tb text, p_sb text, p_ta text, p_sa text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.ck_owner();
  select jsonb_build_array(jsonb_build_object(
           'actor_id', null, 'actor_role', 'system', 'action', 'visit.day_closed', 'object_type', 'visit',
           'object_id', x.id, 'center_id', x.center_id, 'reason', null, 'request_id', null,
           'before', jsonb_build_object('status', 'active', 'tea_state', p_tb, 'shake_state', p_sb),
           'after', jsonb_build_object('status', 'cancelled', 'end_reason', 'day_closed', 'tea_state', p_ta,
                                       'shake_state', p_sa, 'token_no', x.token_no, 'service_day', x.service_day,
                                       'source', 'schedule')))
    into r
    from public.visits x where x.request_id = pg_temp.k49(p_key);
  return coalesce(r, '"<no visit>"'::jsonb);
end $$;

-- B4 setup through the functions: six guests as S (V61, V63 at G; V60, V62 at Q; V65 then V64 at P, so V65 is
-- FIFO-first there); V65's tea taken to served by S (11 A5: start, then owner steps through ready; keys 75, 76, 95)
select pg_temp.save49('g' || n, pg_temp.g49('S', n, c, 'tea', false, 'hot', 'shake'))
  from (values (1, 60, 'Q'), (2, 61, 'G'), (3, 62, 'Q'), (4, 63, 'G'), (5, 65, 'P'), (6, 64, 'P')) as x(i, n, c)
 order by i;
select pg_temp.save49('g65a', pg_temp.sq49('S', 75, 65, 'tea'));
select pg_temp.save49('g65b', pg_temp.aq49('S', 76, 65, 'tea', 'preparing'));
select pg_temp.save49('g65c', pg_temp.aq49('S', 95, 65, 'tea', 'ready'));
select is(
  (select string_agg(format('g%s=%s/%s', n, coalesce(pg_temp.r49('g' || n) ->> 'ok', pg_temp.r49('g' || n) ->> 'raised'),
                            pg_temp.d49('g' || n)::text), ' ' order by n)
     from generate_series(60, 65) as n)
  || ' g65=' || pg_temp.vst49(65),
  (select string_agg(format('g%s=true/%s', n, pg_temp.accept49()::text), ' ' order by n) from generate_series(60, 65) as n)
  || ' g65=tea=served shake=locked visit=active/null ledger=0',
  'AC-B5 0049: B4 setup — six guest visits created through queue_create_guest_visit by S (two at G, two at Q, two at P), V65''s tea taken to served by S');

-- AC-B5 every edge on a guest visit (11 A5: start + queue_advance_order through ready) (7) + member_complete_tea →
-- not_found (3) ----------------------------------------------------------------------------------------------------------
select pg_temp.save49('e1', pg_temp.sq49('S', 66, 60, 'tea'));
select is(pg_temp.got49('e1', 66, 60),
  pg_temp.eadv49('S', 'staff', 66, 60, 'tea', 'queued', 'preparing', 'preparing', 'locked', 'active', false, false,
                 'tea=preparing shake=locked visit=active/null ledger=0', 'S'),
  'AC-B5 0049: guest tea queued→preparing via queue_start_order (S: the ok body with ownerId S, one order.advanced row, actor_role staff, no ledger row)');
select pg_temp.save49('e2', pg_temp.aq49('S', 67, 60, 'tea', 'preparing'));
select is(pg_temp.got49('e2', 67, 60),
  pg_temp.eadv49('S', 'staff', 67, 60, 'tea', 'preparing', 'ready', 'ready', 'locked', 'active', false, false,
                 'tea=ready shake=locked visit=active/null ledger=0', 'S'),
  'AC-B5 0049: guest tea preparing→ready via queue_advance_order (S, the owner)');
select pg_temp.save49('e2b', pg_temp.aq49('S', 96, 60, 'tea', 'ready'));
select is(pg_temp.got49('e2b', 96, 60),
  pg_temp.eadv49('S', 'staff', 96, 60, 'tea', 'ready', 'served', 'served', 'locked', 'active', false, false,
                 'tea=served shake=locked visit=active/null ledger=0', 'S'),
  'AC-B5 0049: guest tea ready→served via queue_advance_order (S, the owner; ownerId null once served)');

select is(pg_temp.ns49('nf1', pg_temp.tq49('S', 84, 60)), pg_temp.ens49('not_found'),
  'AC-B5 0049: member_complete_tea on a guest by S → not_found (tea served; a guest has no user; nothing written, no idempotency row)');
select is(pg_temp.ns49('nf2', pg_temp.tq49('CA', 85, 60)), pg_temp.ens49('not_found'),
  'AC-B5 0049: member_complete_tea on a guest by CA → not_found (nothing written, no idempotency row)');
select is(pg_temp.ns49('nf3', pg_temp.tq49('M', 86, 60)), pg_temp.ens49('not_found'),
  'AC-B5 0049: member_complete_tea on a guest by M → not_found (a member of the center is not the guest; nothing written)');

select pg_temp.save49('e3', pg_temp.aq49('CA', 68, 60, 'tea', 'served'));
select is(pg_temp.got49('e3', 68, 60),
  pg_temp.eadv49('CA', 'center_admin', 68, 60, 'tea', 'served', 'completed', 'completed', 'queued', 'active', true, false,
                 'tea=completed shake=queued visit=active/null ledger=0', 'S'),
  'AC-B5 0049: guest tea served→completed via queue_advance_order (staff complete the tea, here CA: shake unlocked locked→queued in the same call)');
select pg_temp.save49('e4', pg_temp.sq49('S', 69, 60, 'shake'));
select is(pg_temp.got49('e4', 69, 60),
  pg_temp.eadv49('S', 'staff', 69, 60, 'shake', 'queued', 'preparing', 'completed', 'preparing', 'active', false, false,
                 'tea=completed shake=preparing visit=active/null ledger=0', 'S'),
  'AC-B5 0049: guest shake queued→preparing via queue_start_order (S)');
select pg_temp.save49('e5', pg_temp.aq49('S', 70, 60, 'shake', 'preparing'));
select is(pg_temp.got49('e5', 70, 60),
  pg_temp.eadv49('S', 'staff', 70, 60, 'shake', 'preparing', 'ready', 'completed', 'ready', 'active', false, false,
                 'tea=completed shake=ready visit=active/null ledger=0', 'S'),
  'AC-B5 0049: guest shake preparing→ready via queue_advance_order (S, the owner)');
select pg_temp.save49('e5b', pg_temp.aq49('S', 97, 60, 'shake', 'ready'));
select is(pg_temp.got49('e5b', 97, 60),
  pg_temp.eadv49('S', 'staff', 97, 60, 'shake', 'ready', 'served', 'completed', 'served', 'completed', false, true,
                 'tea=completed shake=served visit=completed/served ledger=0', 'S'),
  'AC-B5 0049: guest shake ready→served via queue_advance_order (S: visit completed/served, still no ledger row)');

-- AC-B6 cancel refund:false on a guest = the 05 result (2) ---------------------------------------------------------------
select pg_temp.save49('c61', pg_temp.cq49('S', 71, 61, 'E2E guest left 0049', false));
select is(jsonb_build_object('r', pg_temp.r49('c61'), 'd', pg_temp.d49('c61')),
  jsonb_build_object('r', jsonb_build_object('ok', true, 'visitId', pg_temp.vid49(61),
                                             'tokenNo', (select x.token_no from public.visits x where x.id = pg_temp.vid49(61)),
                                             'visitStatus', 'cancelled', 'endReason', 'staff_cancelled',
                                             'teaState', 'cancelled', 'shakeState', 'cancelled', 'refundEntryId', null),
                     'd', '[0,0,0,0,1,1]'::jsonb),
  'AC-B6 0049: cancel refund:false on a guest → 05 result (body: cancelled/staff_cancelled, both orders cancelled, refundEntryId null; Δ audit +1, idempotency +1, no ledger/notes row)');
select is(jsonb_build_object('rows', pg_temp.vst49(61), 'audit', pg_temp.aud49(71)),
  jsonb_build_object('rows', 'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ledger=0',
    'audit', (select jsonb_build_array(jsonb_build_object(
                'actor_id', pg_temp.fx49('S'), 'actor_role', 'staff', 'action', 'visit.cancelled', 'object_type', 'visit',
                'object_id', x.id, 'center_id', x.center_id, 'reason', 'E2E guest left 0049', 'request_id', pg_temp.k49(71),
                'before', jsonb_build_object('status', 'active', 'tea_state', 'queued', 'shake_state', 'locked'),
                'after', jsonb_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled', 'tea_state', 'cancelled',
                                            'shake_state', 'cancelled', 'token_no', x.token_no, 'service_day', x.service_day,
                                            'refund_entry_id', null)))
                from public.visits x where x.id = pg_temp.vid49(61))),
  'AC-B6 0049: cancel refund:false on a guest → 05 result (rows: visit cancelled/staff_cancelled, open orders cancelled, 0 ledger rows; exactly one visit.cancelled row, refund_entry_id null)');

-- AC-B6 placement of the guest refusal in step (3): after the authZ forbidden, before the reason check (2) ---------------
select is(jsonb_build_object('cancel', pg_temp.ns49('cb1', pg_temp.cq49('CB', 80, 62, 'E2E guest refund 0049', true)),
                             'refund', pg_temp.ns49('cb2', pg_temp.rq49('CB', 81, 62, 'E2E guest refund 0049'))),
  jsonb_build_object('cancel', pg_temp.ens49('forbidden'), 'refund', pg_temp.ens49('forbidden')),
  'AC-B6 0049: cancel refund:true / refund on a guest by CB (center admin of another center) → forbidden, not stored (authZ comes before the guest refusal)');
select is(jsonb_build_object('cancel', pg_temp.ns49('bl1', pg_temp.cq49('S', 82, 62, '   ', true)),
                             'refund', pg_temp.ns49('bl2', pg_temp.rq49('S', 83, 63, null))),
  jsonb_build_object('cancel', jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitKind', 'guest'),
                                                  'd', '[0,0,0,0,0,0]'::jsonb),
                     'refund', jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitKind', 'guest'),
                                                  'd', '[0,0,0,0,0,0]'::jsonb)),
  'AC-B6 0049: cancel refund:true (blank reason) / refund (null reason) on a guest → not_refundable {visitKind:guest}, not stored (the guest refusal sits before the D-41 and reason checks, spec M5 parts 2–3)');

-- AC-B6 the refusals (3) ----------------------------------------------------------------------------------------------
select pg_temp.save49('rt62', pg_temp.cq49('S', 72, 62, 'E2E guest refund 0049', true));
select is(pg_temp.ref49('rt62', 'S', 72, 62),
  pg_temp.eref49('tea=queued shake=locked visit=active/null ledger=0'),
  'AC-B6 0049: cancel refund:true on a guest → not_refundable {visitKind:guest}, no idempotency row, nothing written (the visit stays active, orders unchanged)');
select pg_temp.save49('rf63', pg_temp.rq49('S', 73, 63, 'E2E guest refund 0049'));
select is(pg_temp.ref49('rf63', 'S', 73, 63),
  pg_temp.eref49('tea=queued shake=locked visit=active/null ledger=0'),
  'AC-B6 0049: refund on an active guest → not_refundable {visitKind:guest}, not stored (no visitStatus, no idempotency row, nothing written)');
select pg_temp.save49('rf61', pg_temp.rq49('S', 74, 61, 'E2E guest refund 0049'));
select is(pg_temp.ref49('rf61', 'S', 74, 61),
  pg_temp.eref49('tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ledger=0'),
  'AC-B6 0049: refund on a cancelled guest → not_refundable {visitKind:guest}, not stored (no ledger row, no idempotency row)');

-- 11 A5 AC-18 (guest ready → cancelled): S starts V62's tea at Q (FIFO-first there) and marks it ready (1)
select pg_temp.save49('g62s', pg_temp.sq49('S', 98, 62, 'tea'));
select pg_temp.save49('g62r', pg_temp.aq49('S', 99, 62, 'tea', 'preparing'));
select is(format('%s %s %s', pg_temp.r49('g62s') ->> 'state', pg_temp.r49('g62r') ->> 'state', pg_temp.vst49(62)),
  'preparing ready tea=ready shake=locked visit=active/null ledger=0',
  'AC-18 0049 setup: V62''s guest tea started and marked ready by S (owner S)');

-- AC-B6 not stored, proven: the same keys then carry a cancel refund:false (another body, so another hash) → ok (1)
select pg_temp.save49('fu72', pg_temp.cq49('S', 72, 62, 'E2E guest left 0049', false, 172));
select pg_temp.save49('fu73', pg_temp.cq49('S', 73, 63, 'E2E guest left 0049', false, 173));
select is(jsonb_build_object('k72', jsonb_build_object('ok', pg_temp.r49('fu72') -> 'ok', 'code', pg_temp.r49('fu72') -> 'code',
                                                       'd', pg_temp.d49('fu72'), 'rows', pg_temp.vst49(62)),
                             'k73', jsonb_build_object('ok', pg_temp.r49('fu73') -> 'ok', 'code', pg_temp.r49('fu73') -> 'code',
                                                       'd', pg_temp.d49('fu73'), 'rows', pg_temp.vst49(63))),
  jsonb_build_object('k72', jsonb_build_object('ok', true, 'code', null, 'd', '[0,0,0,0,1,1]'::jsonb,
                                               'rows', 'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ledger=0'),
                     'k73', jsonb_build_object('ok', true, 'code', null, 'd', '[0,0,0,0,1,1]'::jsonb,
                                               'rows', 'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ledger=0')),
  'AC-B6 0049: same key, then cancel refund:false → ok (the keys of the cancel refund:true and the refund refusals were never stored: no replay, no idempotency_conflict; both guests ended)');
select is(
  (select format('tea=%s owner_is_S=%s ready_at_set=%s S_open=%s', o.state, (o.owner_id = pg_temp.fx49('S'))::text,
                 (o.ready_at is not null)::text,
                 (select count(*) from public.orders x where x.owner_id = pg_temp.fx49('S') and x.state in ('preparing', 'ready')))
     from public.orders o where o.id = pg_temp.ord49(62, 'tea')),
  'tea=cancelled owner_is_S=true ready_at_set=true S_open=0',
  'AC-18 0049: the cancel moved V62''s ready guest tea to cancelled; S stays on the row as history and holds no open order');

-- AC-B6 admin_adjust_credits naming a guest visit (1) ----------------------------------------------------------------------
select is(pg_temp.ns49('aj1', format('select public.admin_adjust_credits(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, 1, %L::text, %L::uuid)',
                                    pg_temp.fx49('CA'), pg_temp.k49(87), pg_temp.h49(87), pg_temp.fx49('G'), pg_temp.fx49('m95@G'),
                                    'E2E guest adjust 0049', pg_temp.vid49(61))),
  pg_temp.ens49('invalid_visit'),
  'AC-B6 0049: admin_adjust_credits naming a guest → invalid_visit (CA at G, +1 to M''s membership linked to the cancelled guest V61; not stored, nothing written)');

-- AC-B7 close_stale_visits closes a stale guest visit (5) -----------------------------------------------------------------
insert into pg_temp.ck_fx (label, id)
  select l, v from (values ('v:g64', pg_temp.vid49(64)), ('v:g65', pg_temp.vid49(65))) as x(l, v) where v is not null;
update public.centers set timezone = 'Pacific/Kiritimati' where id = pg_temp.ck('P');
select is(pg_temp.stale49(), array['v:g64', 'v:g65'],
  'AC-B7 0049: stale guest → day_closed (own stale set) — guard: before the call the stale active visits are exactly the two guests at P (P moved from Pago Pago to Kiritimati)');
select is(pg_temp.csv49(), '{"n": 2, "d": [0, 0, 0, 0, 2, 0]}'::jsonb,
  'AC-B7 0049: stale guest → day_closed (own stale set) — close_stale_visits() returns 2 (= the own stale set) and writes only 2 audit rows (no visit, order, ledger, notes or idempotency row)');
select is('g64: ' || pg_temp.vst49(64) || ' | g65: ' || pg_temp.vst49(65),
  'g64: tea=cancelled shake=cancelled visit=cancelled/day_closed ledger=0 | g65: tea=served shake=cancelled visit=cancelled/day_closed ledger=0',
  'AC-B7 0049: stale guest → day_closed, orders cancelled, 0 ledger (own stale set) — open orders cancelled, a served tea kept, visit cancelled/day_closed, no ledger row');
select is(jsonb_build_object('g64', pg_temp.dca49(64), 'g65', pg_temp.dca49(65)),
  jsonb_build_object('g64', pg_temp.edca49(64, 'queued', 'locked', 'cancelled', 'cancelled'),
                     'g65', pg_temp.edca49(65, 'served', 'locked', 'served', 'cancelled')),
  'AC-B7 0049: stale guest → one system visit.day_closed (own stale set) — exactly one row per guest, actor null / system, before/after exact, source schedule');
select is(cardinality(pg_temp.stale49()), 0,
  'AC-B7 0049: stale guest → day_closed (own stale set) — 0 stale active visits remain after the run');

-- AC-B7 catalog (1): SKIP LOCKED only, no share lock (0036 l.683–689 kept), no advisory lock, the member branch kept and
-- the guest branch locking the visit row itself (spec M5 part 4)
select is(
  (select format('skip_locked=%s share_lock=%s advisory=%s member_lock=%s visit_lock=%s',
                 (p.prosrc ~* 'for\s+update\s+skip\s+locked')::text,
                 (p.prosrc ~* 'for\s+(no\s+key\s+|key\s+)?share')::text,
                 (p.prosrc ~* 'pg_advisory')::text,
                 (p.prosrc ~* 'from\s+public\.center_memberships(\s+\w+)?\s+where\s+(\w+\.)?id\s*=\s*r\.membership_id\s+for\s+update\s+skip\s+locked')::text,
                 (p.prosrc ~* 'from\s+public\.visits(\s+\w+)?\s+where\s+(\w+\.)?id\s*=\s*r\.id\s+for\s+update\s+skip\s+locked')::text)
     from pg_proc p where p.oid = to_regprocedure('private.close_stale_visits()')),
  'skip_locked=true share_lock=false advisory=false member_lock=true visit_lock=true',
  'AC-B7 0049: close_stale_visits prosrc: skip locked, no share, guest branch locks public.visits (FOR UPDATE SKIP LOCKED on the visit row; member branch unchanged; no advisory lock)');


-- =====================================================================================================================
-- part B5: reads of guest visits (AC-B5 read half, UX-AC-B14) (8)
-- Spec: spec-07b.md M5 part 5 (staff_queue / staff_unserved_visits: `is_own` = coalesce(v.user_id = auth.uid(),
--   false), `v.kind as visit_kind` as the 24th column after `refunded`; staff_unserved_visits also `and v.kind =
--   'member'`; queue_visit_extras unchanged, so a guest row gets member_name null and refunded false), M5 part 6
--   (console_audit_events + `vi.kind as visit_kind` last); AC-B5 (staff_queue guest rows, staff_unserved_visits never
--   lists a guest, tv_board unchanged, console_audit_events.visit_kind = 'guest' with subject_name null and token_no
--   set); UX-AC-B14 (pgTAP only, T-B6); Test strategy §3 row B5; plan-07b B5 "Tests first (tester, 15 Dec)".
-- Data: the guests of parts B3/B4 (G: keys 1, 2, 3, 50, 60–63; H: key 4; X: the owner-built token 9999; P: 64, 65,
--   day_closed) plus a member twin at G through the real writers: M checks in (key 90), S cancels it without a refund
--   (key 91), M checks in again (key 92, active). Readers: S (staff at G, H, E, X, P), PA (platform admin, no center
--   role: reads every audit row and every visit/order under RLS), anon (tv_board). Every read runs as that role with
--   real session claims (ck_as, D-34) and is caught: a missing column is one not-ok line, never a file abort.
-- Red before B5 (M5 parts 5–6 absent; CI db): every read naming visit_kind raises 42703 `column … visit_kind does not
--   exist` (caught, shown in the line); staff_queue guest rows have is_own null (07-A `v.user_id = auth.uid()`), not
--   false; staff_unserved_visits lists the cancelled guests (v:k61–v:k63 at G, the day_closed v:g64 / v:g65 at P).
-- Green on arrival (listed, not red evidence): the tv_board line (function unchanged by design, B-6 (a)).

-- B5 setup through the writers: the member twin at G (M check-in, S cancel without refund, M check-in again)
select pg_temp.save49('m90', pg_temp.ck_q(pg_temp.fx49('M'), pg_temp.k49(90), pg_temp.h49(90), 'e2e-g49-g',
                                          pg_temp.fx49('G:tea'), false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'), 1000));
select pg_temp.save49('c90', pg_temp.cq49('S', 91, 90, 'E2E member left 0049', false));
select pg_temp.save49('m92', pg_temp.ck_q(pg_temp.fx49('M'), pg_temp.k49(92), pg_temp.h49(92), 'e2e-g49-g',
                                          pg_temp.fx49('G:tea'), false, pg_temp.fx49('G:hot'), pg_temp.fx49('G:shake'), 1000));

-- labels (owner): v:k<n> = the visit written under key n; v:h1 / v:h3 = the AC-B2 member check-ins at H; v:cap = the
-- owner-built token-9999 guest at X (v:g64 / v:g65 exist since part B4)
insert into pg_temp.ck_fx (label, id)
select l, v from (
  select 'v:k' || n as l, pg_temp.vid49(n) as v from unnest(array[1, 2, 3, 4, 50, 60, 61, 62, 63, 90, 92]) as n
  union all select 'v:h1', (select x.id from public.visits x where x.request_id = pg_temp.ck_k(4901))
  union all select 'v:h3', (select x.id from public.visits x where x.request_id = pg_temp.ck_k(4903))
  union all select 'v:cap', (select x.id from public.visits x where x.id = '00000000-0000-4000-8000-0000000b49cc')
) q where v is not null and not exists (select 1 from pg_temp.ck_fx f where f.id = q.v);

-- this file's visits by kind (owner; visits.kind exists since B2), readable by every role
create temp table t49_guest as select x.id from public.visits x where x.kind = 'guest';
create temp table t49_member as select x.id from public.visits x where x.kind = 'member';
grant select on pg_temp.t49_guest, pg_temp.t49_member to public;

-- one read (first column of the first row, as text) as a persona ('anon' = role anon with anon claims; else ck_as
-- with a live session); any error → '<sqlstate> <message>'; back to the owner after
create function pg_temp.rd49(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text; v_u uuid := case when p_persona = 'anon' then null else pg_temp.fx49(p_persona) end;
begin
  if p_persona = 'anon' then
    perform pg_temp.ck_owner();
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
  else
    perform pg_temp.ck_as(v_u);
  end if;
  begin
    execute p_sql into v;
  exception when others then
    v := sqlstate || ' ' || sqlerrm;
  end;
  perform pg_temp.ck_owner();
  return coalesce(v, '<null>');
end $$;
-- token of the visit with label p (owner)
create function pg_temp.tok49(p_label text) returns int language plpgsql as $$
declare v int;
begin
  perform pg_temp.ck_owner();
  select x.token_no into v from public.visits x where x.id = pg_temp.fx49(p_label);
  return v;
end $$;

-- AC-B5 staff_queue guest rows (1): as S, every guest row of S's queue (today at G, H, X) — visit_kind guest,
-- member_name null, is_own false (coalesced), refunded false. visit_kind is read in its own statement, so before B5
-- the other three columns still show their values (is_own null there).
select is(
  'visit_kind=' || pg_temp.rd49('S', $q$ select coalesce(string_agg(distinct q.visit_kind::text, ',' order by q.visit_kind::text), '<no row>')
                                       from public.staff_queue q join pg_temp.t49_guest g on g.id = q.visit_id $q$)
  || ' ' || pg_temp.rd49('S', $q$ select format('rows=%s member_name=%s is_own=%s refunded=%s', count(*),
                                              coalesce(string_agg(distinct coalesce(q.member_name, '<null>'), ','), '<no row>'),
                                              coalesce(string_agg(distinct coalesce(q.is_own::text, '<null>'), ','), '<no row>'),
                                              coalesce(string_agg(distinct coalesce(q.refunded::text, '<null>'), ','), '<no row>'))
                                   from public.staff_queue q join pg_temp.t49_guest g on g.id = q.visit_id $q$),
  'visit_kind=guest rows=10 member_name=<null> is_own=false refunded=false',
  'AC-B5 0049: staff_queue guest row: visit_kind guest, member_name null, is_own false, refunded false (as S: the 10 guest visits of today at G, H and X, active, completed and cancelled)');

-- AC-B5 staff_queue member rows (1): as S, the member visits of today at G and H — visit_kind member
select is(
  pg_temp.rd49('S', $q$ select coalesce(string_agg(f.label || '=' || q.visit_kind::text, ',' order by f.label collate "C"), '<no row>')
                          from public.staff_queue q
                          join pg_temp.t49_member m on m.id = q.visit_id
                          join pg_temp.ck_fx f on f.id = q.visit_id $q$),
  'v:h1=member,v:h3=member,v:k90=member,v:k92=member',
  'AC-B5 0049: staff_queue member rows: visit_kind member (as S: the AC-B2 check-ins at H, M''s cancelled and active visits at G)');

-- UX-AC-B14 (1): as S, staff_unserved_visits over this file's labelled visits lists the cancelled member twin only;
-- guard (owner): the guests that must be absent are cancelled with a cancelled shake, as the twin is
select is(
  pg_temp.rd49('S', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '<none>')
                          from public.staff_unserved_visits q join pg_temp.ck_fx f on f.id = q.visit_id
                         where f.label like 'v:%' $q$)
  || ' guard=' || (select string_agg(f.label || ':' || x.status || '/' || s.state, ',' order by f.label collate "C")
                     from pg_temp.ck_fx f
                     join public.visits x on x.id = f.id
                     join public.orders s on s.visit_id = x.id and s.kind = 'shake'
                    where f.label in ('v:g64', 'v:g65', 'v:k61', 'v:k62', 'v:k63', 'v:k90')),
  'v:k90 guard=v:g64:cancelled/cancelled,v:g65:cancelled/cancelled,v:k61:cancelled/cancelled,v:k62:cancelled/cancelled,v:k63:cancelled/cancelled,v:k90:cancelled/cancelled',
  'UX-AC-B14 0049: staff_unserved_visits lists the member twin, not the cancelled guest (as S: v:k90 only; the staff-cancelled guests at G and the day_closed guests at P are absent, each with a cancelled shake)');

-- AC-B5 tv_board (1): as anon, G's board holds the guests' token rows (tea queued of v:k1, v:k2, v:k3, v:k50) beside
-- M's active visit; the result type is the 05 one. 11 E-5 (O-1 (a), AC-21): no served row on the board, so the served
-- shake of the completed v:k60 is absent (it was on the board within the 05 linger).
select is(
  pg_temp.rd49('anon', $q$ select coalesce(string_agg(format('%s:%s:%s', t.token_no, t.kind, t.state), ',' order by t.token_no, t.kind), '<no row>')
                             from public.tv_board('e2e-g49-g') t $q$)
  || ' result=' || coalesce(replace(pg_get_function_result(to_regprocedure('public.tv_board(text)')), 'public.', ''), '<missing>'),
  (select string_agg(e, ',' order by n, k)
     from (values (pg_temp.tok49('v:k1'), 'tea', pg_temp.tok49('v:k1') || ':tea:queued'),
                  (pg_temp.tok49('v:k2'), 'tea', pg_temp.tok49('v:k2') || ':tea:queued'),
                  (pg_temp.tok49('v:k3'), 'tea', pg_temp.tok49('v:k3') || ':tea:queued'),
                  (pg_temp.tok49('v:k50'), 'tea', pg_temp.tok49('v:k50') || ':tea:queued'),
                  (pg_temp.tok49('v:k92'), 'tea', pg_temp.tok49('v:k92') || ':tea:queued')) as x(n, k, e))
  || ' result=TABLE(token_no integer, kind order_kind, state order_state, queued_at timestamp with time zone, state_changed_at timestamp with time zone)',
  'AC-B5 0049: tv_board(A) shows the guest''s open token rows, no served row (11 E-5); pg_get_function_result unchanged (as anon at G: the guests'' token / kind / state rows beside the member''s, no id; same result type)');

-- AC-B5 console_audit_events (4): as PA, the guest's rows of each action — visit_kind guest, token_no = the visit's
-- token, subject_name null (L-4: rows found by object_id, never by the bigint id)
create function pg_temp.cae49(p_action text, p_object uuid) returns text language sql as $$
  select pg_temp.rd49('PA', format(
    $q$ select format('rows=%%s visit_kind=%%s token=%%s subject_name=%%s', count(*),
                      coalesce(string_agg(distinct coalesce(a.visit_kind::text, '<null>'), ','), '<no row>'),
                      coalesce(string_agg(distinct coalesce(a.token_no::text, '<null>'), ','), '<no row>'),
                      coalesce(string_agg(distinct coalesce(a.subject_name, '<null>'), ','), '<no row>'))
          from public.console_audit_events a where a.action = %L and a.object_id = %L $q$, p_action, p_object)) $$;
select is(pg_temp.cae49(x.action, x.obj),
  format('rows=%s visit_kind=guest token=%s subject_name=<null>', x.n, pg_temp.tok49(x.vis)),
  format('AC-B5 0049: console_audit_events guest %s: visit_kind guest, token_no set, subject_name null (as PA; %s)', x.action, x.what))
  from (values (1, 'visit.guest_created', pg_temp.vid49(60), 'v:k60', 1, 'v:k60''s create row'),
               (2, 'order.advanced', pg_temp.ord49(60, 'tea'), 'v:k60', 4, 'the four tea transitions of v:k60 (start, ready, served, completed), object = the order'),
               (3, 'visit.cancelled', pg_temp.vid49(61), 'v:k61', 1, 'S''s cancel of v:k61'),
               (4, 'visit.day_closed', pg_temp.fx49('v:g64'), 'v:g64', 1, 'the system close of v:g64 at P')
       ) as x(i, action, obj, vis, n, what)
 order by x.i;

select * from finish();
rollback;
