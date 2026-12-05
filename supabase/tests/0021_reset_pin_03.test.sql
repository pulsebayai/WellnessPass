-- 03 step A7 (M2 part 3): public.admin_reset_pin replacement, member PIN reset per O-2 (D-39).
-- Spec: AC-26 (decision table under owner Q2/Q4), Data model → `private.reset_pin_decision`, `private.can_reset_pin`,
-- `public.member_reset_permission`, M2 `admin_reset_pin` (signature unchanged; step (5) locks the target's active
-- non-platform role at p_center_id or, failing that, its membership there, FOR SHARE, then asks
-- reset_pin_decision). Architecture D-35 (reset lock order: role/membership FOR SHARE → auth_pins update).
--
-- Decision table (spec Test strategy row 26), centre A unless stated; expected CA@A / PA:
--   R1  member only, active                       ok / ok
--   R2  member only, paused (Q4)                  ok / ok
--   R3  member + staff@A                          ok / ok         (02 rule)
--   R4  member + staff elsewhere (B)              forbidden / ok  (O-2)
--   R5  member + revoked staff elsewhere          ok / ok
--   R6  member + center_admin elsewhere (B)       forbidden / ok
--   R7  staff@A only (no membership)              ok / ok         (02 rule)
--   R8  member + platform_admin                   forbidden / forbidden
--   R9  actor's own membership (Q2)               forbidden / forbidden
--   R10 membership only at B (asked for A)        not_found / not_found
--   R11 member only at A, actor CB (CA@B)         forbidden
-- Each (row, actor) case asserts three things, named '<target> by <actor> → <code>: <what>':
--   (a) admin_reset_pin (as service_role, as console-admin calls it) returns <code> ('ok' = {"ok":true,…});
--   (b) private.can_reset_pin(target, A) in the actor's own session = (code = 'ok');
--   (c) public.member_reset_permission.can_reset_pin for the target's membership at the asked centre, in the
--       actor's session = (code = 'ok') (a row hidden by RLS counts as false). Where the target has no
--       membership at that centre (R7, R10) the view has no row to answer: (c) asserts the view returns none.
-- (b)/(c) are read before (a), so the reset's own effect (pending PIN, sessions deleted) cannot colour them.
-- Expected red before A7's build: the 02 body still decides by role only, e.g.
--   'member only, active by CA@A → ok: admin_reset_pin' have {"ok":false,"code":"not_found"}
-- while (b)/(c) may already be green (A4 helper); and the static lock-order case (no membership lock in the
-- 02 body).
--
-- Lock order (architect item 8): one session cannot observe lock order, so it is a static statement-order check
-- on pg_proc.prosrc of public.admin_reset_pin (whitespace-normalised, lower case): the 02 role FOR SHARE statement
-- verbatim, before a `public.center_memberships … for share`, before the first `private.reset_pin_decision(`.
--
-- Fixtures: test-utils/isolation_prelude_03.psql (personas M, M2, S, SM, CA, CB, PA, …; centres A, B active,
-- +91 90000 030xx) plus targets R4/R5/R6/R8/R10 (+91 90000 6212x, member pool, D-38) and own memberships for
-- CA@A and PA@A (R9). Everything is rolled back; no fixture wallet is used.
begin;
create extension if not exists pgtap with schema extensions;
select plan(66);

\ir test-utils/isolation_prelude_03.psql

-- extra targets (member pool +91 90000 6212x) --------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000062121', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62121@users.wellnesspass.invalid', '919000062121'),
  ('00000000-0000-4000-8000-000000062122', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62122@users.wellnesspass.invalid', '919000062122'),
  ('00000000-0000-4000-8000-000000062123', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62123@users.wellnesspass.invalid', '919000062123'),
  ('00000000-0000-4000-8000-000000062124', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62124@users.wellnesspass.invalid', '919000062124'),
  ('00000000-0000-4000-8000-000000062125', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-62125@users.wellnesspass.invalid', '919000062125');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000062121', 'E2E Tmp R21 Staff Elsewhere',   '+919000062121'),
  ('00000000-0000-4000-8000-000000062122', 'E2E Tmp R21 Revoked Elsewhere', '+919000062122'),
  ('00000000-0000-4000-8000-000000062123', 'E2E Tmp R21 Admin Elsewhere',   '+919000062123'),
  ('00000000-0000-4000-8000-000000062124', 'E2E Tmp R21 Platform Member',   '+919000062124'),
  ('00000000-0000-4000-8000-000000062125', 'E2E Tmp R21 Member B Only',     '+919000062125');
insert into public.auth_pins (user_id, pin_hash, must_change_pin)
select u, 'x', false from unnest(array['00000000-0000-4000-8000-000000062121', '00000000-0000-4000-8000-000000062122',
                                       '00000000-0000-4000-8000-000000062123', '00000000-0000-4000-8000-000000062124',
                                       '00000000-0000-4000-8000-000000062125']::uuid[]) u;
insert into public.role_assignments (id, user_id, role, center_id, created_by, revoked_at) values
  ('00000000-0000-4000-8000-00000000a321', '00000000-0000-4000-8000-000000062121', 'staff',          '00000000-0000-4000-8000-0000000c3002', '00000000-0000-4000-8000-000000003007', null),
  ('00000000-0000-4000-8000-00000000a322', '00000000-0000-4000-8000-000000062122', 'staff',          '00000000-0000-4000-8000-0000000c3002', '00000000-0000-4000-8000-000000003007', now()),
  ('00000000-0000-4000-8000-00000000a323', '00000000-0000-4000-8000-000000062123', 'center_admin',   '00000000-0000-4000-8000-0000000c3002', '00000000-0000-4000-8000-000000003008', null),
  ('00000000-0000-4000-8000-00000000a324', '00000000-0000-4000-8000-000000062124', 'platform_admin', null,                                   '00000000-0000-4000-8000-000000003008', null);
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
   consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
values
  ('00000000-0000-4000-8000-00000000d321', '00000000-0000-4000-8000-000000062121', '00000000-0000-4000-8000-0000000c3001', '+919000062121', 'E2E Tmp R21 Staff Elsewhere',   'active', null, now(), '00000000-0000-4000-8000-000000003006', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003006'),
  ('00000000-0000-4000-8000-00000000d322', '00000000-0000-4000-8000-000000062122', '00000000-0000-4000-8000-0000000c3001', '+919000062122', 'E2E Tmp R21 Revoked Elsewhere', 'active', null, now(), '00000000-0000-4000-8000-000000003006', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003006'),
  ('00000000-0000-4000-8000-00000000d323', '00000000-0000-4000-8000-000000062123', '00000000-0000-4000-8000-0000000c3001', '+919000062123', 'E2E Tmp R21 Admin Elsewhere',   'active', null, now(), '00000000-0000-4000-8000-000000003006', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003006'),
  ('00000000-0000-4000-8000-00000000d324', '00000000-0000-4000-8000-000000062124', '00000000-0000-4000-8000-0000000c3001', '+919000062124', 'E2E Tmp R21 Platform Member',   'active', null, now(), '00000000-0000-4000-8000-000000003006', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003006'),
  ('00000000-0000-4000-8000-00000000d325', '00000000-0000-4000-8000-000000062125', '00000000-0000-4000-8000-0000000c3002', '+919000062125', 'E2E Tmp R21 Member B Only',     'active', null, now(), '00000000-0000-4000-8000-000000003007', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003007'),
  -- R9 (Q2): CA holds a membership at A (active), PA holds one at A (paused)
  ('00000000-0000-4000-8000-00000000d326', '00000000-0000-4000-8000-000000003006', '00000000-0000-4000-8000-0000000c3001', '+919000003006', 'E2E Iso3 Admin A Own',          'active', null,  now(), '00000000-0000-4000-8000-000000003008', 'platform_admin', 'r1-draft', '00000000-0000-4000-8000-000000003008'),
  ('00000000-0000-4000-8000-00000000d327', '00000000-0000-4000-8000-000000003008', '00000000-0000-4000-8000-0000000c3001', '+919000003008', 'E2E Iso3 Platform Own',         'paused', now(), now(), '00000000-0000-4000-8000-000000003006', 'center_admin',   'r1-draft', '00000000-0000-4000-8000-000000003006');
insert into pg_temp.iso_fx (label, id) values
  ('U:staff@B',        '00000000-0000-4000-8000-000000062121'),
  ('U:revoked staff@B', '00000000-0000-4000-8000-000000062122'),
  ('U:CA@B',           '00000000-0000-4000-8000-000000062123'),
  ('U:PA',             '00000000-0000-4000-8000-000000062124'),
  ('U:B only',         '00000000-0000-4000-8000-000000062125'),
  ('m:U:staff@B@A',    '00000000-0000-4000-8000-00000000d321'),
  ('m:U:revoked@A',    '00000000-0000-4000-8000-00000000d322'),
  ('m:U:CA@B@A',       '00000000-0000-4000-8000-00000000d323'),
  ('m:U:PA@A',         '00000000-0000-4000-8000-00000000d324'),
  ('m:U:B only@B',     '00000000-0000-4000-8000-00000000d325'),
  ('m:CA@A',           '00000000-0000-4000-8000-00000000d326'),
  ('m:PA@A',           '00000000-0000-4000-8000-00000000d327');

-- helpers -----------------------------------------------------------------------------------------------------
-- request key n → fixed uuid; request hash n → 64 lowercase hex (sha256), as console-admin sends
create function pg_temp.k(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-00002100' || lpad(p_n::text, 4, '0'))::uuid $$;
create function pg_temp.h(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t21-request-' || p_n, 'UTF8')), 'hex') $$;
-- bcrypt-shaped test value for the spec regex ^\$2[aby]\$[0-9]{2}\$.{53}$ (not a hash of any PIN)
create function pg_temp.bh() returns text language sql immutable as $$
  select '$2b$08$' || rpad('E2EtestOnlyNotARealBcryptHash', 53, 'x') $$;

-- admin_reset_pin as service_role (console-admin's claims); returns 'ok', the code, or 'raised <sqlstate>: …'.
-- A missing function (42883) aborts the file (structural red).
create function pg_temp.reset_code(p_actor uuid, p_n int, p_center uuid, p_user uuid) returns text
language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    r := public.admin_reset_pin(p_actor, pg_temp.k(p_n), pg_temp.h(p_n), p_center, p_user, pg_temp.bh(),
                                'E2E t21 reset reason');
  exception
    when undefined_function then raise;
    when others then
      perform set_config('role', 'none', true);
      return 'raised ' || sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  if r = jsonb_build_object('ok', true, 'userId', p_user) then
    return 'ok';
  end if;
  return coalesce(r ->> 'code', r::text);
end $$;

-- One decision-table case: (b) can_reset_pin and (c) member_reset_permission in the actor's session, then
-- (a) admin_reset_pin. p_membership = the target's membership label at the asked centre, or null if none.
create function pg_temp.case_row(p_target text, p_actor text, p_target_label text, p_membership text,
                                 p_center text, p_expected text, p_n int) returns setof text
language plpgsql as $$
declare
  v_name text := format('%s by %s → %s', p_target,
                        case p_actor when 'CA' then 'CA@A' when 'CB' then 'CA@B' else p_actor end, p_expected);
  v_can boolean;
  v_rows int;
  v_perm boolean;
  v_code text;
  v_ids uuid[];
begin
  -- as owner: every membership the target holds at the asked centre (empty for R7/R10)
  perform set_config('role', 'none', true);
  v_ids := array(select cm.id from public.center_memberships cm
                  where cm.user_id = pg_temp.fx(p_target_label) and cm.center_id = pg_temp.fx(p_center));
  perform pg_temp."as"(p_actor);
  v_can := private.can_reset_pin(pg_temp.fx(p_target_label), pg_temp.fx(p_center));
  if p_membership is null then
    select count(*) into v_rows from public.member_reset_permission r where r.membership_id = any (v_ids);
  else
    select coalesce(bool_or(r.can_reset_pin), false) into v_perm
      from public.member_reset_permission r where r.membership_id = pg_temp.fx(p_membership);
  end if;
  perform set_config('role', 'none', true);

  v_code := pg_temp.reset_code(pg_temp.fx(p_actor), p_n, pg_temp.fx(p_center), pg_temp.fx(p_target_label));

  return next is(v_code, p_expected, v_name || ': admin_reset_pin');
  return next is(v_can, p_expected = 'ok', v_name || ': can_reset_pin (actor session)');
  if p_membership is null then
    return next is(v_rows, 0, v_name || ': member_reset_permission has no row (no membership at the centre)');
  else
    return next is(v_perm, p_expected = 'ok', v_name || ': member_reset_permission.can_reset_pin');
  end if;
end $$;

-- decision table (AC-26) ---------------------------------------------------------------------------------------
-- R1 member only, active
select * from pg_temp.case_row('member only, active', 'CA', 'M', 'm:M@A', 'A', 'ok', 1);
select * from pg_temp.case_row('member only, active', 'PA', 'M', 'm:M@A', 'A', 'ok', 2);
-- R2 member only, paused (owner Q4)
select * from pg_temp.case_row('member only, paused', 'CA', 'M2', 'm:M2@A', 'A', 'ok', 3);
select * from pg_temp.case_row('member only, paused', 'PA', 'M2', 'm:M2@A', 'A', 'ok', 4);
-- R3 member + staff@A (02 rule)
select * from pg_temp.case_row('member + staff@A', 'CA', 'SM', 'm:SM@A', 'A', 'ok', 5);
select * from pg_temp.case_row('member + staff@A', 'PA', 'SM', 'm:SM@A', 'A', 'ok', 6);
-- R4 member + staff elsewhere (O-2)
select * from pg_temp.case_row('member + staff elsewhere', 'CA', 'U:staff@B', 'm:U:staff@B@A', 'A', 'forbidden', 7);
select * from pg_temp.case_row('member + staff elsewhere', 'PA', 'U:staff@B', 'm:U:staff@B@A', 'A', 'ok', 8);
-- R5 member + revoked staff elsewhere
select * from pg_temp.case_row('member + revoked staff elsewhere', 'CA', 'U:revoked staff@B', 'm:U:revoked@A', 'A', 'ok', 9);
select * from pg_temp.case_row('member + revoked staff elsewhere', 'PA', 'U:revoked staff@B', 'm:U:revoked@A', 'A', 'ok', 10);
-- R6 member + center_admin elsewhere
select * from pg_temp.case_row('member + CA elsewhere', 'CA', 'U:CA@B', 'm:U:CA@B@A', 'A', 'forbidden', 11);
select * from pg_temp.case_row('member + CA elsewhere', 'PA', 'U:CA@B', 'm:U:CA@B@A', 'A', 'ok', 12);
-- R7 staff@A only (02 rule; no membership)
select * from pg_temp.case_row('staff@A only', 'CA', 'S', null, 'A', 'ok', 13);
select * from pg_temp.case_row('staff@A only', 'PA', 'S', null, 'A', 'ok', 14);
-- R8 member + platform_admin
select * from pg_temp.case_row('member + PA', 'CA', 'U:PA', 'm:U:PA@A', 'A', 'forbidden', 15);
select * from pg_temp.case_row('member + PA', 'PA', 'U:PA', 'm:U:PA@A', 'A', 'forbidden', 16);
-- R9 actor's own membership (owner Q2)
select * from pg_temp.case_row('own membership', 'CA', 'CA', 'm:CA@A', 'A', 'forbidden', 17);
select * from pg_temp.case_row('own membership', 'PA', 'PA', 'm:PA@A', 'A', 'forbidden', 18);
-- R10 membership only at B, asked for A
select * from pg_temp.case_row('membership only at B', 'CA', 'U:B only', null, 'A', 'not_found', 19);
select * from pg_temp.case_row('membership only at B', 'PA', 'U:B only', null, 'A', 'not_found', 20);
-- R11 actor CA@B, member only at A
select * from pg_temp.case_row('member only, active', 'CB', 'M', 'm:M@A', 'A', 'forbidden', 21);

-- lock order (architect item 8): static statement order in the function body ---------------------------------
create temp table lock_src as
select lower(regexp_replace(p.prosrc, '\s+', ' ', 'g')) as src
  from pg_proc p
 where p.oid = 'public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text)'::regprocedure;

select ok(position('perform 1 from public.role_assignments ra where ra.user_id = p_user_id and ra.center_id = p_center_id '
                   'and ra.revoked_at is null and ra.role <> ''platform_admin'' for share;' in s.src) > 0,
          'lock order (architect item 8): admin_reset_pin holds the 02 role FOR SHARE statement verbatim')
  from pg_temp.lock_src s;

select ok(position('perform 1 from public.role_assignments ra where ra.user_id = p_user_id and ra.center_id = p_center_id '
                   'and ra.revoked_at is null and ra.role <> ''platform_admin'' for share;' in s.src) > 0
          and regexp_instr(s.src, 'public\.center_memberships [^;]*for share') >
              position('perform 1 from public.role_assignments ra where ra.user_id = p_user_id and ra.center_id = p_center_id '
                       'and ra.revoked_at is null and ra.role <> ''platform_admin'' for share;' in s.src),
          'lock order (architect item 8): the center_memberships … for share lock comes after the role FOR SHARE')
  from pg_temp.lock_src s;

select ok(regexp_instr(s.src, 'public\.center_memberships [^;]*for share') > 0
          and position('private.reset_pin_decision(' in s.src) > regexp_instr(s.src, 'public\.center_memberships [^;]*for share'),
          'lock order (architect item 8): private.reset_pin_decision( is called after the center_memberships lock')
  from pg_temp.lock_src s;

select * from finish();
rollback;
