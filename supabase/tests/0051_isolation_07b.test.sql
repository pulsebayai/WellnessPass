-- 07-B isolation matrix for guest visits (step B5; AC-B9 matrix + privacy; FR-B4; D-56 amended, D-65). Spec:
-- spec-07b.md AC-B9 ("M, MAB, T, anon: 0 guest rows in visits, orders, my_visits, ledger_history (anon 42501). S/CA@A:
-- A's guest rows in visits, orders, staff_queue; CB: none of A's. PA: all. anon tv_board(A) shows the guest's token
-- rows only (no id)"), M5 parts 5–6 (staff_unserved_visits lists member visits only), Test strategy §5 (personas of
-- isolation_prelude_07.psql × visits, orders, my_visits, ledger_history, staff_queue, staff_unserved_visits,
-- console_audit_events, tv_board(A); cell counts pinned; seed guard; row_to_json privacy) and plan-07b B5 "Tests first
-- (tester, 15 Dec)".
--   * one cell per persona × object: the 11 personas anon, M (member@A), MAB (member@A+B), S (staff@A), SM (staff +
--     member@A), CA (center_admin@A), CB (center_admin@B), PA (platform_admin, no center role), T (member@A, PIN
--     change pending), SC (staff@C, C inactive), CC (center_admin@C) × the 8 objects. A cell reads the guest rows only
--     (labels g:…; nothing else is labelled g:), as '<label>,…' sorted, '' = 0 rows; '42501' = refused. tv_board(A) is
--     read as '<token>:<kind>:<state>' (no id exists in its result).
--   * expected (staff_queue / staff_unserved_visits answer only for the caller's staff centers, D-56; PA without a
--     center role reads them empty, as in 0030; console_audit_events: center admins of the row's center + PA, D-64):
--       object                 anon   M MAB T SC CC   S, SM            CA                 CB          PA
--       visits                 42501  0             A's 3            A's 3              B's 1       all 4
--       orders                 42501  0             A's 6            A's 6              B's 2       all 8
--       my_visits              42501  0             0                0                  0           0
--       ledger_history         42501  0             0                0                  0           0
--       staff_queue            42501  0             A's today (2)    A's today (2)      B's 1       0
--       staff_unserved_visits  42501  0             0                0                  0           0
--       console_audit_events   42501  0             0                A's 5 rows         B's 1 row   all 6 rows
--       tv_board(A)            1 row  42501 for every authenticated persona (EXECUTE anon + service_role only, D-60)
--   * seed guard: the guest rows exist as owner (states, audit rows, no ledger row), so a 0-row cell cannot pass on an
--     empty seed; cell-count guard (11 personas × 8 objects = 88 cells);
--   * privacy: to_jsonb of every guest row in visits, orders (owner), staff_queue (as S and CB) and
--     console_audit_events (as PA; actor_name, the acting staff's own name by design D-64, left out) holds no phone
--     (either form) and no person name of the prelude (profiles and memberships display names).
-- Data (as owner, then the real writers as service_role with H-4): menus at A and B (codes e2e-g51-*); A moved to
-- Pacific/Pago_Pago (UTC−11), S creates g:A:closed, A moved to Pacific/Kiritimati (UTC+14: always a later date), the
-- own stale set is checked to be exactly {g:A:closed} and private.close_stale_visits() closes it (day_closed); then S
-- creates g:A:active and g:A:cancelled, CB creates g:B:active, S cancels g:A:cancelled without a refund. No member
-- visit, no ledger row, no pool member and no fixture wallet (guests have no account). Test numbers +91 90000 030xx of
-- the preludes, in-transaction, rolled back (H-1). L-4: audit rows are matched by object_id, never by the bigint id.
-- Null-safe: every cell goes through pg_temp.q05 / check_refused05, the seed returns its first failing step as text.
-- Red before B5 (M5 parts 5–6 absent; CI db): the staff_unserved_visits cells of S, SM and CA (have
--   g:A:cancelled,g:A:closed: the 07-A view lists every cancelled visit of the last 7 days).
-- Green on arrival (listed, not red evidence; RLS and the writers are unchanged by B5 by design): every other cell
--   (visits, orders, my_visits, ledger_history, staff_queue and console_audit_events row sets, tv_board(A)), the seed
--   guard, the cell-count guard and the privacy line.
begin;
create extension if not exists pgtap with schema extensions;

\ir test-utils/isolation_prelude_07.psql

-- personas of the 07-B matrix (spec §5: 11) and objects ----------------------------------------------------------
create temp table t51_personas (ord int primary key, persona text not null unique);
insert into pg_temp.t51_personas (ord, persona) values
  (1, 'anon'), (2, 'M'), (3, 'MAB'), (4, 'S'), (5, 'SM'), (6, 'CA'), (7, 'CB'), (8, 'PA'), (9, 'T'), (10, 'SC'),
  (11, 'CC');
create temp table t51_sql (ord int primary key, object text not null unique, sql text not null);
create temp table t51_cell (ord int generated always as identity, object text not null, persona text not null,
                            expected text not null, unique (object, persona));
grant select on pg_temp.t51_personas, pg_temp.t51_sql, pg_temp.t51_cell to public;

insert into pg_temp.t51_sql (ord, object, sql) values
  (1, 'visits', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '')
                      from public.visits x join pg_temp.iso_fx f on f.id = x.id where f.label like 'g:%' $q$),
  (2, 'orders', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '')
                      from public.orders o join pg_temp.iso_fx f on f.id = o.id where f.label like 'g:%' $q$),
  (3, 'my_visits', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '')
                         from public.my_visits m join pg_temp.iso_fx f on f.id = m.visit_id where f.label like 'g:%' $q$),
  (4, 'ledger_history', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '')
                              from public.ledger_history h join pg_temp.iso_fx f on f.id = h.visit_id
                             where f.label like 'g:%' $q$),
  (5, 'staff_queue', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '')
                           from public.staff_queue q join pg_temp.iso_fx f on f.id = q.visit_id where f.label like 'g:%' $q$),
  (6, 'staff_unserved_visits', $q$ select coalesce(string_agg(f.label, ',' order by f.label collate "C"), '')
                                     from public.staff_unserved_visits q join pg_temp.iso_fx f on f.id = q.visit_id
                                    where f.label like 'g:%' $q$),
  (7, 'console_audit_events', $q$ select coalesce(string_agg(f.label || '/' || a.action, ',' order by f.label || '/' || a.action collate "C"), '')
                                    from public.console_audit_events a join pg_temp.iso_fx f on f.id = a.object_id
                                   where f.label like 'g:%' $q$),
  (8, 'tv_board(A)', $q$ select coalesce(string_agg(format('%s:%s:%s', t.token_no, t.kind, t.state), ',' order by t.token_no, t.kind), '')
                           from public.tv_board('e2e-iso3-a') t $q$);

-- seed (owner + the real writers) -------------------------------------------------------------------------------------
create function pg_temp.k51(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9051-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h51(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-g51-request-' || p_n, 'UTF8')), 'hex') $$;
-- one writer call as service_role (service-role claims), then H-4 as the owner; any error → {"raised": …}
create function pg_temp.call51(p_sql text) returns jsonb language plpgsql as $$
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
create function pg_temp.guest51(p_actor text, p_n int, p_center text) returns jsonb language sql as $$
  select pg_temp.call51(format(
    'select public.queue_create_guest_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, false, %L::uuid, %L::uuid)',
    pg_temp.fx(p_actor), pg_temp.k51(p_n), pg_temp.h51(p_n), pg_temp.fx(p_center), pg_temp.fx('mi51:' || p_center || ':tea'),
    pg_temp.fx('mi51:' || p_center || ':hot'), pg_temp.fx('mi51:' || p_center || ':shake'))) $$;
-- labels a guest visit and its two orders: <label>, <label>:tea, <label>:shake
create function pg_temp.lab51(p_label text, p_visit uuid) returns void language plpgsql as $$
begin
  insert into pg_temp.iso_fx (label, id) values (p_label, p_visit);
  insert into pg_temp.iso_fx (label, id)
  select p_label || ':' || o.kind::text, o.id from public.orders o where o.visit_id = p_visit;
end $$;

create function pg_temp.seed51() returns text language plpgsql as $$
declare r jsonb; v_stale text[]; v_n int;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  -- menus at A and B
  insert into public.menu_items (id, center_id, kind, code, label, sort_order, is_active)
  select md5('e2e-g51-item-' || c || ':' || k)::uuid, pg_temp.fx(c), kind::public.menu_item_kind, code, lbl || ' ' || c, 1, true
    from (values ('tea', 'tea_flavor', 'e2e-g51-ginger', 'E2E G51 Ginger'),
                 ('hot', 'tea_temperature', 'e2e-g51-warm', 'E2E G51 Warm'),
                 ('shake', 'shake', 'e2e-g51-vanilla', 'E2E G51 Vanilla')) as m(k, kind, code, lbl)
   cross join (values ('A'), ('B')) as cc(c);
  insert into pg_temp.iso_fx (label, id)
  select 'mi51:' || c || ':' || k, md5('e2e-g51-item-' || c || ':' || k)::uuid
    from unnest(array['tea', 'hot', 'shake']) as k cross join unnest(array['A', 'B']) as c;

  -- g:A:closed: created on A's Pago Pago day, made stale by moving A to Kiritimati, closed by the 15-min job's function
  update public.centers set timezone = 'Pacific/Pago_Pago' where id = pg_temp.fx('A');
  r := pg_temp.guest51('S', 1, 'A');
  if r ->> 'ok' is distinct from 'true' then return 'g:A:closed create: ' || r::text; end if;
  perform pg_temp.lab51('g:A:closed', (r ->> 'visitId')::uuid);
  update public.centers set timezone = 'Pacific/Kiritimati' where id = pg_temp.fx('A');
  select array(select coalesce(f.label, '<unlabelled>')
                 from public.visits v join public.centers c on c.id = v.center_id
                 left join pg_temp.iso_fx f on f.id = v.id
                where v.status = 'active' and v.service_day < private.service_day(c.timezone, now())
                order by 1)
    into v_stale;
  if v_stale is distinct from array['g:A:closed'] then return 'own stale set: ' || v_stale::text; end if;
  begin
    v_n := private.close_stale_visits();
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    return 'close_stale_visits: ' || sqlstate || ' ' || sqlerrm;
  end;
  if v_n is distinct from 1 then return 'close_stale_visits closed ' || coalesce(v_n::text, 'null') || ', want 1'; end if;

  -- today's guests at A (S) and B (CB, through the center_admin role); S cancels g:A:cancelled without a refund
  r := pg_temp.guest51('S', 2, 'A');
  if r ->> 'ok' is distinct from 'true' then return 'g:A:active create: ' || r::text; end if;
  perform pg_temp.lab51('g:A:active', (r ->> 'visitId')::uuid);
  r := pg_temp.guest51('S', 3, 'A');
  if r ->> 'ok' is distinct from 'true' then return 'g:A:cancelled create: ' || r::text; end if;
  perform pg_temp.lab51('g:A:cancelled', (r ->> 'visitId')::uuid);
  r := pg_temp.guest51('CB', 4, 'B');
  if r ->> 'ok' is distinct from 'true' then return 'g:B:active create: ' || r::text; end if;
  perform pg_temp.lab51('g:B:active', (r ->> 'visitId')::uuid);
  r := pg_temp.call51(format(
    'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, false)',
    pg_temp.fx('S'), pg_temp.k51(5), pg_temp.h51(5), pg_temp.fx('g:A:cancelled'), 'E2E g51 guest left'));
  if r ->> 'ok' is distinct from 'true' then return 'g:A:cancelled cancel: ' || r::text; end if;
  return 'ok';
end $$;

create temp table t51_seed as select pg_temp.seed51() as r;

-- expected cells (spec §5 / AC-B9; see the table in the header) ----------------------------------------------------
create function pg_temp.ord51(p text) returns text language sql immutable as $$
  select coalesce(string_agg(x, ',' order by x collate "C"), '')
    from (select v || ':' || k as x from unnest(string_to_array(p, ',')) as v cross join unnest(array['shake', 'tea']) as k
           where v <> '') q $$;
create function pg_temp.tv51() returns text language sql stable as $$
  select coalesce((select x.token_no::text from public.visits x where x.id = pg_temp.fx('g:A:active')), '<no visit>')
         || ':tea:queued' $$;

insert into pg_temp.t51_cell (object, persona, expected)
select s.object, p.persona,
       case
         when s.object = 'tv_board(A)' then case when p.persona = 'anon' then pg_temp.tv51() else '42501' end
         when p.persona = 'anon' then '42501'
         when s.object = 'visits' then
           case when p.persona in ('S', 'SM', 'CA') then 'g:A:active,g:A:cancelled,g:A:closed'
                when p.persona = 'CB' then 'g:B:active'
                when p.persona = 'PA' then 'g:A:active,g:A:cancelled,g:A:closed,g:B:active'
                else '' end
         when s.object = 'orders' then
           case when p.persona in ('S', 'SM', 'CA') then pg_temp.ord51('g:A:active,g:A:cancelled,g:A:closed')
                when p.persona = 'CB' then pg_temp.ord51('g:B:active')
                when p.persona = 'PA' then pg_temp.ord51('g:A:active,g:A:cancelled,g:A:closed,g:B:active')
                else '' end
         when s.object = 'staff_queue' then
           case when p.persona in ('S', 'SM', 'CA') then 'g:A:active,g:A:cancelled'
                when p.persona = 'CB' then 'g:B:active'
                else '' end
         when s.object = 'console_audit_events' then
           case when p.persona = 'CA' then 'g:A:active/visit.guest_created,g:A:cancelled/visit.cancelled,'
                                           'g:A:cancelled/visit.guest_created,g:A:closed/visit.day_closed,'
                                           'g:A:closed/visit.guest_created'
                when p.persona = 'CB' then 'g:B:active/visit.guest_created'
                when p.persona = 'PA' then 'g:A:active/visit.guest_created,g:A:cancelled/visit.cancelled,'
                                           'g:A:cancelled/visit.guest_created,g:A:closed/visit.day_closed,'
                                           'g:A:closed/visit.guest_created,g:B:active/visit.guest_created'
                else '' end
         else '' end   -- my_visits, ledger_history, staff_unserved_visits: 0 guest rows for every signed-in persona
  from pg_temp.t51_sql s cross join pg_temp.t51_personas p
 order by s.ord, p.ord;

-- plan: the cells + seed guard + cell-count guard + privacy
select plan((select count(*)::int from pg_temp.t51_cell) + 3);

-- seed guard (1): the guest rows exist as owner, so a 0-row cell cannot pass on an empty seed ------------------------
select is(
  (select format('seed=%s guests=%s %s audit=%s ledger=%s',
                 (select r from pg_temp.t51_seed),
                 (select count(*) from public.visits x join pg_temp.iso_fx f on f.id = x.id
                   where f.label like 'g:%' and x.kind = 'guest' and x.membership_id is null and x.user_id is null),
                 (select string_agg(f.label || '=' || x.status || '/' || coalesce(x.end_reason::text, 'null'), ' '
                                    order by f.label collate "C")
                    from public.visits x join pg_temp.iso_fx f on f.id = x.id where f.label like 'g:%'),
                 (select count(*) from public.audit_events a join pg_temp.iso_fx f on f.id = a.object_id
                   where f.label like 'g:%'),
                 (select count(*) from public.credit_ledger e join pg_temp.iso_fx f on f.id = e.visit_id
                   where f.label like 'g:%'))),
  'seed=ok guests=4 g:A:active=active/null g:A:cancelled=cancelled/staff_cancelled g:A:closed=cancelled/day_closed g:B:active=active/null audit=6 ledger=0',
  'AC-B9 0051: seed guard (guest rows exist as owner): 4 guest visits through queue_create_guest_visit (A: active, staff-cancelled, day-closed; B: active), 6 audit rows, 0 ledger rows');

-- cell-count guard (1) -------------------------------------------------------------------------------------------------
select is(
  (select format('cells=%s personas=%s objects=%s', count(*), count(distinct persona), count(distinct object))
     from pg_temp.t51_cell),
  'cells=88 personas=11 objects=8',
  'AC-B9 0051: the matrix is 11 personas × 8 objects = 88 cells');

-- matrix (88) ------------------------------------------------------------------------------------------------------
create function pg_temp.run51() returns setof text language plpgsql as $$
declare r record; v_desc text;
begin
  for r in
    select c.ord, c.object, c.persona, c.expected, s.sql
      from pg_temp.t51_cell c join pg_temp.t51_sql s on s.object = c.object
     order by c.ord
  loop
    v_desc := format('AC-B9 0051: %s × %s = %s', r.persona, r.object,
                     case when r.expected = '42501' then '42501'
                          when r.expected = '' then '0'
                          else cardinality(string_to_array(r.expected, ','))::text || ' {' || r.expected || '}' end);
    perform pg_temp.as05(r.persona);
    if r.expected = '42501' then
      return next pg_temp.check_refused05(r.sql, array['42501'], v_desc);
    else
      return next is(pg_temp.q05(r.sql), r.expected, v_desc);
    end if;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;
select * from pg_temp.run51();
reset role;

-- privacy (1): no prelude phone (E.164 or national) and no person name in any guest row ----------------------------------
create temp table t51_pii (s text primary key);
insert into pg_temp.t51_pii (s)
select distinct x from (
  select phone_e164 as x from public.profiles
  union all select substr(phone_e164, 4) from public.profiles where phone_e164 like '+91%'
  union all select display_name from public.profiles
  union all select phone_e164 from public.center_memberships
  union all select substr(phone_e164, 4) from public.center_memberships where phone_e164 like '+91%'
  union all select display_name from public.center_memberships) q
 where x is not null and length(x) >= 4;
grant select on pg_temp.t51_pii to public;
create function pg_temp.pii51(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
select is(
  format('pii=%s visits=%s orders=%s staff_queue@S=%s staff_queue@CB=%s console_audit_events@PA=%s',
    (select (count(*) > 10)::text from pg_temp.t51_pii),
    pg_temp.pii51('owner', $q$ select format('%s/%s', count(*), count(*) filter (where exists (
                                select 1 from pg_temp.t51_pii p where strpos(to_jsonb(x)::text, p.s) > 0)))
                                from public.visits x join pg_temp.iso_fx f on f.id = x.id where f.label like 'g:%' $q$),
    pg_temp.pii51('owner', $q$ select format('%s/%s', count(*), count(*) filter (where exists (
                                select 1 from pg_temp.t51_pii p where strpos(to_jsonb(o)::text, p.s) > 0)))
                                from public.orders o join pg_temp.iso_fx f on f.id = o.id where f.label like 'g:%' $q$),
    pg_temp.pii51('S', $q$ select format('%s/%s', count(*), count(*) filter (where exists (
                            select 1 from pg_temp.t51_pii p where strpos(to_jsonb(q)::text, p.s) > 0)))
                            from public.staff_queue q join pg_temp.iso_fx f on f.id = q.visit_id where f.label like 'g:%' $q$),
    pg_temp.pii51('CB', $q$ select format('%s/%s', count(*), count(*) filter (where exists (
                             select 1 from pg_temp.t51_pii p where strpos(to_jsonb(q)::text, p.s) > 0)))
                             from public.staff_queue q join pg_temp.iso_fx f on f.id = q.visit_id where f.label like 'g:%' $q$),
    pg_temp.pii51('PA', $q$ select format('%s/%s', count(*), count(*) filter (where exists (
                             select 1 from pg_temp.t51_pii p where strpos((to_jsonb(a) - 'actor_name')::text, p.s) > 0)))
                             from public.console_audit_events a join pg_temp.iso_fx f on f.id = a.object_id
                            where f.label like 'g:%' $q$)),
  'pii=true visits=4/0 orders=8/0 staff_queue@S=2/0 staff_queue@CB=1/0 console_audit_events@PA=6/0',
  'AC-B9 0051: privacy: no prelude phone or name in any guest row (to_jsonb of the guest rows of visits, orders, staff_queue as S and CB, console_audit_events as PA without actor_name: rows/hits)');

select * from finish();
rollback;
