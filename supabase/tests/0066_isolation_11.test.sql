-- 11 step A4 (11-M2 20261224000002_queue_workflow Parts 5–6; spec AC-19, AC-20, D-56/D-24 as amended by 11, D-34;
-- plan.md A4, AR-2 numbering, T-1 pin-by-name). Reads only: staff_queue's 14 appended columns and the D-24 helper
-- private.queue_staff_names(), per persona.
--   AC-19 staff_queue (values, by column name; the column list itself is pinned in 0038 E-6):
--     * tea_/shake_owner_id, _owner_name, _owner_since are non-null only while that order is preparing or ready; a
--       completed or cancelled order that kept its owner as history shows null owner columns;
--     * tea_/shake_is_mine = open and owner = the caller; never null (false otherwise);
--     * _owner_name = the owner's profile display name only if the owner holds an active staff / center_admin role at
--       one of the caller's staff centres; null for an owner whose role at A is revoked and for an owner who is staff
--       only at another centre (B), and null once the owner's role is revoked in the same transaction;
--     * _preparing_at / _ready_at / _served_at = the order's own timestamps;
--     * isolation: CB (centre admin at B) reads B's rows only, with B's owner name; PA (platform admin, no centre role),
--       M (member), T (member with a pending PIN), SC (staff only at inactive C), S with a dead session and S with a
--       pending PIN read 0 rows; anon → 42501.
--   AC-20 private.queue_staff_names() as each persona: exactly the (user_id, display_name) of people with an active
--     staff / center_admin role at one of the caller's active staff centres (A: S, SM, CA; B: CB, OB); the revoked R11
--     and the B-only OB are absent for A readers; SM is absent after its role is revoked; PA, M, T, SC, dead session,
--     pending PIN → 0 rows; anon → 42501; each row's JSON keys are exactly display_name, user_id (no phone, no role).
-- Fixtures: test-utils/isolation_prelude_05.psql + pg_temp.seed05() (+91 90000 030xx), plus, as owner, two extra
-- users (+91 90000 03101 R11: staff@A, revoked; +91 90000 03102 OB: staff@B), two guest visits at A today (tokens 51
-- and 52, no person data) and owner shapes written directly as the owner with orders_before_update disabled (pending
-- orders_state_consistent events fired first, the constraint deferred again; never re-enabled, the file rolls back):
--     o5:XA2@A:now:tea  preparing, owner S      o5:SM@A:now:shake  ready, owner SM
--     o5:SM@A:now:tea   completed, owner CA (history)   o5:XA2@A:r:tea  cancelled, owner SM (history)
--     o11:g1:tea        preparing, owner R11 (revoked at A)   o11:g2:tea  ready, owner OB (staff only at B)
--     o5:XB@B:now:tea   preparing, owner CB
--   Every open order has its own owner (orders_one_open_per_owner); every row satisfies A5's orders_owner_shape, so
--   the file does not depend on the trigger rules A5 changes. Everything is in-transaction and rolled back; no
--   fixture wallet is touched. Every read goes through pg_temp.q05 (null-safe): a missing column or function is one
--   not-ok line, never a file abort.
-- Red before 11-M2 Parts 5–6 (A4, CI db): every staff_queue value line ('42703 column "tea_owner_id" … does not
--   exist' or similar), every queue_staff_names line ('42883 function private.queue_staff_names() does not exist';
--   anon: 42883 or 42501). Guards (ok before and after A4): (1) the owner control and the six staff_queue 0-row lines
--   and the staff_queue anon line (the 05 view already isolates).
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

\ir test-utils/isolation_prelude_05.psql
select pg_temp.seed05();

-- extra fixtures (as owner) ------------------------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000003101', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3101@users.wellnesspass.invalid', '919000003101'),
  ('00000000-0000-4000-8000-000000003102', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3102@users.wellnesspass.invalid', '919000003102');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000003101', 'E2E Iso11 Removed', '+919000003101'),
  ('00000000-0000-4000-8000-000000003102', 'E2E Iso11 Staff B', '+919000003102');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000003101', 'x', false),
  ('00000000-0000-4000-8000-000000003102', 'x', false);
insert into public.role_assignments (id, user_id, role, center_id, created_by, revoked_at, revoked_by) values
  ('00000000-0000-4000-8000-000000110001', '00000000-0000-4000-8000-000000003101', 'staff',
   '00000000-0000-4000-8000-0000000c3001', '00000000-0000-4000-8000-000000003006', now(),
   '00000000-0000-4000-8000-000000003006'),
  ('00000000-0000-4000-8000-000000110002', '00000000-0000-4000-8000-000000003102', 'staff',
   '00000000-0000-4000-8000-0000000c3002', '00000000-0000-4000-8000-000000003007', null, null);
insert into pg_temp.iso_fx (label, id) values
  ('R11', '00000000-0000-4000-8000-000000003101'),
  ('OB',  '00000000-0000-4000-8000-000000003102'),
  ('v11:g1', md5('e2e-iso11-v-g1')::uuid), ('o11:g1:tea', md5('e2e-iso11-o-g1-tea')::uuid),
  ('o11:g1:shake', md5('e2e-iso11-o-g1-shake')::uuid),
  ('v11:g2', md5('e2e-iso11-v-g2')::uuid), ('o11:g2:tea', md5('e2e-iso11-o-g2-tea')::uuid),
  ('o11:g2:shake', md5('e2e-iso11-o-g2-shake')::uuid);

-- two guest visits at A today (no membership, no user), tea queued + shake locked
do $$
declare
  g record; v_day date;
begin
  select private.service_day(c.timezone, now()) into v_day from public.centers c where c.id = pg_temp.fx('A');
  for g in select * from (values ('g1', 51), ('g2', 52)) as x(k, tok) loop
    insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, request_id)
    values (pg_temp.fx('v11:' || g.k), 'guest', null, null, pg_temp.fx('A'), v_day, g.tok, 'active', gen_random_uuid());
    insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                               temperature_id, temperature_code, temperature_label)
    select pg_temp.fx('o11:' || g.k || ':tea'), pg_temp.fx('v11:' || g.k), null, pg_temp.fx('A'), 'tea', 'queued',
           f.id, f.code, f.label, t.id, t.code, t.label
      from public.menu_items f, public.menu_items t
     where f.id = pg_temp.fx('mi4:A:tea') and t.id = pg_temp.fx('mi4:A:hot');
    insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label)
    select pg_temp.fx('o11:' || g.k || ':shake'), pg_temp.fx('v11:' || g.k), null, pg_temp.fx('A'), 'shake', 'locked',
           s.id, s.code, s.label
      from public.menu_items s
     where s.id = pg_temp.fx('mi4:A:shake');
  end loop;
end $$;

-- owner shapes, written directly (edge trigger off; see header)
set constraints public.orders_state_consistent immediate;
alter table public.orders disable trigger orders_before_update;
set constraints public.orders_state_consistent deferred;
create function pg_temp.own11(p_o text, p_state text, p_owner text) returns void language plpgsql as $$
begin
  update public.orders
     set state = p_state::public.order_state,
         preparing_at = coalesce(preparing_at, now()),
         ready_at = case when p_state = 'ready' then now() else ready_at end,
         owner_id = pg_temp.fx(p_owner), owner_since = now(),
         state_changed_at = case when state::text <> p_state then now() else state_changed_at end
   where id = pg_temp.fx(p_o);
end $$;
select pg_temp.own11('o5:XA2@A:now:tea', 'preparing', 'S');
select pg_temp.own11('o5:SM@A:now:shake', 'ready', 'SM');
select pg_temp.own11('o5:SM@A:now:tea', 'completed', 'CA');
select pg_temp.own11('o5:XA2@A:r:tea', 'cancelled', 'SM');
select pg_temp.own11('o11:g1:tea', 'preparing', 'R11');
select pg_temp.own11('o11:g2:tea', 'ready', 'OB');
select pg_temp.own11('o5:XB@B:now:tea', 'preparing', 'CB');

-- helpers -----------------------------------------------------------------------------------------------------------
-- q11(persona, sql): pg_temp.q05(sql) as the persona, then back to the owner
create function pg_temp.q11(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- case11(setup, persona, sql): setup as the owner, then q05(sql) as the persona, all rolled back
create function pg_temp.case11(p_setup text, p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    execute p_setup;
    v := pg_temp.q11(p_persona, p_sql);
    raise exception 'case11 rollback' using errcode = 'WP066';
  exception
    when sqlstate 'WP066' then null;
    when others then v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- one staff_queue row per visit (the view holds today's visits only, 0038 (8)), sorted by visit label: 'visit: tea <state>/<owner>/<name>/<is_mine>/<since?> |
-- shake …', '-' for null
create function pg_temp.sq11_sql() returns text language sql immutable as $$
  select $q$ select coalesce(string_agg(x.s, '; ' order by x.s collate "C"), '<empty>') from (
               select pg_temp.lbl(visit_id) || ': tea ' || tea_state::text || '/' || case when tea_owner_id is null then '-' else pg_temp.lbl(tea_owner_id) end
                      || '/' || coalesce(tea_owner_name, '-') || '/' || coalesce(tea_is_mine::text, '<null>') || '/'
                      || (tea_owner_since is not null)::text
                      || ' | shake ' || shake_state::text || '/' || case when shake_owner_id is null then '-' else pg_temp.lbl(shake_owner_id) end
                      || '/' || coalesce(shake_owner_name, '-') || '/' || coalesce(shake_is_mine::text, '<null>') || '/'
                      || (shake_owner_since is not null)::text as s
                 from public.staff_queue) x $q$ $$;
-- staff_queue row count
create function pg_temp.sqn11_sql() returns text language sql immutable as $$
  select $q$ select format('rows=%s', count(*)) from public.staff_queue $q$ $$;
-- queue_staff_names() as 'label=name;…' sorted by label ('<empty>' for 0 rows)
create function pg_temp.names11_sql() returns text language sql immutable as $$
  select $q$ select coalesce(string_agg(pg_temp.lbl(n.user_id) || '=' || coalesce(n.display_name, '<null>'), ';'
                                        order by pg_temp.lbl(n.user_id) collate "C"), '<empty>')
               from private.queue_staff_names() n $q$ $$;
create function pg_temp.namesn11_sql() returns text language sql immutable as $$
  select $q$ select format('rows=%s', count(*)) from private.queue_staff_names() $q$ $$;
-- owner setup statements used by the rolled-back cases
create function pg_temp.revoke_sm11() returns text language sql stable as $$
  select format('update public.role_assignments set revoked_at = now(), revoked_by = %L '
                'where user_id = %L and center_id = %L and revoked_at is null',
                pg_temp.fx('CA'), pg_temp.fx('SM'), pg_temp.fx('A')) $$;
create function pg_temp.pending_s11() returns text language sql stable as $$
  select format('update public.auth_pins set must_change_pin = true where user_id = %L', pg_temp.fx('S')) $$;

-- the expected rows at A (S's view; SM and CA differ only in is_mine)
create function pg_temp.want_a11(p_xa2_mine boolean, p_sm_mine boolean) returns text language sql immutable as $$
  select 'v11:g1: tea preparing/R11/-/false/true | shake locked/-/-/false/false; '
      || 'v11:g2: tea ready/OB/-/false/true | shake locked/-/-/false/false; '
      || 'v5:SM@A:now: tea completed/-/-/false/false | shake ready/SM/E2E Iso3 Staff Member/' || p_sm_mine::text || '/true; '
      || 'v5:XA2@A:now: tea preparing/S/E2E Iso3 Staff A/' || p_xa2_mine::text || '/true | shake locked/-/-/false/false; '
      || 'v5:XA2@A:r: tea cancelled/-/-/false/false | shake cancelled/-/-/false/false' $$;

-- =====================================================================================================================
-- AC-19 staff_queue (15)

-- (1) control (owner): the shapes hold
select is(
  (select string_agg(pg_temp.lbl(o.id) || '=' || o.state::text || '/' || case when o.owner_id is null then '-' else pg_temp.lbl(o.owner_id) end, ';'
                     order by pg_temp.lbl(o.id) collate "C")
     from public.orders o
    where o.id in (pg_temp.fx('o5:XA2@A:now:tea'), pg_temp.fx('o5:SM@A:now:shake'), pg_temp.fx('o5:SM@A:now:tea'),
                   pg_temp.fx('o5:XA2@A:r:tea'), pg_temp.fx('o11:g1:tea'), pg_temp.fx('o11:g2:tea'),
                   pg_temp.fx('o5:XB@B:now:tea'))),
  'o11:g1:tea=preparing/R11;o11:g2:tea=ready/OB;o5:SM@A:now:shake=ready/SM;o5:SM@A:now:tea=completed/CA;'
  'o5:XA2@A:now:tea=preparing/S;o5:XA2@A:r:tea=cancelled/SM;o5:XB@B:now:tea=preparing/CB',
  '0066 control (owner): the seven owner shapes are written (open: S, SM, R11, OB, CB; history: CA, SM)');

-- (2)–(4) A's rows as S, SM, CA
select is(pg_temp.q11('S', pg_temp.sq11_sql()), pg_temp.want_a11(true, false),
  '0066 AC-19 staff_queue as S: owner columns only on open orders; names of active A staff only (R11 revoked, OB at B → null); is_mine on S''s own preparing tea');
select is(pg_temp.q11('SM', pg_temp.sq11_sql()), pg_temp.want_a11(false, true),
  '0066 AC-19 staff_queue as SM: shake_is_mine true on SM''s own ready shake only');
select is(pg_temp.q11('CA', pg_temp.sq11_sql()), pg_temp.want_a11(false, false),
  '0066 AC-19 staff_queue as CA: the same owners and names; is_mine false everywhere (CA''s owned tea is completed: history, null)');

-- (5) B's rows as CB
select is(pg_temp.q11('CB', pg_temp.sq11_sql()),
  'v5:SM@B:now: tea queued/-/-/false/false | shake locked/-/-/false/false; '
  'v5:XB@B:now: tea preparing/CB/E2E Iso3 Admin B/true/true | shake locked/-/-/false/false',
  '0066 AC-19 staff_queue as CB: B''s rows only, CB''s own preparing tea named and mine; no A row');

-- (6) times are the order's own
select is(
  pg_temp.q11('CA', $q$ select format('rows=%s mismatch=%s', count(*), count(*) filter (where
                          q.tea_preparing_at is distinct from t.preparing_at or q.tea_ready_at is distinct from t.ready_at
                          or q.tea_served_at is distinct from t.served_at
                          or q.shake_preparing_at is distinct from s.preparing_at
                          or q.shake_ready_at is distinct from s.ready_at or q.shake_served_at is distinct from s.served_at))
                        from public.staff_queue q
                        join public.orders t on t.id = q.tea_order_id
                        join public.orders s on s.id = q.shake_order_id $q$),
  'rows=5 mismatch=0',
  '0066 AC-19 staff_queue as CA: tea_/shake_ preparing_at, ready_at, served_at equal the orders'' own timestamps');

-- (7) non-vacuity of (6) and is_mine never null
select is(
  pg_temp.q11('S', $q$ select format('ready_at=%s served_at=%s preparing_at=%s mine_null=%s',
                         count(*) filter (where tea_ready_at is not null or shake_ready_at is not null),
                         count(*) filter (where tea_served_at is not null),
                         count(*) filter (where tea_preparing_at is not null),
                         count(*) filter (where tea_is_mine is null or shake_is_mine is null))
                        from public.staff_queue $q$),
  'ready_at=2 served_at=1 preparing_at=5 mine_null=0',
  '0066 AC-19 staff_queue as S: ready rows (g2 tea, SM shake), a served tea (SM''s completed tea), five started teas (g1, g2, SM, XA2 now and the cancelled XA2 r); is_mine never null');

-- (8) the owner's name disappears once the owner's role is revoked (same transaction, rolled back)
select is(
  pg_temp.case11(pg_temp.revoke_sm11(), 'S',
    format($q$ select case when shake_owner_id is null then '-' else pg_temp.lbl(shake_owner_id) end || '/' || coalesce(shake_owner_name, '-')
                 from public.staff_queue where visit_id = %L $q$, pg_temp.fx('v5:SM@A:now'))),
  'SM/-',
  '0066 AC-19 staff_queue as S after SM''s staff role at A is revoked: shake_owner_id still SM (open order), shake_owner_name null');

-- (9)–(14) 0 rows: PA, M, T, SC, dead session, pending PIN
select is(pg_temp.q11(x.p, pg_temp.sqn11_sql()), 'rows=0', format('0066 AC-19 staff_queue as %s → 0 rows', x.what))
  from (values (1, 'PA', 'PA (platform admin, no centre role)'), (2, 'M', 'M (member)'),
               (3, 'T', 'T (member, PIN change pending)'), (4, 'SC', 'SC (staff only at inactive C)'),
               (5, 'dead:S', 'S with a dead session (D-34)')) as x(i, p, what)
 order by x.i;
select is(pg_temp.case11(pg_temp.pending_s11(), 'S', pg_temp.sqn11_sql()), 'rows=0',
  '0066 AC-19 staff_queue as S with a PIN change pending → 0 rows');

-- (15) anon
select pg_temp.as05('anon');
select pg_temp.check_refused05('select 1 from public.staff_queue limit 1', array['42501'],
  '0066 AC-19 staff_queue as anon → 42501');
reset role;

-- =====================================================================================================================
-- AC-20 private.queue_staff_names() (12)

-- (16)–(18) A and B readers
select is(pg_temp.q11('S', pg_temp.names11_sql()),
  'CA=E2E Iso3 Admin A;S=E2E Iso3 Staff A;SM=E2E Iso3 Staff Member',
  '0066 AC-20 queue_staff_names as S: exactly A''s active staff and centre admins (revoked R11, B-only OB, inactive-C SC absent)');
select is(pg_temp.q11('CA', pg_temp.names11_sql()),
  'CA=E2E Iso3 Admin A;S=E2E Iso3 Staff A;SM=E2E Iso3 Staff Member',
  '0066 AC-20 queue_staff_names as CA: the same A set');
select is(pg_temp.q11('CB', pg_temp.names11_sql()),
  'CB=E2E Iso3 Admin B;OB=E2E Iso11 Staff B',
  '0066 AC-20 queue_staff_names as CB: exactly B''s active staff and centre admins (no A person)');

-- (19) revoked in the same transaction → absent
select is(pg_temp.case11(pg_temp.revoke_sm11(), 'S', pg_temp.names11_sql()),
  'CA=E2E Iso3 Admin A;S=E2E Iso3 Staff A',
  '0066 AC-20 queue_staff_names as S after SM''s role at A is revoked: SM absent at once (D-20)');

-- (20) only user_id and display_name
select is(
  pg_temp.q11('S', $q$ select string_agg(distinct k, ',' order by k)
                        from private.queue_staff_names() n, jsonb_object_keys(to_jsonb(n)) as k $q$),
  'display_name,user_id',
  '0066 AC-20 queue_staff_names rows carry exactly display_name and user_id (no phone, role or member data)');

-- (21)–(26) 0 rows
select is(pg_temp.q11(x.p, pg_temp.namesn11_sql()), 'rows=0', format('0066 AC-20 queue_staff_names as %s → 0 rows', x.what))
  from (values (1, 'PA', 'PA (platform admin, no centre role)'), (2, 'M', 'M (member)'),
               (3, 'T', 'T (member, PIN change pending)'), (4, 'SC', 'SC (staff only at inactive C)'),
               (5, 'dead:S', 'S with a dead session (D-34)')) as x(i, p, what)
 order by x.i;
select is(pg_temp.case11(pg_temp.pending_s11(), 'S', pg_temp.namesn11_sql()), 'rows=0',
  '0066 AC-20 queue_staff_names as S with a PIN change pending → 0 rows');

-- (27) anon
select pg_temp.as05('anon');
select pg_temp.check_refused05('select * from private.queue_staff_names()', array['42501'],
  '0066 AC-20 queue_staff_names as anon → 42501 (no USAGE on schema private, no EXECUTE)');
reset role;

select * from finish();
rollback;
