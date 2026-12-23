-- 07-B step B1: characterization first (spec-07b Test strategy §2; plan-07b B1 + tester annotation). Expected GREEN on
-- the 07-A HEAD (before M4) and GREEN, unedited, through B2–B10b (B-6 (a)): it pins 04/05/07-A behaviour for MEMBER
-- visits that 07-B must keep.
--   (1) every 04/05/07-A writer × a member visit: member_check_in (body keys and values, token n+1, debit −1, audit
--       row); queue_advance_order over every tea/shake edge (response, row deltas, one order.advanced row each);
--       member_complete_tea (staff actor → not_found, nothing written; own visit → ok, actor_role self);
--       queue_cancel_visit without refund (body, rows, one visit.cancelled row, refund_entry_id null) and with refund
--       (one visit.cancelled row carrying refund_entry_id + balance_after, no credit.refunded row); queue_refund_visit
--       ok / already_refunded / not_refundable; admin_adjust_credits linked +1 on a served visit; and
--       private.close_stale_visits() on a stale member visit (timezone trick: a real check-in at a Pacific/Pago_Pago
--       center, then the center moved to Pacific/Kiritimati; counted from this file's own stale set, 0036 l.606).
--   (2) B-6 (a) byte identity: literal md5(prosrc) + attributes (language, SECURITY DEFINER, volatility, result,
--       argument types, OUT columns, proconfig) + EXECUTE (PUBLIC, anon, authenticated, service_role) of
--       queue_advance_order, member_complete_tea, member_check_in, admin_adjust_credits, close_visit, day_close_visit,
--       tv_board, tv_settings. md5 literals = md5 of each function's latest `create`/`create or replace` body between
--       the dollar quotes in supabase/migrations (prosrc is that literal); the actual values are printed by one diag
--       line, and pgTAP prints have/want on a mismatch.
--       11 Q-P1 (value swap, A4): row 7 tv_board = md5 of the 11-M2 Part 5 body (spec "Part 5" code block, lines
--       `select v.token_no …` to `limit 200` verbatim, 2-space indent as in the spec; prosrc = everything between the
--       dollar quotes, so md5 covers newline + those 8 lines + newline, the same method that reproduces row 8's 06
--       literal; A4 fix: the first literal omitted the two newlines; no served rows, no platform_settings read).
--       Rows 1 and 5 (A5 fix): md5 of the 11-M2 bodies between the dollar quotes (same method; it reproduces the 05
--       literals a3ad356e… and 7bbb6496… from 20261210000002). The spec gives these two as 05 body + listed edits, not
--       verbatim, so each M2 body was diffed against its 05 body: close_visit = one edit (cancel set + 'ready', spec
--       Part 5); queue_advance_order = exactly spec Part 5's edits (step (3) edges, not_owner after state_changed,
--       audit after.owner_id, response ownerId). Computed locally, then matched to the A5 run's diag line.
--       11 A5 (E-5, U-6): queued is left only through public.queue_start_order (pg_temp.st50; S becomes the owner) and the
--       owner steps preparing → ready → served; responses gain ownerId (open states only) and order.advanced after gains
--       owner_id (member_complete_tea unchanged); V1's walk is 7 transitions (plan 51 → 53), V2's tea passes ready.
--   (3) the values of the 23 existing staff_queue / staff_unserved_visits columns for member rows, read BY NAME
--       (to_jsonb of the row, never position), incl. is_own true/false and refunded false/true (refund and the 07-A
--       visit-linked adjustment); timestamps compared with the base rows.
--   (4) 07-A visits/orders columns (name:type:nullability) and constraint names (name:contype) as "07-A set ⊆
--       current". Tester correction to §2 (4): nullability is NOT pinned for visits.membership_id, visits.user_id and
--       orders.user_id (M4 relaxes them by design; 0048 owns them). New 07-B columns/constraints do not break it.
-- Key sets and row effects only: no jsonb key order, no staff_queue row order, no EXPLAIN plan.
-- Fixtures: test-utils/checkin_prelude_04.psql only (helpers; writes nothing on load). pgTAP personas
-- +91 90000 03080–03092 (ck_user 80–92), fresh centers "E2E C7b K" (Asia/Kolkata) and "E2E C7b P"
-- (Pacific/Pago_Pago → Pacific/Kiritimati), menus "E2E C7b …"; staff S = u90, center admin CA = u92 at K, SM = u91
-- (staff at K and member at K, for is_own true). In-transaction, rolled back. No fixture user, center or wallet is
-- read or written; no 07-B object is referenced.
-- Calls run as service_role with service-role claims (as the Edge Functions), then every deferred check is forced and
-- deferred again as the owner (H-4); any error → {"raised": sqlstate, "message": …} with the call's effects rolled
-- back. Label lookups go through pg_temp.fx50 (null for an unknown label): a failed setup is a not-ok line, never an
-- aborted file.
begin;
create extension if not exists pgtap with schema extensions;
select plan(53);

\ir test-utils/checkin_prelude_04.psql

-- helpers -----------------------------------------------------------------------------------------------------------
-- label → id (null when unknown; never raises)
create function pg_temp.fx50(p_label text) returns uuid language sql stable as $$
  select f.id from pg_temp.ck_fx f where f.label = p_label $$;
-- id → label ('<null>' / '<unlabelled>')
create function pg_temp.lbl50(p_id uuid) returns text language sql stable as $$
  select case when p_id is null then '<null>'
              else coalesce((select f.label from pg_temp.ck_fx f where f.id = p_id), '<unlabelled>') end $$;
create function pg_temp.k50(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9050-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h50(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-c7b-request-' || p_n, 'UTF8')), 'hex') $$;
-- sorted keys of a jsonb object (null for anything else)
create function pg_temp.keys50(p jsonb) returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'object'
              then array(select k from jsonb_object_keys(p) k order by k collate "C") end $$;

-- one statement returning one jsonb, as service_role with service-role claims, then H-4 as the owner
create function pg_temp.call50(p_sql text) returns jsonb language plpgsql as $$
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
-- {"r": response, "d": [Δvisits, Δorders, Δcredit_ledger, Δaudit_events, Δidempotency_keys]}
create function pg_temp.run50(p_sql text) returns jsonb language plpgsql as $$
declare b int[]; a int[]; r jsonb;
begin
  perform pg_temp.ck_owner();
  b := pg_temp.ck_counts();
  r := pg_temp.call50(p_sql);
  a := pg_temp.ck_counts();
  return jsonb_build_object('r', r, 'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]));
end $$;
create temp table t50_r (name text primary key, j jsonb);
create function pg_temp.save50(p_name text, p_sql text) returns void language plpgsql as $$
begin
  insert into pg_temp.t50_r (name, j) values (p_name, pg_temp.run50(p_sql));
end $$;
create function pg_temp.r50(p_name text) returns jsonb language sql stable as $$
  select j -> 'r' from pg_temp.t50_r where name = p_name $$;
create function pg_temp.d50(p_name text) returns jsonb language sql stable as $$
  select j -> 'd' from pg_temp.t50_r where name = p_name $$;

-- the audit rows written under one request key (all actions), as jsonb objects of their audited columns
create function pg_temp.aud50(p_request uuid) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                        'object_type', a.object_type, 'object_id', a.object_id,
                                        'center_id', a.center_id, 'reason', a.reason, 'request_id', a.request_id,
                                        'before', a.before, 'after', a.after) order by a.id)
      from public.audit_events a where a.request_id = p_request), '[]'::jsonb);
end $$;
-- one expected audit row
create function pg_temp.ea50(p_actor uuid, p_role text, p_action text, p_otype text, p_oid uuid, p_center uuid,
                             p_reason text, p_request uuid, p_before jsonb, p_after jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object('actor_id', p_actor, 'actor_role', p_role, 'action', p_action, 'object_type', p_otype,
                            'object_id', p_oid, 'center_id', p_center, 'reason', p_reason, 'request_id', p_request,
                            'before', p_before, 'after', p_after) $$;

-- call texts (labels resolved with fx50; a missing label becomes a null argument → a not-ok line)
create function pg_temp.adv50(p_actor text, p_n int, p_order text, p_expected text) returns text language sql stable as $$
  select format('select public.queue_advance_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.order_state)',
                pg_temp.fx50(p_actor), pg_temp.k50(p_n), pg_temp.h50(p_n), pg_temp.fx50(p_order), p_expected) $$;
create function pg_temp.st50(p_actor text, p_n int, p_order text) returns text language sql stable as $$
  select format('select public.queue_start_order(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                pg_temp.fx50(p_actor), pg_temp.k50(p_n), pg_temp.h50(p_n), pg_temp.fx50(p_order)) $$;
create function pg_temp.mct50(p_actor text, p_n int, p_visit text) returns text language sql stable as $$
  select format('select public.member_complete_tea(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                pg_temp.fx50(p_actor), pg_temp.k50(p_n), pg_temp.h50(p_n), pg_temp.fx50(p_visit)) $$;
create function pg_temp.cv50(p_actor text, p_n int, p_visit text, p_reason text, p_refund boolean) returns text
language sql stable as $$
  select format('select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
                pg_temp.fx50(p_actor), pg_temp.k50(p_n), pg_temp.h50(p_n), pg_temp.fx50(p_visit), p_reason, p_refund) $$;
create function pg_temp.rv50(p_actor text, p_n int, p_visit text, p_reason text) returns text language sql stable as $$
  select format('select public.queue_refund_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                pg_temp.fx50(p_actor), pg_temp.k50(p_n), pg_temp.h50(p_n), pg_temp.fx50(p_visit), p_reason) $$;
create function pg_temp.adj50(p_actor text, p_n int, p_center text, p_membership text, p_qty int, p_reason text,
                              p_visit text) returns text language sql stable as $$
  select format('select public.admin_adjust_credits(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::integer, '
                '%L::text, %L::uuid)',
                pg_temp.fx50(p_actor), pg_temp.k50(p_n), pg_temp.h50(p_n), pg_temp.fx50(p_center),
                pg_temp.fx50(p_membership), p_qty, p_reason, pg_temp.fx50(p_visit)) $$;

-- register a member's newest visit at a center and its two orders: v:<label>, o:<label>:tea, o:<label>:shake
create function pg_temp.reg50(p_label text, p_user text, p_center text) returns void language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.ck_owner();
  v := pg_temp.ck_visit(pg_temp.fx50(p_user), pg_temp.fx50(p_center));
  if v is null then
    return;
  end if;
  insert into pg_temp.ck_fx (label, id) values ('v:' || p_label, v);
  insert into pg_temp.ck_fx (label, id)
  select 'o:' || p_label || ':' || o.kind::text, o.id from public.orders o where o.visit_id = v;
end $$;

-- a ledger entry id of a visit by type (owner; null when none)
create function pg_temp.eid50(p_visit text, p_type text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.ck_owner();
  select e.id into v from public.credit_ledger e where e.visit_id = pg_temp.fx50(p_visit) and e.entry_type::text = p_type;
  return v;
end $$;
-- the ledger rows of a visit as 'type:qty:membership' (owner)
create function pg_temp.led50(p_visit text) returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((select string_agg(e.entry_type::text || ':' || e.quantity || ':' || pg_temp.lbl50(e.membership_id),
                                     ',' order by e.entry_type::text collate "C")
                     from public.credit_ledger e where e.visit_id = pg_temp.fx50(p_visit)), '<none>');
end $$;
-- one ledger entry with its notes row (owner), labels for ids
create function pg_temp.ln50(p_entry uuid) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return (select jsonb_build_object(
                   'type', e.entry_type::text, 'qty', e.quantity, 'membership', pg_temp.lbl50(e.membership_id),
                   'user', pg_temp.lbl50(e.user_id), 'center', pg_temp.lbl50(e.center_id),
                   'visit', pg_temp.lbl50(e.visit_id),
                   'notes', (select jsonb_agg(jsonb_build_object('user', pg_temp.lbl50(n.user_id),
                                                                 'center', pg_temp.lbl50(n.center_id),
                                                                 'reason', n.reason,
                                                                 'actor', pg_temp.lbl50(n.actor_id),
                                                                 'actor_role', n.actor_role,
                                                                 'request_id', n.request_id))
                               from public.credit_ledger_notes n where n.entry_id = e.id))
              from public.credit_ledger e where e.id = p_entry);
end $$;

create function pg_temp.tsn50(p timestamptz) returns text language sql stable as $$
  select case when p is null then 'null' when p = now() then 'now' else 'old' end $$;
-- a visit's state (owner) + its ledger rows
create function pg_temp.vrow50(p_visit text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select format('tea=%s shake=%s visit=%s/%s ended=%s tea_cx=%s shake_cx=%s',
                t.state, s.state, x.status, coalesce(x.end_reason::text, 'null'), pg_temp.tsn50(x.ended_at),
                pg_temp.tsn50(t.cancelled_at), pg_temp.tsn50(s.cancelled_at))
    into v
    from public.visits x
    left join public.orders t on t.visit_id = x.id and t.kind = 'tea'
    left join public.orders s on s.visit_id = x.id and s.kind = 'shake'
   where x.id = pg_temp.fx50(p_visit);
  return coalesce(v, '<no visit>') || ' ledger=' || pg_temp.led50(p_visit);
end $$;

-- (3) one view row as a persona: to_jsonb(row) of public.<view> where visit_id = the visit (read by column NAME)
create function pg_temp.vq50(p_persona text, p_view text, p_visit text) returns jsonb language plpgsql as $$
declare r jsonb; v_visit uuid := pg_temp.fx50(p_visit); v_user uuid := pg_temp.fx50(p_persona);
begin
  perform pg_temp.ck_as(v_user);
  begin
    execute format('select to_jsonb(q) from public.%I q where q.visit_id = %L', p_view, v_visit) into r;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform pg_temp.ck_owner();
  return coalesce(r, '{"row": "none"}'::jsonb);
end $$;
-- a view timestamp against the base row's: null (both null) / base (equal) / mismatch
create function pg_temp.tc50(p_view text, p_base timestamptz) returns text language sql stable as $$
  select case when p_view is null and p_base is null then 'null'
              when p_view is null then 'NULL-but-base-set'
              when p_base is null then 'set-but-base-NULL'
              when p_view::timestamptz = p_base then 'base'
              else 'DIFF' end $$;
-- the 23 existing columns of one staff_queue / staff_unserved_visits row, by name, as text (owner)
create function pg_temp.rq50(j jsonb) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  if j ? 'raised' or j ? 'row' then
    return j::text;
  end if;
  select format('keys23=%s visit=%s center=%s day=%s token=%s status=%s end=%s accepted=%s ended=%s name=%s own=%s '
                'tea=%s/%s/%s/%s/%s tq=%s tsc=%s shake=%s/%s/%s sq=%s ssc=%s refunded=%s',
                (j ?& array['visit_id', 'center_id', 'service_day', 'token_no', 'visit_status', 'end_reason',
                            'accepted_at', 'ended_at', 'member_name', 'is_own', 'tea_order_id', 'tea_state',
                            'tea_label', 'temperature_label', 'surprise', 'tea_queued_at', 'tea_state_changed_at',
                            'shake_order_id', 'shake_state', 'shake_label', 'shake_queued_at',
                            'shake_state_changed_at', 'refunded'])::text,
                pg_temp.lbl50((j ->> 'visit_id')::uuid), pg_temp.lbl50((j ->> 'center_id')::uuid),
                case when (j ->> 'service_day')::date = x.service_day
                     then case when x.service_day = private.service_day(c.timezone, now()) then 'today' else 'base' end
                     else 'DIFF:' || coalesce(j ->> 'service_day', '<null>') end,
                coalesce(j ->> 'token_no', '<null>'), coalesce(j ->> 'visit_status', '<null>'),
                coalesce(j ->> 'end_reason', '<null>'),
                pg_temp.tc50(j ->> 'accepted_at', x.accepted_at), pg_temp.tc50(j ->> 'ended_at', x.ended_at),
                coalesce(j ->> 'member_name', '<null>'), coalesce(j ->> 'is_own', '<null>'),
                pg_temp.lbl50((j ->> 'tea_order_id')::uuid), coalesce(j ->> 'tea_state', '<null>'),
                coalesce(j ->> 'tea_label', '<null>'), coalesce(j ->> 'temperature_label', '<null>'),
                coalesce(j ->> 'surprise', '<null>'),
                pg_temp.tc50(j ->> 'tea_queued_at', t.queued_at),
                pg_temp.tc50(j ->> 'tea_state_changed_at', t.state_changed_at),
                pg_temp.lbl50((j ->> 'shake_order_id')::uuid), coalesce(j ->> 'shake_state', '<null>'),
                coalesce(j ->> 'shake_label', '<null>'),
                pg_temp.tc50(j ->> 'shake_queued_at', s.queued_at),
                pg_temp.tc50(j ->> 'shake_state_changed_at', s.state_changed_at),
                coalesce(j ->> 'refunded', '<null>'))
    into v
    from public.visits x
    join public.centers c on c.id = x.center_id
    left join public.orders t on t.visit_id = x.id and t.kind = 'tea'
    left join public.orders s on s.visit_id = x.id and s.kind = 'shake'
   where x.id = (j ->> 'visit_id')::uuid;
  return coalesce(v, '<no base visit> ' || j::text);
end $$;

-- (1) close: the labels of every stale active visit (spec definition, owner; unlabelled → '<unlabelled>'), sorted
create function pg_temp.stale_set50() returns text[] language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return array(select coalesce(f.label, '<unlabelled>')
                 from public.visits v
                 join public.centers c on c.id = v.center_id
                 left join pg_temp.ck_fx f on f.id = v.id
                where v.status = 'active' and v.service_day < private.service_day(c.timezone, now())
                order by coalesce(f.label, '<unlabelled>') collate "C");
end $$;
-- one direct owner call of private.close_stale_visits(): {"n": count, "d": [...]} or {"raised": …, "d": …}
create function pg_temp.csv50() returns jsonb language plpgsql as $$
declare b int[]; a int[]; v_n bigint; r jsonb;
begin
  perform pg_temp.ck_owner();
  b := pg_temp.ck_counts();
  begin
    execute 'select private.close_stale_visits()' into v_n;
    set constraints all immediate;
    set constraints all deferred;
    r := jsonb_build_object('n', v_n);
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  a := pg_temp.ck_counts();
  return r || jsonb_build_object('d', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]));
end $$;

-- (2) md5(prosrc) + attributes + EXECUTE of one function (regprocedure text), or 'missing'
create function pg_temp.fn50(p_fn text) returns text language plpgsql as $$
declare v_oid oid := to_regprocedure(p_fn); v text;
begin
  if v_oid is null then
    return 'missing';
  end if;
  select format('md5=%s lang=%s secdef=%s vol=%s retset=%s ret=%s args=%s out=%s cfg=%s exec=pub:%s,anon:%s,auth:%s,sr:%s',
                md5(p.prosrc), l.lanname, p.prosecdef::text, p.provolatile::text, p.proretset::text, rt.typname,
                coalesce(array_to_string(array(
                  select t.typname from unnest(string_to_array(p.proargtypes::text, ' ')::oid[]) with ordinality u(o, i)
                    join pg_type t on t.oid = u.o order by u.i), ','), ''),
                coalesce((select string_agg(a.n || ':' || t.typname, ',' order by a.i)
                            from unnest(p.proargnames, p.proallargtypes, p.proargmodes) with ordinality a(n, o, m, i)
                            join pg_type t on t.oid = a.o
                           where a.m = 't'), ''),
                coalesce(array_to_string(p.proconfig, ','), ''),
                exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                         where x.grantee = 0 and x.privilege_type = 'EXECUTE')::text,
                has_function_privilege('anon', v_oid, 'EXECUTE')::text,
                has_function_privilege('authenticated', v_oid, 'EXECUTE')::text,
                has_function_privilege('service_role', v_oid, 'EXECUTE')::text)
    into v
    from pg_proc p
    join pg_language l on l.oid = p.prolang
    join pg_type rt on rt.oid = p.prorettype
   where p.oid = v_oid;
  return v;
end $$;

-- setup (owner) -----------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('K', 'e2e-c7b-k', 'E2E C7b K', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('P', 'e2e-c7b-p', 'E2E C7b P', 'Pacific/Pago_Pago', true);   -- UTC−11, moved below
  perform pg_temp.ck_item(c, 'tea',   'tea_flavor',      'e2e-c7b-ginger',  'E2E C7b Ginger' || sfx,  true),
          pg_temp.ck_item(c, 'hot',   'tea_temperature', 'e2e-c7b-warm',    'E2E C7b Warm' || sfx,    true),
          pg_temp.ck_item(c, 'shake', 'shake',           'e2e-c7b-vanilla', 'E2E C7b Vanilla' || sfx, true)
    from (values ('K', ''), ('P', ' P')) as x(c, sfx);
  perform pg_temp.ck_member(80, 'K', 5);   -- V1: every edge, not_refundable, linked adjustment
  perform pg_temp.ck_member(81, 'K', 5);   -- V2: token n+1, member_complete_tea
  perform pg_temp.ck_member(82, 'K', 5);   -- V3: cancel without refund, then refund ok / already_refunded
  perform pg_temp.ck_member(83, 'K', 5);   -- V4: cancel with refund (center admin)
  perform pg_temp.ck_member(85, 'P', 5);   -- VP: the stale member visit (timezone trick)
  perform pg_temp.ck_member(91, 'K', 5);   -- SM: staff at K and member at K (V5, is_own true)
  perform pg_temp.ck_user(90);             -- S: staff at K
  perform pg_temp.ck_user(92);             -- CA: center admin at K
end $$;
-- own statement: pg_temp.ck is STABLE and does not see labels inserted in the same DO block (0032 note)
insert into public.role_assignments (user_id, role, center_id) values
  (pg_temp.ck('u90'), 'staff', pg_temp.ck('K')),
  (pg_temp.ck('u91'), 'staff', pg_temp.ck('K')),
  (pg_temp.ck('u92'), 'center_admin', pg_temp.ck('K'));

-- (1) member_check_in (10) ------------------------------------------------------------------------------------------
select pg_temp.save50('ci1', pg_temp.ck_ci('u80', 5001, 'K', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.reg50('V1', 'u80', 'K');

select is(pg_temp.d50('ci1'), pg_temp.ck_accept(),
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — V1 accept: Δ visits +1, orders +2, credit_ledger +1, audit_events +1, idempotency_keys +1');
select is(pg_temp.keys50(pg_temp.r50('ci1')),
  array['acceptedAt', 'balance', 'centerId', 'centerName', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId'],
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — body keys exactly {ok, visitId, centerId, centerName, tokenNo, serviceDay, acceptedAt, balance, tea, shake}');
select is(jsonb_build_object('tea', to_jsonb(pg_temp.keys50(pg_temp.r50('ci1') -> 'tea')),
                             'shake', to_jsonb(pg_temp.keys50(pg_temp.r50('ci1') -> 'shake'))),
  jsonb_build_object('tea', to_jsonb(array['flavorId', 'label', 'orderId', 'state', 'surprise', 'temperatureLabel']),
                     'shake', to_jsonb(array['label', 'orderId', 'shakeId', 'state'])),
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — tea keys {orderId, state, flavorId, label, temperatureLabel, surprise}, shake keys {orderId, state, shakeId, label}');
select is(pg_temp.r50('ci1') - 'acceptedAt', pg_temp.ck_expect_ok(pg_temp.fx50('v:V1')),
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — body values = the V1 rows (visit, center, orders, balance = SUM)');
select is(
  (select format('token=%s balance=%s center=%s centerId=%s day=%s tea=%s/%s/%s/%s/%s shake=%s/%s/%s',
                 r ->> 'tokenNo', r ->> 'balance', r ->> 'centerName', pg_temp.lbl50((r ->> 'centerId')::uuid),
                 case when (r ->> 'serviceDay')::date = private.service_day('Asia/Kolkata', now()) then 'today'
                      else coalesce(r ->> 'serviceDay', '<null>') end,
                 r -> 'tea' ->> 'state', pg_temp.lbl50((r -> 'tea' ->> 'flavorId')::uuid), r -> 'tea' ->> 'label',
                 r -> 'tea' ->> 'temperatureLabel', r -> 'tea' ->> 'surprise',
                 r -> 'shake' ->> 'state', pg_temp.lbl50((r -> 'shake' ->> 'shakeId')::uuid), r -> 'shake' ->> 'label')
     from (select pg_temp.r50('ci1') as r) q),
  'token=1 balance=4 center=E2E C7b K centerId=K day=today tea=queued/K:tea/E2E C7b Ginger/E2E C7b Warm/false shake=locked/K:shake/E2E C7b Vanilla',
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — V1 literal values (token 1 at a fresh center, balance 5 − 1, labels snapshotted)');
select is(
  (select format('accepted=%s', pg_temp.tc50(pg_temp.r50('ci1') ->> 'acceptedAt', v.accepted_at) || '/' ||
                                pg_temp.tsn50(v.accepted_at))
     from public.visits v where v.id = pg_temp.fx50('v:V1')),
  'accepted=base/now',
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — acceptedAt = visits.accepted_at = now()');
select is(format('ledger=%s balance=%s', pg_temp.led50('v:V1'), pg_temp.ck_balance(pg_temp.fx50('m80@K'))),
  'ledger=debit:-1:m80@K balance=4',
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — V1 ledger: exactly one debit −1 of m80@K; balance 4');
select is(pg_temp.aud50(pg_temp.ck_k(5001)),
  jsonb_build_array(pg_temp.ea50(pg_temp.fx50('u80'), 'self', 'visit.checked_in', 'visit', pg_temp.fx50('v:V1'),
    pg_temp.fx50('K'), null, pg_temp.ck_k(5001), null,
    jsonb_build_object('membership_id', pg_temp.fx50('m80@K'), 'entry_id', pg_temp.eid50('v:V1', 'debit'),
                       'token_no', 1, 'service_day', private.service_day('Asia/Kolkata', now()),
                       'tea_code', 'e2e-c7b-ginger', 'temperature_code', 'e2e-c7b-warm',
                       'shake_code', 'e2e-c7b-vanilla', 'surprise', false, 'balance_after', 4))),
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — exactly one visit.checked_in row (actor self, after keys and values exact)');

select pg_temp.save50('ci2', pg_temp.ck_ci('u81', 5002, 'K', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.reg50('V2', 'u81', 'K');
select is(format('d=%s token=%s ledger=%s balance=%s', pg_temp.d50('ci2')::text, pg_temp.r50('ci2') ->> 'tokenNo',
                 pg_temp.led50('v:V2'), pg_temp.ck_balance(pg_temp.fx50('m81@K'))),
  'd=[1, 2, 1, 1, 1] token=2 ledger=debit:-1:m81@K balance=4',
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — V2 (next member, same center and day): token n+1 = 2, one debit −1');

select pg_temp.save50('ci3', pg_temp.ck_ci('u82', 5003, 'K', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.save50('ci4', pg_temp.ck_ci('u83', 5004, 'K', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.save50('ci5', pg_temp.ck_ci('u91', 5005, 'K', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.save50('cip', pg_temp.ck_ci('u85', 5006, 'P', 'tea', 'hot', 'shake', false, 1000));
select pg_temp.reg50('V3', 'u82', 'K');
select pg_temp.reg50('V4', 'u83', 'K');
select pg_temp.reg50('V5', 'u91', 'K');
select pg_temp.reg50('VP', 'u85', 'P');
select is(format('V3=%s/%s V4=%s/%s V5=%s/%s VP=%s/%s',
                 pg_temp.r50('ci3') ->> 'tokenNo', pg_temp.d50('ci3')::text, pg_temp.r50('ci4') ->> 'tokenNo',
                 pg_temp.d50('ci4')::text, pg_temp.r50('ci5') ->> 'tokenNo', pg_temp.d50('ci5')::text,
                 pg_temp.r50('cip') ->> 'tokenNo', pg_temp.d50('cip')::text),
  'V3=3/[1, 2, 1, 1, 1] V4=4/[1, 2, 1, 1, 1] V5=5/[1, 2, 1, 1, 1] VP=1/[1, 2, 1, 1, 1]',
  'char-07b: (1) member_check_in body keys/values, token n+1, debit −1 — setup: V3, V4, V5 (SM, staff and member) at K tokens 3–5, VP at P token 1, each accepted');

-- (1) start + queue_advance_order over every edge of V1, by staff S (7) ------------------------------------------------
-- expected {r, d, audit} of one staff start/step (11 A5: ownerId = the owner while preparing/ready, else null;
-- after.owner_id = the order's owner at the time, S throughout)
create function pg_temp.eadv50(p_n int, p_actor text, p_role text, p_order text, p_kind text, p_from text, p_to text,
                               p_visit text, p_token int, p_vstatus text, p_tea text, p_shake text, p_unlocked boolean,
                               p_completed boolean) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'noop', false, 'orderId', pg_temp.fx50(p_order), 'kind', p_kind,
                            'state', p_to, 'visitId', pg_temp.fx50(p_visit), 'visitStatus', p_vstatus,
                            'tokenNo', p_token, 'teaState', p_tea, 'shakeState', p_shake,
                            'ownerId', case when p_to in ('preparing', 'ready') then pg_temp.fx50('u90') end),
    'd', '[0, 0, 0, 1, 1]'::jsonb,
    'audit', jsonb_build_array(pg_temp.ea50(pg_temp.fx50(p_actor), p_role, 'order.advanced', 'order',
      pg_temp.fx50(p_order), pg_temp.fx50('K'), null, pg_temp.k50(p_n), jsonb_build_object('state', p_from),
      jsonb_build_object('state', p_to, 'kind', p_kind, 'visit_id', pg_temp.fx50(p_visit), 'token_no', p_token,
                         'owner_id', pg_temp.fx50('u90'), 'shake_unlocked', p_unlocked,
                         'visit_completed', p_completed)))) $$;
create function pg_temp.got50(p_name text, p_n int) returns jsonb language sql as $$
  select jsonb_build_object('r', pg_temp.r50(p_name), 'd', pg_temp.d50(p_name), 'audit', pg_temp.aud50(pg_temp.k50(p_n))) $$;

select pg_temp.save50('e11', pg_temp.st50('u90', 11, 'o:V1:tea'));
select is(pg_temp.got50('e11', 11),
  pg_temp.eadv50(11, 'u90', 'staff', 'o:V1:tea', 'tea', 'queued', 'preparing', 'v:V1', 1, 'active', 'preparing', 'locked', false, false),
  'char-07b: (1) queue_start_order tea queued→preparing (response with ownerId S, Δ audit +1 idem +1, one order.advanced row exact)');
select pg_temp.save50('e12', pg_temp.adv50('u90', 12, 'o:V1:tea', 'preparing'));
select is(pg_temp.got50('e12', 12),
  pg_temp.eadv50(12, 'u90', 'staff', 'o:V1:tea', 'tea', 'preparing', 'ready', 'v:V1', 1, 'active', 'ready', 'locked', false, false),
  'char-07b: (1) queue_advance_order tea preparing→ready (response, Δ audit +1 idem +1, one order.advanced row exact)');
select pg_temp.save50('e61', pg_temp.adv50('u90', 61, 'o:V1:tea', 'ready'));
select is(pg_temp.got50('e61', 61),
  pg_temp.eadv50(61, 'u90', 'staff', 'o:V1:tea', 'tea', 'ready', 'served', 'v:V1', 1, 'active', 'served', 'locked', false, false),
  'char-07b: (1) queue_advance_order tea ready→served (response, Δ audit +1 idem +1, one order.advanced row exact)');
select pg_temp.save50('e13', pg_temp.adv50('u90', 13, 'o:V1:tea', 'served'));
select is(pg_temp.got50('e13', 13),
  pg_temp.eadv50(13, 'u90', 'staff', 'o:V1:tea', 'tea', 'served', 'completed', 'v:V1', 1, 'active', 'completed', 'queued', true, false),
  'char-07b: (1) queue_advance_order tea served→completed (shake unlocked locked→queued; one order.advanced row exact)');
select pg_temp.save50('e14', pg_temp.st50('u90', 14, 'o:V1:shake'));
select is(pg_temp.got50('e14', 14),
  pg_temp.eadv50(14, 'u90', 'staff', 'o:V1:shake', 'shake', 'queued', 'preparing', 'v:V1', 1, 'active', 'completed', 'preparing', false, false),
  'char-07b: (1) queue_start_order shake queued→preparing (response, Δ audit +1 idem +1, one order.advanced row exact)');
select pg_temp.save50('e15', pg_temp.adv50('u90', 15, 'o:V1:shake', 'preparing'));
select is(pg_temp.got50('e15', 15),
  pg_temp.eadv50(15, 'u90', 'staff', 'o:V1:shake', 'shake', 'preparing', 'ready', 'v:V1', 1, 'active', 'completed', 'ready', false, false),
  'char-07b: (1) queue_advance_order shake preparing→ready (response, Δ audit +1 idem +1, one order.advanced row exact)');
select pg_temp.save50('e62', pg_temp.adv50('u90', 62, 'o:V1:shake', 'ready'));
select is(pg_temp.got50('e62', 62),
  pg_temp.eadv50(62, 'u90', 'staff', 'o:V1:shake', 'shake', 'ready', 'served', 'v:V1', 1, 'completed', 'completed', 'served', false, true),
  'char-07b: (1) queue_advance_order shake ready→served (visit completed/served; one order.advanced row exact)');

-- (1) member_complete_tea on V2 (3) ------------------------------------------------------------------------------------
select pg_temp.save50('e16', pg_temp.st50('u90', 16, 'o:V2:tea'));
select pg_temp.save50('e17', pg_temp.adv50('u90', 17, 'o:V2:tea', 'preparing'));
select pg_temp.save50('e63', pg_temp.adv50('u90', 63, 'o:V2:tea', 'ready'));
select is(format('%s/%s %s/%s %s/%s', pg_temp.r50('e16') ->> 'ok', pg_temp.r50('e16') ->> 'state',
                 pg_temp.r50('e17') ->> 'ok', pg_temp.r50('e17') ->> 'state',
                 pg_temp.r50('e63') ->> 'ok', pg_temp.r50('e63') ->> 'state'),
  'true/preparing true/ready true/served',
  'char-07b: (1) member_complete_tea own ok / staff → not_found — setup: S takes V2''s tea queued→preparing→ready→served (start, then owner steps)');
select pg_temp.save50('t18', pg_temp.mct50('u90', 18, 'v:V2'));
select is(jsonb_build_object('r', pg_temp.r50('t18'), 'd', pg_temp.d50('t18'), 'tea', pg_temp.vrow50('v:V2')),
  jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'not_found'), 'd', '[0, 0, 0, 0, 0]'::jsonb,
                     'tea', 'tea=served shake=locked visit=active/null ended=null tea_cx=null shake_cx=null ledger=debit:-1:m81@K'),
  'char-07b: (1) member_complete_tea own ok / staff → not_found — staff S on V2 → {ok:false, code:not_found}, nothing written (not stored)');
select pg_temp.save50('t19', pg_temp.mct50('u81', 19, 'v:V2'));
select is(pg_temp.got50('t19', 19),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'noop', false, 'orderId', pg_temp.fx50('o:V2:tea'), 'kind', 'tea',
                            'state', 'completed', 'visitId', pg_temp.fx50('v:V2'), 'visitStatus', 'active',
                            'tokenNo', 2, 'teaState', 'completed', 'shakeState', 'queued'),
    'd', '[0, 0, 0, 1, 1]'::jsonb,
    'audit', jsonb_build_array(pg_temp.ea50(pg_temp.fx50('u81'), 'self', 'order.advanced', 'order',
      pg_temp.fx50('o:V2:tea'), pg_temp.fx50('K'), null, pg_temp.k50(19), jsonb_build_object('state', 'served'),
      jsonb_build_object('state', 'completed', 'kind', 'tea', 'visit_id', pg_temp.fx50('v:V2'), 'token_no', 2,
                         'shake_unlocked', true, 'visit_completed', false)))),
  'char-07b: (1) member_complete_tea own ok / staff → not_found — the member on own V2 → ok (tea completed, shake unlocked), one order.advanced row, actor_role self');

-- (3) staff_queue as CA, V2 (1) -----------------------------------------------------------------------------------------
select is(pg_temp.rq50(pg_temp.vq50('u92', 'staff_queue', 'v:V2')),
  'keys23=true visit=v:V2 center=K day=today token=2 status=active end=<null> accepted=base ended=null name=E2E Ck4 Member 81 own=false tea=o:V2:tea/completed/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V2:shake/queued/E2E C7b Vanilla sq=base ssc=base refunded=false',
  'char-07b: (3) staff_queue member row: the 23 existing columns by name (is_own true/false, refunded) — as CA, V2 active, tea completed, shake queued, is_own false, refunded false');

-- (1) queue_cancel_visit refund false on V3, by S (3) -------------------------------------------------------------------
select pg_temp.save50('c20', pg_temp.cv50('u90', 20, 'v:V3', 'E2E char07b member left', false));
select is(jsonb_build_object('r', pg_temp.r50('c20'), 'd', pg_temp.d50('c20')),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'visitId', pg_temp.fx50('v:V3'), 'tokenNo', 3, 'visitStatus', 'cancelled',
                            'endReason', 'staff_cancelled', 'teaState', 'cancelled', 'shakeState', 'cancelled',
                            'refundEntryId', null),
    'd', '[0, 0, 0, 1, 1]'::jsonb),
  'char-07b: (1) queue_cancel_visit refund false|true (body, rows, one visit.cancelled, refund_entry_id) — false: body exact, refundEntryId null; Δ audit +1 idem +1, no ledger row');
select is(pg_temp.aud50(pg_temp.k50(20)),
  jsonb_build_array(pg_temp.ea50(pg_temp.fx50('u90'), 'staff', 'visit.cancelled', 'visit', pg_temp.fx50('v:V3'),
    pg_temp.fx50('K'), 'E2E char07b member left', pg_temp.k50(20),
    jsonb_build_object('status', 'active', 'tea_state', 'queued', 'shake_state', 'locked'),
    jsonb_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled', 'tea_state', 'cancelled',
                       'shake_state', 'cancelled', 'token_no', 3,
                       'service_day', private.service_day('Asia/Kolkata', now()), 'refund_entry_id', null))),
  'char-07b: (1) queue_cancel_visit refund false|true (body, rows, one visit.cancelled, refund_entry_id) — false: exactly one visit.cancelled row, refund_entry_id null, no balance_after');
select is(pg_temp.vrow50('v:V3'),
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now tea_cx=now shake_cx=now ledger=debit:-1:m82@K',
  'char-07b: (1) queue_cancel_visit refund false|true (body, rows, one visit.cancelled, refund_entry_id) — false: V3 rows (open orders cancelled, visit cancelled/staff_cancelled, debit kept, no refund)');

-- (3) staff_unserved_visits as S, V3 before its refund (1) --------------------------------------------------------------
select is(pg_temp.rq50(pg_temp.vq50('u90', 'staff_unserved_visits', 'v:V3')),
  'keys23=true visit=v:V3 center=K day=today token=3 status=cancelled end=staff_cancelled accepted=base ended=base name=E2E Ck4 Member 82 own=false tea=o:V3:tea/cancelled/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V3:shake/cancelled/E2E C7b Vanilla sq=null ssc=base refunded=false',
  'char-07b: (3) staff_unserved_visits member row: the 23 existing columns by name (is_own true/false, refunded) — as S, V3 cancelled, not yet refunded');

-- (1) queue_refund_visit ok / already_refunded / not_refundable (4) ------------------------------------------------------
select pg_temp.save50('f24', pg_temp.rv50('u90', 24, 'v:V3', 'E2E char07b not served'));
select is(jsonb_build_object('r', pg_temp.r50('f24'), 'd', pg_temp.d50('f24')),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'entryId', pg_temp.eid50('v:V3', 'refund'), 'visitId', pg_temp.fx50('v:V3'),
                            'tokenNo', 3),
    'd', '[0, 0, 1, 1, 1]'::jsonb),
  'char-07b: (1) queue_refund_visit ok|already_refunded|not_refundable — ok: {ok, entryId = the new refund, visitId, tokenNo}; Δ ledger +1 audit +1 idem +1');
select is(jsonb_build_object('entry', pg_temp.ln50(pg_temp.eid50('v:V3', 'refund')),
                             'audit', pg_temp.aud50(pg_temp.k50(24))),
  jsonb_build_object(
    'entry', jsonb_build_object('type', 'refund', 'qty', 1, 'membership', 'm82@K', 'user', 'u82', 'center', 'K',
                                'visit', 'v:V3',
                                'notes', jsonb_build_array(jsonb_build_object('user', 'u82', 'center', 'K',
                                  'reason', 'E2E char07b not served', 'actor', 'u90', 'actor_role', 'staff',
                                  'request_id', pg_temp.k50(24)))),
    'audit', jsonb_build_array(pg_temp.ea50(pg_temp.fx50('u90'), 'staff', 'credit.refunded', 'ledger_entry',
      pg_temp.eid50('v:V3', 'refund'), pg_temp.fx50('K'), 'E2E char07b not served', pg_temp.k50(24), null,
      jsonb_build_object('membership_id', pg_temp.fx50('m82@K'), 'visit_id', pg_temp.fx50('v:V3'),
                         'debit_entry_id', pg_temp.eid50('v:V3', 'debit'), 'token_no', 3, 'quantity', 1,
                         'balance_after', 5)))),
  'char-07b: (1) queue_refund_visit ok|already_refunded|not_refundable — ok: refund +1 of m82@K on V3 with its notes row (staff) and one credit.refunded row exact');
select pg_temp.save50('f26', pg_temp.rv50('u90', 26, 'v:V3', 'E2E char07b not served again'));
select is(jsonb_build_object('r', pg_temp.r50('f26'), 'd', pg_temp.d50('f26')),
  jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'already_refunded',
                                             'entryId', pg_temp.eid50('v:V3', 'refund')),
                     'd', '[0, 0, 0, 0, 1]'::jsonb),
  'char-07b: (1) queue_refund_visit ok|already_refunded|not_refundable — second refund of V3 (new key) → already_refunded {entryId}, stored, nothing else written');
select pg_temp.save50('f27', pg_temp.rv50('u90', 27, 'v:V1', 'E2E char07b not served'));
select is(jsonb_build_object('r', pg_temp.r50('f27'), 'd', pg_temp.d50('f27')),
  jsonb_build_object('r', jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', 'completed'),
                     'd', '[0, 0, 0, 0, 1]'::jsonb),
  'char-07b: (1) queue_refund_visit ok|already_refunded|not_refundable — refund of the completed V1 → not_refundable {visitStatus completed}, stored, nothing else written');

-- (1) queue_cancel_visit refund true on V4, by CA (2) -------------------------------------------------------------------
select pg_temp.save50('c28', pg_temp.cv50('u92', 28, 'v:V4', 'E2E char07b left early', true));
select is(jsonb_build_object('r', pg_temp.r50('c28'), 'd', pg_temp.d50('c28')),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'visitId', pg_temp.fx50('v:V4'), 'tokenNo', 4, 'visitStatus', 'cancelled',
                            'endReason', 'staff_cancelled', 'teaState', 'cancelled', 'shakeState', 'cancelled',
                            'refundEntryId', pg_temp.eid50('v:V4', 'refund')),
    'd', '[0, 0, 1, 1, 1]'::jsonb),
  'char-07b: (1) queue_cancel_visit refund false|true (body, rows, one visit.cancelled, refund_entry_id) — true: body exact, refundEntryId = the new refund; Δ ledger +1 audit +1 idem +1');
select is(jsonb_build_object('entry', pg_temp.ln50(pg_temp.eid50('v:V4', 'refund')),
                             'audit', pg_temp.aud50(pg_temp.k50(28)),
                             'rows', pg_temp.vrow50('v:V4')),
  jsonb_build_object(
    'entry', jsonb_build_object('type', 'refund', 'qty', 1, 'membership', 'm83@K', 'user', 'u83', 'center', 'K',
                                'visit', 'v:V4',
                                'notes', jsonb_build_array(jsonb_build_object('user', 'u83', 'center', 'K',
                                  'reason', 'E2E char07b left early', 'actor', 'u92', 'actor_role', 'center_admin',
                                  'request_id', pg_temp.k50(28)))),
    'audit', jsonb_build_array(pg_temp.ea50(pg_temp.fx50('u92'), 'center_admin', 'visit.cancelled', 'visit',
      pg_temp.fx50('v:V4'), pg_temp.fx50('K'), 'E2E char07b left early', pg_temp.k50(28),
      jsonb_build_object('status', 'active', 'tea_state', 'queued', 'shake_state', 'locked'),
      jsonb_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled', 'tea_state', 'cancelled',
                         'shake_state', 'cancelled', 'token_no', 4,
                         'service_day', private.service_day('Asia/Kolkata', now()),
                         'refund_entry_id', pg_temp.eid50('v:V4', 'refund'), 'balance_after', 5))),
    'rows', 'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now tea_cx=now shake_cx=now ledger=debit:-1:m83@K,refund:1:m83@K'),
  'char-07b: (1) queue_cancel_visit refund false|true (body, rows, one visit.cancelled, refund_entry_id) — true: refund +1 with notes (center_admin), exactly ONE audit row (visit.cancelled with refund_entry_id + balance_after; no credit.refunded), V4 rows');

-- (1) admin_adjust_credits linked +1 on the served V1, by CA (2) ---------------------------------------------------------
select pg_temp.save50('a30', pg_temp.adj50('u92', 30, 'K', 'm80@K', 1, 'E2E char07b served late', 'v:V1'));
select is(jsonb_build_object('r', pg_temp.r50('a30'), 'd', pg_temp.d50('a30')),
  jsonb_build_object(
    'r', jsonb_build_object('ok', true, 'entryId', pg_temp.eid50('v:V1', 'adjustment'), 'balance', 5,
                            'visitId', pg_temp.fx50('v:V1')),
    'd', '[0, 0, 1, 1, 1]'::jsonb),
  'char-07b: (1) admin_adjust_credits linked +1 on a served visit — body {ok, entryId, balance 5, visitId V1}; Δ ledger +1 audit +1 idem +1');
select is(jsonb_build_object('entry', pg_temp.ln50(pg_temp.eid50('v:V1', 'adjustment')),
                             'audit', pg_temp.aud50(pg_temp.k50(30)),
                             'rows', pg_temp.vrow50('v:V1')),
  jsonb_build_object(
    'entry', jsonb_build_object('type', 'adjustment', 'qty', 1, 'membership', 'm80@K', 'user', 'u80', 'center', 'K',
                                'visit', 'v:V1',
                                'notes', jsonb_build_array(jsonb_build_object('user', 'u80', 'center', 'K',
                                  'reason', 'E2E char07b served late', 'actor', 'u92', 'actor_role', 'center_admin',
                                  'request_id', pg_temp.k50(30)))),
    'audit', jsonb_build_array(pg_temp.ea50(pg_temp.fx50('u92'), 'center_admin', 'credit.adjusted', 'ledger_entry',
      pg_temp.eid50('v:V1', 'adjustment'), pg_temp.fx50('K'), 'E2E char07b served late', pg_temp.k50(30),
      jsonb_build_object('balance', 4),
      jsonb_build_object('membership_id', pg_temp.fx50('m80@K'), 'entry_type', 'adjustment', 'quantity', 1,
                         'visit_id', pg_temp.fx50('v:V1'), 'token_no', 1, 'balance_after', 5))),
    'rows', 'tea=completed shake=served visit=completed/served ended=now tea_cx=null shake_cx=null ledger=adjustment:1:m80@K,debit:-1:m80@K'),
  'char-07b: (1) admin_adjust_credits linked +1 on a served visit — adjustment +1 of m80@K naming V1 with its notes row and one credit.adjusted row exact; V1 rows');

-- (3) staff_queue / staff_unserved_visits member rows (6) -----------------------------------------------------------------
select is(pg_temp.rq50(pg_temp.vq50('u91', 'staff_queue', 'v:V5')),
  'keys23=true visit=v:V5 center=K day=today token=5 status=active end=<null> accepted=base ended=null name=E2E Ck4 Member 91 own=true tea=o:V5:tea/queued/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V5:shake/locked/E2E C7b Vanilla sq=null ssc=base refunded=false',
  'char-07b: (3) staff_queue member row: the 23 existing columns by name (is_own true/false, refunded) — as SM, own V5: is_own true');
select is(pg_temp.rq50(pg_temp.vq50('u90', 'staff_queue', 'v:V5')),
  'keys23=true visit=v:V5 center=K day=today token=5 status=active end=<null> accepted=base ended=null name=E2E Ck4 Member 91 own=false tea=o:V5:tea/queued/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V5:shake/locked/E2E C7b Vanilla sq=null ssc=base refunded=false',
  'char-07b: (3) staff_queue member row: the 23 existing columns by name (is_own true/false, refunded) — as S, SM''s V5: is_own false');
select is(pg_temp.rq50(pg_temp.vq50('u90', 'staff_queue', 'v:V3')),
  'keys23=true visit=v:V3 center=K day=today token=3 status=cancelled end=staff_cancelled accepted=base ended=base name=E2E Ck4 Member 82 own=false tea=o:V3:tea/cancelled/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V3:shake/cancelled/E2E C7b Vanilla sq=null ssc=base refunded=true',
  'char-07b: (3) staff_queue member row: the 23 existing columns by name (is_own true/false, refunded) — as S, V3 cancelled + refunded: refunded true');
select is(pg_temp.rq50(pg_temp.vq50('u90', 'staff_unserved_visits', 'v:V3')),
  'keys23=true visit=v:V3 center=K day=today token=3 status=cancelled end=staff_cancelled accepted=base ended=base name=E2E Ck4 Member 82 own=false tea=o:V3:tea/cancelled/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V3:shake/cancelled/E2E C7b Vanilla sq=null ssc=base refunded=true',
  'char-07b: (3) staff_unserved_visits member row: the 23 existing columns by name (is_own true/false, refunded) — as S, V3 after its refund: refunded true');
select is(pg_temp.rq50(pg_temp.vq50('u90', 'staff_unserved_visits', 'v:V4')),
  'keys23=true visit=v:V4 center=K day=today token=4 status=cancelled end=staff_cancelled accepted=base ended=base name=E2E Ck4 Member 83 own=false tea=o:V4:tea/cancelled/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V4:shake/cancelled/E2E C7b Vanilla sq=null ssc=base refunded=true',
  'char-07b: (3) staff_unserved_visits member row: the 23 existing columns by name (is_own true/false, refunded) — as S, V4 (cancel with refund): refunded true');
select is(pg_temp.rq50(pg_temp.vq50('u90', 'staff_queue', 'v:V1')),
  'keys23=true visit=v:V1 center=K day=today token=1 status=completed end=served accepted=base ended=base name=E2E Ck4 Member 80 own=false tea=o:V1:tea/completed/E2E C7b Ginger/E2E C7b Warm/false tq=base tsc=base shake=o:V1:shake/served/E2E C7b Vanilla sq=base ssc=base refunded=true',
  'char-07b: (3) staff_queue member row: the 23 existing columns by name (is_own true/false, refunded) — as S, V1 completed with a visit-linked adjustment: refunded true (07-A D-63)');

-- (1) private.close_stale_visits() on a stale member visit (4) -----------------------------------------------------------
-- timezone trick (0036 §8): VP is a real check-in at P (Pacific/Pago_Pago, UTC−11); moving P to Pacific/Kiritimati
-- (UTC+14, always one or two dates ahead) makes VP's service day earlier than P's current day.
update public.centers set timezone = 'Pacific/Kiritimati' where id = pg_temp.ck('P');
select is(pg_temp.stale_set50(), array['v:VP'],
  'char-07b: (1) close_stale_visits closes a stale member visit (own stale set) — guard: before the call the stale active visits are exactly VP (P moved to Pacific/Kiritimati)');
select is(pg_temp.csv50(), '{"n": 1, "d": [0, 0, 0, 1, 0]}'::jsonb,
  'char-07b: (1) close_stale_visits closes a stale member visit (own stale set) — returns 1 (= the own stale set) and writes only 1 audit row');
select is(pg_temp.vrow50('v:VP'),
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now tea_cx=now shake_cx=now ledger=debit:-1:m85@P',
  'char-07b: (1) close_stale_visits closes a stale member visit (own stale set) — VP rows: open orders cancelled, visit cancelled/day_closed, debit kept, no refund');
select is(
  (select coalesce(jsonb_agg(pg_temp.ea50(a.actor_id, a.actor_role, a.action, a.object_type, a.object_id, a.center_id,
                                          a.reason, a.request_id, a.before, a.after) order by a.id), '[]'::jsonb)
     from public.audit_events a where a.object_id = pg_temp.fx50('v:VP') and a.action = 'visit.day_closed'),
  jsonb_build_array(pg_temp.ea50(null, 'system', 'visit.day_closed', 'visit', pg_temp.fx50('v:VP'), pg_temp.fx50('P'),
    null, null, jsonb_build_object('status', 'active', 'tea_state', 'queued', 'shake_state', 'locked'),
    jsonb_build_object('status', 'cancelled', 'end_reason', 'day_closed', 'tea_state', 'cancelled',
                       'shake_state', 'cancelled', 'token_no', 1,
                       'service_day', (select v.service_day from public.visits v where v.id = pg_temp.fx50('v:VP')),
                       'source', 'schedule'))),
  'char-07b: (1) close_stale_visits closes a stale member visit (own stale set) — exactly one visit.day_closed system row for VP, before/after exact, source schedule');

-- (2) B-6 (a) byte identity: md5(prosrc) + attributes + EXECUTE (8) --------------------------------------------------------
select diag('char-07b md5(prosrc): ' || string_agg(f || '=' || coalesce(
         (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure(f)), 'missing'), ' ' order by i))
  from unnest(array['public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)',
                    'public.member_complete_tea(uuid, uuid, text, uuid)',
                    'public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)',
                    'public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)',
                    'private.close_visit(uuid, public.visit_end_reason)',
                    'private.day_close_visit(uuid, text)',
                    'public.tv_board(text)',
                    'public.tv_settings()']) with ordinality as x(f, i);
select is(pg_temp.fn50(f), want, format('char-07b: (2) md5+attributes+EXECUTE %s', f))
  from (values
    (1, 'public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)',
     'md5=dc23b2bc8821cf754fd66583322be9c3 lang=plpgsql secdef=true vol=v retset=false ret=jsonb args=uuid,uuid,text,uuid,order_state out= cfg=search_path="" exec=pub:false,anon:false,auth:false,sr:true'),
    (2, 'public.member_complete_tea(uuid, uuid, text, uuid)',
     'md5=15411e402e7536d0ad5152cb540fded6 lang=plpgsql secdef=true vol=v retset=false ret=jsonb args=uuid,uuid,text,uuid out= cfg=search_path="" exec=pub:false,anon:false,auth:false,sr:true'),
    (3, 'public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)',
     'md5=065ddfe2a1fd71385f461bace890f508 lang=plpgsql secdef=true vol=v retset=false ret=jsonb args=uuid,uuid,text,text,uuid,bool,uuid,uuid,int4,uuid out= cfg=search_path="" exec=pub:false,anon:false,auth:false,sr:true'),
    (4, 'public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)',
     'md5=5dc4c2ed8eb5ebfc9199870457f700d6 lang=plpgsql secdef=true vol=v retset=false ret=jsonb args=uuid,uuid,text,uuid,uuid,int4,text,uuid out= cfg=search_path="" exec=pub:false,anon:false,auth:false,sr:true'),
    (5, 'private.close_visit(uuid, public.visit_end_reason)',
     'md5=508cb9b8545b097d3098977351277111 lang=plpgsql secdef=true vol=v retset=false ret=jsonb args=uuid,visit_end_reason out= cfg=search_path="" exec=pub:false,anon:false,auth:false,sr:false'),
    (6, 'private.day_close_visit(uuid, text)',
     'md5=c58b085181eb52c2314eed71783c2ac2 lang=plpgsql secdef=true vol=v retset=false ret=void args=uuid,text out= cfg=search_path="" exec=pub:false,anon:false,auth:false,sr:false'),
    (7, 'public.tv_board(text)',
     'md5=6be3310c55720040c282aeaf22b62e11 lang=sql secdef=true vol=s retset=true ret=record args=text out=token_no:int4,kind:order_kind,state:order_state,queued_at:timestamptz,state_changed_at:timestamptz cfg=search_path="" exec=pub:false,anon:true,auth:false,sr:true'),
    (8, 'public.tv_settings()',
     'md5=b136c91ca29d6d1b2dd4307e48e9776a lang=sql secdef=true vol=s retset=false ret=int4 args= out= cfg=search_path="" exec=pub:false,anon:true,auth:false,sr:true')
  ) as x(i, f, want)
 order by i;

-- (4) 07-A visits/orders columns, types, nullability and constraint names ⊆ current (2) -----------------------------------
-- nullability is not pinned for visits.membership_id, visits.user_id, orders.user_id (M4 relaxes them by design).
create temp table t50_cols as
select c.relname || '.' || a.attname || ':' || t.typname
       || case when (c.relname::text, a.attname::text) in (('visits', 'membership_id'), ('visits', 'user_id'),
                                                           ('orders', 'user_id')) then ''
               when a.attnotnull then ':NN' else ':null' end as col
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_type t on t.oid = a.atttypid
 where a.attrelid in ('public.visits'::regclass, 'public.orders'::regclass) and a.attnum > 0 and not a.attisdropped;
create temp table t50_cons as
select c.relname::text || '.' || k.conname::text || ':' || k.contype::text as con
  from pg_constraint k
  join pg_class c on c.oid = k.conrelid
 where k.conrelid in ('public.visits'::regclass, 'public.orders'::regclass) and k.contype <> 'n';
select diag('char-07b visits/orders columns: ' || (select string_agg(col, ',' order by col collate "C") from pg_temp.t50_cols));
select diag('char-07b visits/orders constraints: ' || (select string_agg(con, ',' order by con collate "C") from pg_temp.t50_cons));
select is(
  array(select e from unnest(array[
          'visits.id:uuid:NN', 'visits.membership_id:uuid', 'visits.user_id:uuid', 'visits.center_id:uuid:NN',
          'visits.service_day:date:NN', 'visits.token_no:int4:NN', 'visits.status:visit_status:NN',
          'visits.accepted_at:timestamptz:NN', 'visits.ended_at:timestamptz:null',
          'visits.scan_to_submit_ms:int4:null', 'visits.request_id:uuid:NN',
          'visits.end_reason:visit_end_reason:null',
          'orders.id:uuid:NN', 'orders.visit_id:uuid:NN', 'orders.user_id:uuid', 'orders.center_id:uuid:NN',
          'orders.kind:order_kind:NN', 'orders.state:order_state:NN', 'orders.item_id:uuid:NN',
          'orders.item_code:text:NN', 'orders.item_label:text:NN', 'orders.temperature_id:uuid:null',
          'orders.temperature_code:text:null', 'orders.temperature_label:text:null', 'orders.surprise:bool:NN',
          'orders.queued_at:timestamptz:null', 'orders.state_changed_at:timestamptz:NN',
          'orders.created_at:timestamptz:NN', 'orders.preparing_at:timestamptz:null',
          'orders.served_at:timestamptz:null', 'orders.completed_at:timestamptz:null',
          'orders.cancelled_at:timestamptz:null']) as e
        except select col from pg_temp.t50_cols
        order by 1),
  '{}'::text[],
  'char-07b: (4) 07-A visits/orders columns, types, constraint names ⊆ current — the 32 07-A columns (name:type:nullability; membership_id/user_id nullability unpinned) are all present');
select is(
  array(select e from unnest(array[
          'visits.visits_pkey:p', 'visits.visits_token_no_check:c', 'visits.visits_scan_to_submit_ms_check:c',
          'visits.visits_membership_fk:f', 'visits.visits_ident:u', 'visits.visits_membership_ident:u',
          'visits.visits_token_per_day:u', 'visits.visits_end_time:c', 'visits.visits_end_reason:c',
          'visits.visits_complete:t', 'visits.visits_state_consistent:t',
          'orders.orders_pkey:p', 'orders.orders_visit_fk:f', 'orders.orders_item_fk:f',
          'orders.orders_temperature_fk:f', 'orders.orders_one_per_kind:u', 'orders.orders_shape:c',
          'orders.orders_queued_time:c', 'orders.orders_locked_unqueued:c', 'orders.orders_preparing_time:c',
          'orders.orders_served_time:c', 'orders.orders_completed_time:c', 'orders.orders_cancelled_time:c',
          'orders.orders_state_consistent:t']) as e
        except select con from pg_temp.t50_cons
        order by 1),
  '{}'::text[],
  'char-07b: (4) 07-A visits/orders columns, types, constraint names ⊆ current — the 24 07-A constraints (name:contype, incl. the constraint triggers) are all present');

select * from finish();
rollback;
