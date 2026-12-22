-- 10 step S3 (10-M2 20261222000002_shake_ice_orders, Parts 4–5 and 7; D-68): the ice rule in both order writers.
-- Spec: "Data model changes" M2 Part 4 (member_check_in: drop + create with trailing p_ice_id uuid default null; edits
-- 1–5), Part 5 (queue_create_guest_visit, the same edits), Part 7 (ice_label on staff_queue, staff_unserved_visits,
-- my_visits); AC-6..AC-11; Test strategy §3 (one matrix, both writers) and §4 (no-ice answers byte-identical).
-- Signatures under test:
--   public.member_check_in(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_slug text,
--       p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid, p_shake_id uuid, p_scan_to_submit_ms integer,
--       p_ice_id uuid default null) returns jsonb
--   public.queue_create_guest_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--       p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid, p_shake_id uuid, p_ice_id uuid default null)
--       returns jsonb
-- Expected (spec AC-6..AC-9, "offered ⇒ required"): a center offers ice while it has ≥ 1 active shake_ice item.
--   Offered → only an active shake_ice item of that center is accepted; omitted, null, inactive, another center's,
--   the center's shake or tea temperature item, an unknown id → stored {ok:false, code:'menu_item_unavailable'}.
--   Not offered → omitted / null accepted; any non-null p_ice_id → stored menu_item_unavailable.
--   Accepted with ice: the shake order stores ice_id / ice_code / ice_label of that item; the 200 body's shake object
--   = the 09 keys + iceId, iceLabel; the visit.checked_in / visit.guest_created audit after = the 09 keys + ice_code
--   (no label). Accepted without ice: body, shake object and audit after keys exactly as 09 (no ice key); shake ice
--   columns null. Every refusal: Δ [visits, orders, credit_ledger, audit_events, idempotency_keys] = [0,0,0,0,1]
--   (stored), and the same key replays the same answer with no further row.
-- Matrix (§3): writers {member, guest} × centers N0 (no ice item), NI (only an inactive ice item), I1 (one active
--   + one inactive), I2 (two active + one inactive) × p_ice_id {omitted, null, active own, inactive own, another
--   center's active ice, own shake item, own tea temperature, unknown uuid} (active own only where offered; inactive
--   own only where one exists) = 29 cases per writer. Each case runs in pg_temp.case58: a subtransaction (always
--   rolled back) that counts rows, calls as service_role (as member-checkin / queue-action), forces every deferred
--   check (`set constraints all immediate`, then deferred again), replays the same key, reads the shake row and the
--   audit row as the owner, and returns one summary jsonb; the expected summary comes from pg_temp.exp58.
-- AC-6 named call without p_ice_id (both writers). AC-10 precedence: the state codes win over a bad ice id (member:
--   center_inactive, membership_paused, active_visit_exists, no_credits; guest: forbidden — authZ comes before the
--   center lock, so a guest create at an inactive center answers forbidden, 0049 l.445; the stored center_inactive
--   path is reachable only by a concurrent deactivation). AC-11 snapshot (persistent, center P): two member visits
--   and one guest visit with ice, one member visit cancelled by staff; then the platform admin renames, reorders and
--   deactivates the ice item through the 08-B functions; the order rows, staff_queue, staff_unserved_visits and
--   my_visits still show the snapshot.
-- Any error (incl. 42883 for a missing signature) is caught → {"raised": sqlstate, …} or 'raised <sqlstate> …': a
-- missing function or column is one not-ok line per case, never a file abort.
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only). pgTAP personas +91 90000 030nn (ck_user): u20 / u21 /
-- u22 / u23 members (balance 5) at N0 / NI / I1 / I2, u24 paused member at I2, u25 member at I2 with balance 0, u26
-- staff at N0, NI, I1, I2, P, u27 / u28 members at P, u29 platform admin (no center role). Centers (fresh,
-- "E2E I58 …", slugs e2e-i58-*): N0, NI, I1, I2, O (another center with an active ice item), P (AC-11). Menu labels
-- "E2E I58 …" (menu text, not person data). Guests have no account. In-transaction, rolled back; no fixture user,
-- center, menu or wallet is read or written.
-- Red before 10-M2 (CI db): every 10-argument member / 9-argument guest call raises 42883 (function … does not exist)
-- → code 'raised:42883'; the omitted-ice calls at I1 / I2 are accepted by the 09 function (code 'ok', expected
-- menu_item_unavailable: the rule is missing); the omitted-ice calls at N0 / NI and the two named calls are accepted,
-- but their row read raises 42703 (column o.ice_id does not exist); AC-10 lines 'raised:42883'; AC-11 order/view lines
-- '<no row>' (no ice visit could be written) or 42703. Guard (ok before and after): the AC-11 admin line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(71);

\ir test-utils/checkin_prelude_04.psql

-- setup (owner) -----------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('N0', 'e2e-i58-n0', 'E2E I58 N0', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('NI', 'e2e-i58-ni', 'E2E I58 NI', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('I1', 'e2e-i58-i1', 'E2E I58 I1', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('I2', 'e2e-i58-i2', 'E2E I58 I2', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('O', 'e2e-i58-o', 'E2E I58 O', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('P', 'e2e-i58-p', 'E2E I58 P', 'Asia/Kolkata', true);
end $$;
-- own statements: pg_temp.ck is STABLE and does not see labels inserted in the same DO block (0032 note)
select pg_temp.ck_item(c, 'tea', 'tea_flavor', 'e2e-i58-ginger', 'E2E I58 Ginger', true),
       pg_temp.ck_item(c, 'hot', 'tea_temperature', 'e2e-i58-hot', 'E2E I58 Hot', true),
       pg_temp.ck_item(c, 'shake', 'shake', 'e2e-i58-vanilla', 'E2E I58 Vanilla', true)
  from unnest(array['N0', 'NI', 'I1', 'I2', 'O', 'P']) as c;
select pg_temp.ck_item(c, 'iceoff', 'shake_ice', 'e2e-i58-old', 'E2E I58 Old ice', false)
  from unnest(array['NI', 'I1', 'I2']) as c;
select pg_temp.ck_item(c, 'ice1', 'shake_ice', 'e2e-i58-with', 'E2E I58 With ice', true)
  from unnest(array['I1', 'I2', 'P']) as c;
select pg_temp.ck_item(c, 'ice2', 'shake_ice', 'e2e-i58-without', 'E2E I58 Without ice', true)
  from unnest(array['I2', 'P']) as c;
select pg_temp.ck_item('O', 'ice', 'shake_ice', 'e2e-i58-o-with', 'E2E I58 O With ice', true);
select pg_temp.ck_member(20, 'N0', 5), pg_temp.ck_member(21, 'NI', 5), pg_temp.ck_member(22, 'I1', 5),
       pg_temp.ck_member(23, 'I2', 5), pg_temp.ck_member(24, 'I2', 5, 'paused'), pg_temp.ck_member(25, 'I2', 0),
       pg_temp.ck_member(27, 'P', 5), pg_temp.ck_member(28, 'P', 5);
select pg_temp.ck_user(26), pg_temp.ck_user(29);
insert into public.role_assignments (user_id, role, center_id)
select pg_temp.ck('u26'), 'staff', pg_temp.ck(c) from unnest(array['N0', 'NI', 'I1', 'I2', 'P']) as c;
insert into public.role_assignments (user_id, role, center_id) values (pg_temp.ck('u29'), 'platform_admin', null);

-- helpers -----------------------------------------------------------------------------------------------------------
-- id → label ('<unlabelled>'); null → null
create function pg_temp.lbl58(p_id uuid) returns text language sql stable as $$
  select case when p_id is null then null
              else coalesce((select f.label from pg_temp.ck_fx f where f.id = p_id), '<unlabelled>') end $$;
-- sorted (collate "C") text array; keys of a jsonb object, sorted (null for anything else)
create function pg_temp.sort58(p text[]) returns text[] language sql immutable as $$
  select array(select x from unnest(p) x order by x collate "C") $$;
create function pg_temp.keys58(p jsonb) returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'object' then array(select k from jsonb_object_keys(p) k order by k collate "C") end $$;
-- ice argument: 'NULL' → null; 'UNKNOWN' → an id nothing has; a full label ('I2:ice1') → that id
create function pg_temp.ice58(p text) returns uuid language sql stable as $$
  select case when p = 'NULL' then null
              when p = 'UNKNOWN' then '00000000-0000-4000-8000-0000000c58ff'::uuid
              else pg_temp.ck(p) end $$;
-- one member_check_in call: p_ice 'OMIT' → the 9-argument positional call (prelude ck_q); else 10 arguments
create function pg_temp.mq58(p_user text, p_key int, p_center text, p_ice text) returns text language sql stable as $$
  select case when p_ice = 'OMIT' then pg_temp.ck_ci(p_user, p_key, p_center, 'tea', 'hot', 'shake')
    else format('select public.member_check_in(%L::uuid, %L::uuid, %L::text, %L::text, %L::uuid, %L::boolean, '
                '%L::uuid, %L::uuid, %L::integer, %L::uuid)',
                pg_temp.ck(p_user), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key),
                (select c.slug from public.centers c where c.id = pg_temp.ck(p_center)),
                pg_temp.ck(p_center || ':tea'), false, pg_temp.ck(p_center || ':hot'), pg_temp.ck(p_center || ':shake'),
                1000, pg_temp.ice58(p_ice)) end $$;
-- one queue_create_guest_visit call: p_ice 'OMIT' → 8 positional arguments; else 9
create function pg_temp.gq58(p_actor text, p_key int, p_center text, p_ice text) returns text language sql stable as $$
  select format('select public.queue_create_guest_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::boolean, '
                '%L::uuid, %L::uuid%s)',
                pg_temp.ck(p_actor), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key), pg_temp.ck(p_center),
                pg_temp.ck(p_center || ':tea'), false, pg_temp.ck(p_center || ':hot'), pg_temp.ck(p_center || ':shake'),
                case when p_ice = 'OMIT' then '' else format(', %L::uuid', pg_temp.ice58(p_ice)) end) $$;
-- one statement returning one jsonb, as service_role with service-role claims, then every deferred check forced and
-- deferred again (as the owner); any error → {"raised": sqlstate, "message": …} with the call's effects rolled back
create function pg_temp.call58(p_sql text) returns jsonb language plpgsql as $$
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
-- the shake order of the visit written under key n as '<ice label>|<ice_code>|<ice_label>|user=<null|set>' (owner);
-- '<no row>' when none; 'raised <sqlstate> …' when the columns do not exist
create function pg_temp.row58(p_key int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  begin
    execute format($q$
      select format('%%s|%%s|%%s|user=%%s', coalesce(pg_temp.lbl58(o.ice_id), 'null'), coalesce(o.ice_code, 'null'),
                    coalesce(o.ice_label, 'null'), case when o.user_id is null then 'null' else 'set' end)
        from public.orders o join public.visits x on x.id = o.visit_id
       where x.request_id = %L and o.kind = 'shake' $q$, pg_temp.ck_k(p_key)) into v;
  exception when others then
    return 'raised ' || sqlstate || ' ' || sqlerrm;
  end;
  return coalesce(v, '<no row>');
end $$;
-- case58(call, key n, optional setup statement): the summary of one call, everything rolled back afterwards.
--   {code: 'ok' | refusal code | 'raised:<sqlstate>', d: [Δvisits, Δorders, Δcredit_ledger, Δaudit_events,
--    Δidempotency_keys], replay: same key → same answer and no further row} + for an ok answer {keys, shakeKeys, iceId
--   (label of shake.iceId), iceLabel, row (row58), auditKeys, auditIce}
create function pg_temp.case58(p_sql text, p_key int, p_setup text default null) returns jsonb language plpgsql as $$
declare b int[]; a int[]; c int[]; r jsonb; r2 jsonb; v jsonb; v_aud jsonb;
begin
  perform pg_temp.ck_owner();
  begin
    if p_setup is not null then
      execute p_setup;
      perform pg_temp.ck_owner();
    end if;
    b := pg_temp.ck_counts();
    r := pg_temp.call58(p_sql);
    a := pg_temp.ck_counts();
    r2 := pg_temp.call58(p_sql);
    c := pg_temp.ck_counts();
    v := jsonb_build_object(
           'code', case when r ? 'raised' then 'raised:' || (r ->> 'raised')
                        when r ->> 'ok' = 'true' then 'ok' else coalesce(r ->> 'code', '<no code>') end,
           'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]),
           'replay', (r2 = r and c = a));
    if r ->> 'ok' = 'true' then
      select e.after into v_aud from public.audit_events e
       where e.request_id = pg_temp.ck_k(p_key) and e.action in ('visit.checked_in', 'visit.guest_created');
      v := v || jsonb_build_object(
             'keys', to_jsonb(pg_temp.keys58(r)), 'shakeKeys', to_jsonb(pg_temp.keys58(r -> 'shake')),
             'iceId', to_jsonb(pg_temp.lbl58((r -> 'shake' ->> 'iceId')::uuid)), 'iceLabel', r -> 'shake' -> 'iceLabel',
             'row', pg_temp.row58(p_key), 'auditKeys', to_jsonb(pg_temp.keys58(v_aud)), 'auditIce', v_aud -> 'ice_code');
    end if;
    raise exception 'case58 rollback' using errcode = 'WP058';
  exception
    when sqlstate 'WP058' then null;
    when others then v := jsonb_build_object('case_raised', sqlstate, 'message', sqlerrm);
  end;
  perform pg_temp.ck_owner();
  return v;
end $$;
-- the expected summary: writer 'member' | 'guest', code, ice item label (accepted with ice) or null
create function pg_temp.exp58(p_writer text, p_code text, p_ice text) returns jsonb language plpgsql as $$
declare v_code text; v_label text;
begin
  perform pg_temp.ck_owner();
  if p_code <> 'ok' then
    return jsonb_build_object('code', p_code, 'd', '[0,0,0,0,1]'::jsonb, 'replay', true);
  end if;
  if p_ice is not null then
    select i.code, i.label into v_code, v_label from public.menu_items i where i.id = pg_temp.ck(p_ice);
  end if;
  return jsonb_build_object(
    'code', 'ok',
    'd', case when p_writer = 'member' then '[1,2,1,1,1]'::jsonb else '[1,2,0,1,1]'::jsonb end,
    'replay', true,
    'keys', to_jsonb(pg_temp.sort58(case when p_writer = 'member'
      then array['ok', 'visitId', 'centerId', 'centerName', 'tokenNo', 'serviceDay', 'acceptedAt', 'balance', 'tea', 'shake']
      else array['ok', 'visitId', 'centerId', 'tokenNo', 'serviceDay', 'acceptedAt', 'tea', 'shake'] end)),
    'shakeKeys', to_jsonb(pg_temp.sort58(array['orderId', 'state', 'shakeId', 'label']
                                         || case when p_ice is null then '{}'::text[] else array['iceId', 'iceLabel'] end)),
    'iceId', p_ice,
    'iceLabel', v_label,
    'row', format('%s|%s|%s|user=%s', coalesce(p_ice, 'null'), coalesce(v_code, 'null'), coalesce(v_label, 'null'),
                  case when p_writer = 'member' then 'set' else 'null' end),
    'auditKeys', to_jsonb(pg_temp.sort58(case when p_writer = 'member'
      then array['membership_id', 'entry_id', 'token_no', 'service_day', 'tea_code', 'temperature_code', 'shake_code',
                 'surprise', 'balance_after']
      else array['kind', 'token_no', 'service_day', 'tea_code', 'temperature_code', 'shake_code', 'surprise'] end
      || case when p_ice is null then '{}'::text[] else array['ice_code'] end)),
    'auditIce', v_code);
end $$;

-- §3 matrix, both writers (58) ----------------------------------------------------------------------------------------
create temp table t58_m as
select row_number() over (order by w.i, c.i, x.i)::int as n, w.w, c.c, c.offered, x.x as mode,
       case x.x when 'OMIT' then 'OMIT' when 'NULL' then 'NULL' when 'ACTIVE' then c.c || ':ice1'
                when 'INACTIVE' then c.c || ':iceoff' when 'OTHER' then 'O:ice' when 'SHAKE' then c.c || ':shake'
                when 'TEMP' then c.c || ':hot' else 'UNKNOWN' end as ice,
       case when c.offered and x.x = 'ACTIVE' then 'ok'
            when not c.offered and x.x in ('OMIT', 'NULL') then 'ok'
            else 'menu_item_unavailable' end as want,
       case when x.x = 'ACTIVE' then c.c || ':ice1' end as want_ice,
       case c.c when 'N0' then 'u20' when 'NI' then 'u21' when 'I1' then 'u22' else 'u23' end as member
  from (values (1, 'member'), (2, 'guest')) as w(i, w)
 cross join (values (1, 'N0', false), (2, 'NI', false), (3, 'I1', true), (4, 'I2', true)) as c(i, c, offered)
 cross join (values (1, 'OMIT'), (2, 'NULL'), (3, 'ACTIVE'), (4, 'INACTIVE'), (5, 'OTHER'), (6, 'SHAKE'), (7, 'TEMP'),
                    (8, 'RANDOM')) as x(i, x)
 where not (x.x = 'ACTIVE' and not c.offered) and not (x.x = 'INACTIVE' and c.c = 'N0')
 order by w.i, c.i, x.i;

select is(
  pg_temp.case58(case when m.w = 'member' then pg_temp.mq58(m.member, 100 + m.n, m.c, m.ice)
                      else pg_temp.gq58('u26', 100 + m.n, m.c, m.ice) end, 100 + m.n),
  pg_temp.exp58(m.w, m.want, m.want_ice),
  format('0058 §3 %s at %s (%s): p_ice_id %s → %s', m.w, m.c,
         case m.c when 'N0' then 'no ice item' when 'NI' then 'only an inactive ice item'
                  when 'I1' then 'Ice-1' else 'Ice-2' end,
         case m.mode when 'OMIT' then 'omitted' when 'NULL' then 'null' when 'ACTIVE' then 'an active own ice item'
                     when 'INACTIVE' then 'an inactive own ice item' when 'OTHER' then 'another center''s active ice item'
                     when 'SHAKE' then 'the center''s shake item' when 'TEMP' then 'the center''s tea temperature item'
                     else 'an unknown uuid' end,
         case when m.want = 'menu_item_unavailable' then 'stored menu_item_unavailable, Δ idempotency +1 only, replayed'
              when m.want_ice is null then 'accepted, no ice: body, shake object, audit after and ice columns as 09'
              else 'accepted with ice: row ice_* = the item, shake.iceId/iceLabel, audit ice_code' end))
  from pg_temp.t58_m m
 order by m.n;

-- AC-6 / AC-9 named calls without p_ice_id (2) ---------------------------------------------------------------------
select is(
  pg_temp.case58(format('select public.member_check_in(p_actor => %L::uuid, p_request_id => %L::uuid, '
                        'p_request_hash => %L::text, p_center_slug => %L::text, p_tea_flavor_id => %L::uuid, '
                        'p_surprise => false, p_temperature_id => %L::uuid, p_shake_id => %L::uuid, '
                        'p_scan_to_submit_ms => 1000)',
                        pg_temp.ck('u20'), pg_temp.ck_k(201), pg_temp.ck_h(201), 'e2e-i58-n0', pg_temp.ck('N0:tea'),
                        pg_temp.ck('N0:hot'), pg_temp.ck('N0:shake')), 201),
  pg_temp.exp58('member', 'ok', null),
  '0058 AC-6: member_check_in called by name without p_ice_id at a no-ice center → accepted exactly as 09 (default null)');
select is(
  pg_temp.case58(format('select public.queue_create_guest_visit(p_actor => %L::uuid, p_request_id => %L::uuid, '
                        'p_request_hash => %L::text, p_center_id => %L::uuid, p_tea_flavor_id => %L::uuid, '
                        'p_surprise => false, p_temperature_id => %L::uuid, p_shake_id => %L::uuid)',
                        pg_temp.ck('u26'), pg_temp.ck_k(202), pg_temp.ck_h(202), pg_temp.ck('N0'), pg_temp.ck('N0:tea'),
                        pg_temp.ck('N0:hot'), pg_temp.ck('N0:shake')), 202),
  pg_temp.exp58('guest', 'ok', null),
  '0058 AC-9: queue_create_guest_visit called by name without p_ice_id at a no-ice center → accepted exactly as 09');

-- AC-10 precedence: state codes win over a bad ice id (6) -------------------------------------------------------------
select is(pg_temp.case58(pg_temp.mq58('u23', 301, 'I2', 'UNKNOWN'), 301,
                         format('update public.centers set is_active = false where id = %L', pg_temp.ck('I2'))) ->> 'code',
  'center_inactive', '0058 AC-10: member, inactive center + unknown ice id → center_inactive (not menu_item_unavailable)');
select is(pg_temp.case58(pg_temp.mq58('u24', 302, 'I2', 'UNKNOWN'), 302) ->> 'code',
  'membership_paused', '0058 AC-10: member, paused membership + unknown ice id → membership_paused');
select is(pg_temp.case58(pg_temp.mq58('u23', 304, 'I2', 'UNKNOWN'), 304,
                         format('select pg_temp.call58(%L)', pg_temp.mq58('u23', 303, 'I2', 'I2:ice1'))) ->> 'code',
  'active_visit_exists',
  '0058 AC-10: member with an active visit (accepted with ice under another key) + unknown ice id → active_visit_exists');
select is(pg_temp.case58(pg_temp.mq58('u25', 305, 'I2', 'UNKNOWN'), 305) ->> 'code',
  'no_credits', '0058 AC-10: member with balance 0 + unknown ice id → no_credits');
select is(pg_temp.case58(pg_temp.gq58('u26', 306, 'I2', 'UNKNOWN'), 306,
                         format('update public.centers set is_active = false where id = %L', pg_temp.ck('I2'))) ->> 'code',
  'forbidden',
  '0058 AC-10: guest, inactive center + unknown ice id → forbidden (authZ before the center lock, as 0049; no ice code)');
select is(pg_temp.case58(pg_temp.gq58('u20', 307, 'I2', 'UNKNOWN'), 307) ->> 'code',
  'forbidden', '0058 AC-10: guest created by an actor with no role at the center + unknown ice id → forbidden');

-- AC-11 snapshot after rename / reorder / deactivate (5) -------------------------------------------------------------
-- persistent writes at P: V1 member u27 with ice1 (key 401), V2 guest by u26 with ice1 (402), V3 member u28 with ice1
-- (403), cancelled by staff u26 without refund (404); then the platform admin u29 renames ice1 (405), reorders P's
-- shake_ice items (406) and deactivates ice1 (407).
create temp table t58_p (k text primary key, j jsonb);
insert into pg_temp.t58_p (k, j) values ('v1', pg_temp.call58(pg_temp.mq58('u27', 401, 'P', 'P:ice1')));
insert into pg_temp.t58_p (k, j) values ('v2', pg_temp.call58(pg_temp.gq58('u26', 402, 'P', 'P:ice1')));
insert into pg_temp.t58_p (k, j) values ('v3', pg_temp.call58(pg_temp.mq58('u28', 403, 'P', 'P:ice1')));
insert into pg_temp.t58_p (k, j) values ('cancel', pg_temp.call58(format(
  'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, false)',
  pg_temp.ck('u26'), pg_temp.ck_k(404), pg_temp.ck_h(404),
  (select x.id from public.visits x where x.request_id = pg_temp.ck_k(403)), 'E2E I58 left early')));
insert into pg_temp.t58_p (k, j) values ('rename', pg_temp.call58(format(
  'select public.admin_rename_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
  pg_temp.ck('u29'), pg_temp.ck_k(405), pg_temp.ck_h(405), pg_temp.ck('P'), pg_temp.ck('P:ice1'), 'E2E I58 With ice',
  'E2E I58 Ice please')));
insert into pg_temp.t58_p (k, j) values ('reorder', pg_temp.call58(format(
  'select public.admin_reorder_menu_items(%L::uuid, %L::uuid, %L::text, %L::uuid, ''shake_ice'', %L::uuid[], %L::uuid[])',
  pg_temp.ck('u29'), pg_temp.ck_k(406), pg_temp.ck_h(406), pg_temp.ck('P'),
  (select array_agg(i.id order by i.sort_order, i.id) from public.menu_items i
    where i.center_id = pg_temp.ck('P') and i.kind = 'shake_ice'),
  (select array_agg(i.id order by i.sort_order desc, i.id desc) from public.menu_items i
    where i.center_id = pg_temp.ck('P') and i.kind = 'shake_ice'))));
insert into pg_temp.t58_p (k, j) values ('deactivate', pg_temp.call58(format(
  'select public.admin_set_menu_item_active(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, false)',
  pg_temp.ck('u29'), pg_temp.ck_k(407), pg_temp.ck_h(407), pg_temp.ck('P'), pg_temp.ck('P:ice1'))));

-- ice_label of one view row (visit under key n) read as a persona; '<no row>' / 'raised <sqlstate> …'
create function pg_temp.view58(p_user text, p_view text, p_key int) returns text language plpgsql as $$
declare v_visit uuid; v text; n int;
begin
  perform pg_temp.ck_owner();
  select x.id into v_visit from public.visits x where x.request_id = pg_temp.ck_k(p_key);
  perform pg_temp.ck_as(pg_temp.ck(p_user));
  begin
    execute format('select count(*)::int, max(ice_label) from public.%I where visit_id = %L', p_view, v_visit) into n, v;
  exception when others then
    perform pg_temp.ck_owner();
    return 'raised ' || sqlstate || ' ' || sqlerrm;
  end;
  perform pg_temp.ck_owner();
  return case when n = 0 then '<no row>' when n > 1 then format('rows=%s', n) else coalesce(v, '<null>') end;
end $$;

select is(
  (select string_agg(format('%s=%s', p.k, coalesce(p.j ->> 'ok', p.j ->> 'raised')), ' ' order by p.k)
     from pg_temp.t58_p p where p.k in ('rename', 'reorder', 'deactivate')),
  'deactivate=true rename=true reorder=true',
  'guard 0058 AC-11: the platform admin renames, reorders and deactivates P''s ice item (08-B functions, ok)');
select is(format('V1 %s / V2 %s / V3 %s', pg_temp.row58(401), pg_temp.row58(402), pg_temp.row58(403)),
  'V1 P:ice1|e2e-i58-with|E2E I58 With ice|user=set / V2 P:ice1|e2e-i58-with|E2E I58 With ice|user=null / '
  'V3 P:ice1|e2e-i58-with|E2E I58 With ice|user=set',
  '0058 AC-11: after rename, reorder and deactivate the three shake orders keep ice_id / ice_code / ice_label (D-46 snapshot)');
select is(format('V1 %s / V2 %s', pg_temp.view58('u26', 'staff_queue', 401), pg_temp.view58('u26', 'staff_queue', 402)),
  'V1 E2E I58 With ice / V2 E2E I58 With ice',
  '0058 AC-11: staff_queue (staff at P) shows the snapshot ice_label for the member and the guest visit');
select is(pg_temp.view58('u26', 'staff_unserved_visits', 403), 'E2E I58 With ice',
  '0058 AC-11: staff_unserved_visits (staff at P) shows the snapshot ice_label of the cancelled member visit');
select is(pg_temp.view58('u27', 'my_visits', 401), 'E2E I58 With ice',
  '0058 AC-11: my_visits (the member) shows the snapshot ice_label of the own visit');

select * from finish();
rollback;
