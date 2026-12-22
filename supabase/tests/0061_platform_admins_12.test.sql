-- 12 step S2 (12-M1 20261223000001_platform_admins; D-69 proposed): behaviour of the four platform-admin definers.
-- Spec: "Data model changes" (exact SQL, Parts 1–6), AC-2..AC-17, AC-20 (SQL/RLS half), Test strategy §3 (0061 row);
-- plan.md S2 "tests first".
--   AC-2   audit_reason_required: the four 12 actions need a reason; the 11 earlier ones still do.
--   AC-3   add a new phone: profile, temporary hash + must_change_pin, one platform_admin row (created_by = actor),
--          exactly one account.platform_admin_created row (exact shape), reply {ok, userId, assignmentId,
--          existingAccount:false}.
--   AC-4   add an existing account (member M, staff S, center admin CA): profile, auth_pins, memberships and other roles
--          unchanged (typed name, new user id and hash ignored), one role.platform_admin_added row.
--   AC-5   already a platform admin (another one, oneself) → already_platform_admin, stored.
--   AC-6   cap 3, pending-PIN admins counted: pre-check and add → platform_admin_cap (add stored); revoked rows do not
--          count (2 active + 1 revoked → add succeeds).
--   AC-7   input codes before the claim (not stored) and after it (stored), boundaries; step order (gate → reason →
--          phone; self → reason → hash).
--   AC-8   CA, S, M → forbidden; pending actor (CA or platform admin) → pin_change_required; a platform admin who
--          also holds a center role acts as platform admin (audit actor_role).
--   AC-9   remove: revoked_at / revoked_by, audit shape; the removed user's is_platform_admin() false at once (live
--          session, D-34), its sessions, PIN, memberships and center roles unchanged.
--   AC-10  remove refusals: cannot_remove_self, not_found (center role row, unknown id), already_removed (stored).
--          last_platform_admin is unreachable through the function (actor live and ≠ target ⇒ ≥ 2 active), so it has
--          no behaviour line (spec Test strategy §3).
--   AC-11  sequential half: after X removes Y, Y's remove of X → forbidden; ≥ 1 active platform admin at the end.
--   AC-12/AC-15  02 paths unchanged (green on arrival): admin_remove_role, admin_check_assign,
--          admin_create_or_attach, admin_reset_pin, can_reset_pin still refuse platform_admin.
--   AC-13  reset: hash, must_change_pin, failed_attempts 0, locked_until null, every auth.sessions row of the target
--          deleted, audit before/after (locked, pending+locked, plain targets).
--   AC-14  reset refusals: cannot_reset_self (not stored), not_found (staff, member, removed platform admin, center
--          admin, unknown; stored).
--   AC-17  replay (same key + hash → stored reply, no write), idempotency_conflict, the three idempotency action names.
--   D-23   the new audit rows hold no phone, name or hash; before/after keys exactly the spec's.
--   AC-20  RLS half: as CA (live session) console_audit_events shows none of the four actions; as PA all of them,
--          center_id null, category role.
-- Calls run as service_role with service-role claims (as console-admin); each call is dynamic SQL inside a wrapper,
-- so any error (incl. 42883 for a missing function) is {"raised": sqlstate, "message": …}: one not-ok line per case,
-- never a file abort. "d" = [Δrole_assignments, Δactive platform admins, Δaudit_events, Δidempotency_keys,
-- Δprofiles, Δauth_pins, Δauth.sessions] (owner counts before/after the call).
-- Fixtures: pgTAP personas +91 90000 012nn (uuid …0000000012nn), in-transaction only, rolled back: 01 PA, 02 PA2,
-- 03 PAC (platform admin + center admin at A), 04 PA3 (reset target), 05 CA (center admin at A), 06 S (staff at A),
-- 07 M (member at A), 08 CP (center admin at A, PIN change pending); new phones 41 N1, 42 N2, 43 N3, 44–49 (GoTrue
-- users pre-created as console-admin would, no profile). Center A "E2E Plat12 A" (e2e-pa12-a). The db stack has no
-- seed: no fixture platform admin exists here and none is read or written (guard line 1).
-- Red before 12-M1 (CI db): every call line ({"raised": "42883", "message": "function public.admin_…(…) does not
-- exist"}), the state lines after the writes that did not happen (active set, rows, audit rows, sessions), the AC-2
-- null-reason lines ('inserted' instead of 23514), the D-23 count and key-shape lines and the AC-20 PA line. Green
-- on arrival (state lines whose expected value equals the untouched setup; listed, not red evidence): the guard, the
-- AC-2 earlier-action and with-reason lines, the AC-12/AC-15 pins, the "unchanged" snapshot lines, the active-set
-- lines that expect the setup set ('01,03'), the AC-9 "after" is_platform_admin line (M never added), the
-- AC-11 setup, PA-still-active and ≥ 1 lines, the D-23 no-phone line (no rows yet), the AC-20 CA line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(167);

-- guard (1) ---------------------------------------------------------------------------------------------------------
select is((select count(*)::int from public.role_assignments where role = 'platform_admin' and revoked_at is null), 0,
  '0061 guard: no active platform admin before setup (db stack without seed; no fixture admin read or written)');

-- helpers -----------------------------------------------------------------------------------------------------------
create function pg_temp.p12(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000012' || lpad(p_n::text, 2, '0'))::uuid $$;
create function pg_temp.ph12(p_n int) returns text language sql immutable as $$
  select '+9190000012' || lpad(p_n::text, 2, '0') $$;
create function pg_temp.k12(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9061-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h12(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-pa12-request-' || p_n, 'UTF8')), 'hex') $$;
-- bcrypt-shaped test value for ^\$2[aby]\$[0-9]{2}\$.{53}$ (not a hash of any PIN)
create function pg_temp.bh12(p_tag text) returns text language sql immutable as $$
  select '$2b$08$' || rpad('E2EtestOnlyNotARealBcrypt' || p_tag, 53, 'x') $$;
create function pg_temp.ra12(p_tag text) returns uuid language sql immutable as $$
  select md5('e2e-pa12-ra-' || p_tag)::uuid $$;
create function pg_temp.sid12(p_user uuid) returns uuid language sql immutable as $$
  select md5('e2e-pa12-session-' || p_user)::uuid $$;
create function pg_temp.e12(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;
create function pg_temp.z12() returns jsonb language sql immutable as $$ select '[0,0,0,0,0,0,0]'::jsonb $$;
create function pg_temp.i12() returns jsonb language sql immutable as $$ select '[0,0,0,1,0,0,0]'::jsonb $$;
create function pg_temp.ca12() returns uuid language sql immutable as $$
  select '00000000-0000-4000-9061-00000000000a'::uuid $$;
create function pg_temp.r12() returns text language sql immutable as $$ select 'E2E reason 12'::text $$;

-- SQL text of one call (typed literals; nulls allowed everywhere). *q = raw key/hash, *12 = key n, hash n (or hn)
create function pg_temp.pcq(p_actor uuid) returns text language sql immutable as $$
  select format('select to_jsonb(public.admin_check_platform_admin_add(%L::uuid))', p_actor) $$;
create function pg_temp.addq(p_actor uuid, p_key uuid, p_hash text, p_reason text, p_name text, p_phone text,
                             p_new uuid, p_pin text) returns text language sql immutable as $$
  select format('select public.admin_add_platform_admin(%L::uuid, %L::uuid, %L::text, %L::text, %L::text, %L::text, '
                '%L::uuid, %L::text)', p_actor, p_key, p_hash, p_reason, p_name, p_phone, p_new, p_pin) $$;
create function pg_temp.add12(p_actor uuid, p_n int, p_reason text, p_name text, p_phone text, p_new uuid,
                              p_pin text, p_hn int default null) returns text language sql immutable as $$
  select pg_temp.addq(p_actor, pg_temp.k12(p_n), pg_temp.h12(coalesce(p_hn, p_n)), p_reason, p_name, p_phone, p_new,
                      p_pin) $$;
create function pg_temp.rmq(p_actor uuid, p_key uuid, p_hash text, p_assignment uuid, p_reason text)
returns text language sql immutable as $$
  select format('select public.admin_remove_platform_admin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                p_actor, p_key, p_hash, p_assignment, p_reason) $$;
create function pg_temp.rm12(p_actor uuid, p_n int, p_assignment uuid, p_reason text, p_hn int default null)
returns text language sql immutable as $$
  select pg_temp.rmq(p_actor, pg_temp.k12(p_n), pg_temp.h12(coalesce(p_hn, p_n)), p_assignment, p_reason) $$;
create function pg_temp.rsq(p_actor uuid, p_key uuid, p_hash text, p_user uuid, p_pin text, p_reason text)
returns text language sql immutable as $$
  select format('select public.admin_reset_platform_admin_pin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, '
                '%L::text)', p_actor, p_key, p_hash, p_user, p_pin, p_reason) $$;
create function pg_temp.rs12(p_actor uuid, p_n int, p_user uuid, p_pin text, p_reason text, p_hn int default null)
returns text language sql immutable as $$
  select pg_temp.rsq(p_actor, pg_temp.k12(p_n), pg_temp.h12(coalesce(p_hn, p_n)), p_user, p_pin, p_reason) $$;

-- one call as service_role (service-role claims, as console-admin); any error → {"raised": sqlstate, "message": …}
create function pg_temp.call12(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;
create function pg_temp.cnt12() returns int[] language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  return array[(select count(*) from public.role_assignments)::int,
               (select count(*) from public.role_assignments where role = 'platform_admin' and revoked_at is null)::int,
               (select count(*) from public.audit_events)::int,
               (select count(*) from public.idempotency_keys)::int,
               (select count(*) from public.profiles)::int,
               (select count(*) from public.auth_pins)::int,
               (select count(*) from auth.sessions)::int];
end $$;
-- {"r": response, "d": deltas}
create function pg_temp.run12(p_sql text) returns jsonb language plpgsql as $$
declare b int[]; a int[]; r jsonb;
begin
  b := pg_temp.cnt12();
  r := pg_temp.call12(p_sql);
  a := pg_temp.cnt12();
  return jsonb_build_object('r', r, 'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4],
                                                           a[5] - b[5], a[6] - b[6], a[7] - b[7]));
end $$;
create temp table t61 (name text primary key, j jsonb);
create function pg_temp.save12(p_name text, p_sql text) returns void language plpgsql as $$
begin
  insert into pg_temp.t61 (name, j) values (p_name, pg_temp.run12(p_sql));
end $$;
create function pg_temp.j12(p_name text) returns jsonb language sql stable as $$
  select j from pg_temp.t61 where name = p_name $$;
create function pg_temp.rr12(p_name text) returns jsonb language sql stable as $$
  select j -> 'r' from pg_temp.t61 where name = p_name $$;

-- active platform admins as sorted persona numbers, '*' = PIN change pending (owner read)
create function pg_temp.act12() returns text language sql stable as $$
  select coalesce(string_agg(right(ra.user_id::text, 2) || case when ap.must_change_pin then '*' else '' end, ','
                             order by right(ra.user_id::text, 2)), '')
    from public.role_assignments ra left join public.auth_pins ap on ap.user_id = ra.user_id
   where ra.role = 'platform_admin' and ra.revoked_at is null $$;
-- the newest platform_admin row of a user (any state), or null
create function pg_temp.paid12(p_user uuid) returns uuid language sql stable as $$
  select ra.id from public.role_assignments ra where ra.user_id = p_user and ra.role = 'platform_admin'
   order by (ra.revoked_at is null) desc, ra.created_at desc, ra.id desc limit 1 $$;
create function pg_temp.row12(p_id uuid) returns text language sql stable as $$
  select coalesce((select format('role=%s center=%s created_by=%s revoked=%s revoked_by=%s', r.role,
                                 coalesce(r.center_id::text, '-'), coalesce(r.created_by::text, '-'),
                                 (r.revoked_at is not null)::text, coalesce(r.revoked_by::text, '-'))
                     from public.role_assignments r where r.id = p_id), '<no row>') $$;
-- everything about a person that an add or remove must not change (owner read)
create function pg_temp.snap12(p_user uuid) returns text language sql stable as $$
  select concat_ws(' | ',
    (select p::text from public.profiles p where p.id = p_user),
    (select a::text from public.auth_pins a where a.user_id = p_user),
    'memberships ' || (select coalesce(string_agg(m::text, ',' order by m.id), '') from public.center_memberships m
                        where m.user_id = p_user),
    'center roles ' || (select coalesce(string_agg(r::text, ',' order by r.id), '') from public.role_assignments r
                         where r.user_id = p_user and r.role <> 'platform_admin'),
    'sessions ' || (select count(*) from auth.sessions s where s.user_id = p_user)) $$;
create temp table t61s (name text primary key, s text);
-- the audit row of (actor, request key n), selected columns, or "<no audit row>"
create function pg_temp.aud12(p_actor uuid, p_n int) returns jsonb language sql stable as $$
  select coalesce((select jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                             'object_type', a.object_type, 'object_id', a.object_id,
                                             'center_id', a.center_id, 'reason', a.reason, 'before', a.before,
                                             'after', a.after, 'request_id', a.request_id)
                     from public.audit_events a where a.actor_id = p_actor and a.request_id = pg_temp.k12(p_n)),
                  '"<no audit row>"'::jsonb) $$;
create function pg_temp.audx12(p_actor uuid, p_action text, p_otype text, p_oid uuid, p_reason text, p_before jsonb,
                               p_after jsonb, p_n int) returns jsonb language sql immutable as $$
  select jsonb_build_object('actor_id', p_actor, 'actor_role', 'platform_admin', 'action', p_action,
                            'object_type', p_otype, 'object_id', p_oid, 'center_id', null::uuid, 'reason', p_reason,
                            'before', p_before, 'after', p_after, 'request_id', pg_temp.k12(p_n)) $$;
-- one statement as an authenticated user with a live session (D-34), back to the owner; error → 'raised <sqlstate>'
create function pg_temp.rd12(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  if not exists (select 1 from auth.sessions s where s.id = pg_temp.sid12(p_user)) then
    insert into auth.sessions (id, user_id) values (pg_temp.sid12(p_user), p_user);
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
                                                             'session_id', pg_temp.sid12(p_user))::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into v;
  exception when others then
    v := 'raised ' || sqlstate;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- AC-2: owner insert of one audit row (undone at once); 'inserted', '23514:<constraint>' or another sqlstate
create function pg_temp.ins12(p_action text, p_reason text) returns text language plpgsql as $$
declare v_con text;
begin
  perform set_config('role', 'none', true);
  begin
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason)
    values (null, 'system', p_action, 'account', '00000000-0000-4000-9061-0000000000ff', null, p_reason);
    raise exception 'e2e-0061-undo';
  exception
    when check_violation then
      get stacked diagnostics v_con = constraint_name;
      return '23514:' || v_con;
    when others then
      if sqlerrm = 'e2e-0061-undo' then
        return 'inserted';
      end if;
      return sqlstate;
  end;
end $$;

-- setup (owner) -----------------------------------------------------------------------------------------------------
insert into public.centers (id, slug, name, location, timezone, is_active)
values (pg_temp.ca12(), 'e2e-pa12-a', 'E2E Plat12 A', null, 'Asia/Kolkata', true);
-- personas 01–08: GoTrue user, profile, auth_pins (not pending)
insert into auth.users (id, instance_id, aud, role, email, phone)
select pg_temp.p12(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'u-12' || lpad(n::text, 2, '0') || '@users.wellnesspass.invalid', ltrim(pg_temp.ph12(n), '+')
  from generate_series(1, 8) n;
insert into public.profiles (id, display_name, phone_e164)
select pg_temp.p12(n), 'E2E Plat12 Person ' || n, pg_temp.ph12(n) from generate_series(1, 8) n;
insert into public.auth_pins (user_id, pin_hash, must_change_pin)
select pg_temp.p12(n), 'x', false from generate_series(1, 8) n;
-- new phones 41–49: GoTrue user only (console-admin creates it before calling the add)
insert into auth.users (id, instance_id, aud, role, email, phone)
select pg_temp.p12(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'u-12' || n || '@users.wellnesspass.invalid', ltrim(pg_temp.ph12(n), '+')
  from generate_series(41, 49) n;
insert into public.role_assignments (id, user_id, role, center_id) values
  (pg_temp.ra12('PA'),    pg_temp.p12(1), 'platform_admin', null),
  (pg_temp.ra12('PAC'),   pg_temp.p12(3), 'platform_admin', null),
  (pg_temp.ra12('PAC@A'), pg_temp.p12(3), 'center_admin',   pg_temp.ca12()),
  (pg_temp.ra12('CA@A'),  pg_temp.p12(5), 'center_admin',   pg_temp.ca12()),
  (pg_temp.ra12('S@A'),   pg_temp.p12(6), 'staff',          pg_temp.ca12()),
  (pg_temp.ra12('CP@A'),  pg_temp.p12(8), 'center_admin',   pg_temp.ca12());
update public.auth_pins set must_change_pin = true where user_id = pg_temp.p12(8);
insert into public.center_memberships (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
                                       consent_confirmed_at, consent_confirmed_by, consent_actor_role,
                                       consent_notice_version, created_by)
values (md5('e2e-pa12-membership-07')::uuid, pg_temp.p12(7), pg_temp.ca12(), pg_temp.ph12(7), 'E2E Plat12 Member',
        'active', null, now(), pg_temp.p12(1), 'system', 'r1-draft', pg_temp.p12(1));
insert into auth.sessions (id, user_id) values (pg_temp.sid12(pg_temp.p12(7)), pg_temp.p12(7));

-- =====================================================================================================================
-- AC-2: audit_reason_required (6) -------------------------------------------------------------------------------------
select is(pg_temp.ins12(x.a, null), '23514:audit_reason_required',
          format('0061 AC-2: owner insert of %s with a null reason → 23514 audit_reason_required', x.a))
  from (values (1, 'role.platform_admin_added'), (2, 'account.platform_admin_created'),
               (3, 'role.platform_admin_removed'), (4, 'account.platform_admin_pin_reset')) as x(i, a)
 order by x.i;
select is((select string_agg(pg_temp.ins12(a, 'E2E reason 12'), ',' order by a)
             from unnest(array['account.platform_admin_created', 'account.platform_admin_pin_reset',
                               'role.platform_admin_added', 'role.platform_admin_removed']) a),
          'inserted,inserted,inserted,inserted',
          '0061 AC-2: the four 12 actions with a reason insert');
select is((select string_agg(pg_temp.ins12(a, null), ',' order by a)
             from unnest(array['center.deactivated', 'center.reactivated', 'role.removed', 'account.pin_reset',
                               'member.paused', 'member.resumed', 'credit.opening_balance', 'credit.voided',
                               'visit.cancelled', 'credit.refunded', 'credit.adjusted']) a),
          rtrim(repeat('23514:audit_reason_required,', 11), ','),
          '0061 AC-2: the 11 earlier actions still need a reason (23514 audit_reason_required each)');

-- =====================================================================================================================
-- AC-8 gate: who may act (no writes; active = PA, PAC) (8 + 12) --------------------------------------------------------
select is(pg_temp.run12(pg_temp.pcq(x.actor)), jsonb_build_object('r', to_jsonb(x.want), 'd', pg_temp.z12()),
          format('0061 AC-8: admin_check_platform_admin_add(%s) → %s, nothing written', x.d, x.want))
  from (values (1, pg_temp.p12(1), 'ok', 'PA'),
               (2, pg_temp.p12(3), 'ok', 'PAC (platform admin who also holds a center role)'),
               (3, pg_temp.p12(5), 'forbidden', 'CA'),
               (4, pg_temp.p12(6), 'forbidden', 'S'),
               (5, pg_temp.p12(7), 'forbidden', 'M'),
               (6, pg_temp.p12(8), 'pin_change_required', 'CP (center admin, PIN change pending)'),
               (7, null::uuid, 'invalid_request', 'null actor'),
               (8, pg_temp.p12(49), 'forbidden', 'a user with no profile and no role')) as x(i, actor, want, d)
 order by x.i;

select is(pg_temp.run12(x.q), jsonb_build_object('r', pg_temp.e12(x.want), 'd', pg_temp.z12()),
          format('0061 AC-8: %s → %s before the claim (not stored, nothing written)', x.d, x.want))
  from (values
    (1,  pg_temp.add12(pg_temp.p12(5), 101, pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('g')), 'forbidden', 'add by CA'),
    (2,  pg_temp.add12(pg_temp.p12(6), 102, pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('g')), 'forbidden', 'add by S'),
    (3,  pg_temp.add12(pg_temp.p12(7), 103, pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('g')), 'forbidden', 'add by M'),
    (4,  pg_temp.add12(pg_temp.p12(8), 104, pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('g')), 'pin_change_required', 'add by CP (pending)'),
    (5,  pg_temp.rm12(pg_temp.p12(5), 105, pg_temp.ra12('PAC'), pg_temp.r12()), 'forbidden', 'remove of PAC by CA'),
    (6,  pg_temp.rm12(pg_temp.p12(6), 106, pg_temp.ra12('PAC'), pg_temp.r12()), 'forbidden', 'remove of PAC by S'),
    (7,  pg_temp.rm12(pg_temp.p12(7), 107, pg_temp.ra12('PAC'), pg_temp.r12()), 'forbidden', 'remove of PAC by M'),
    (8,  pg_temp.rm12(pg_temp.p12(8), 108, pg_temp.ra12('PAC'), pg_temp.r12()), 'pin_change_required', 'remove of PAC by CP (pending)'),
    (9,  pg_temp.rs12(pg_temp.p12(5), 109, pg_temp.p12(3), pg_temp.bh12('g'), pg_temp.r12()), 'forbidden', 'reset of PAC by CA'),
    (10, pg_temp.rs12(pg_temp.p12(6), 110, pg_temp.p12(3), pg_temp.bh12('g'), pg_temp.r12()), 'forbidden', 'reset of PAC by S'),
    (11, pg_temp.rs12(pg_temp.p12(7), 111, pg_temp.p12(3), pg_temp.bh12('g'), pg_temp.r12()), 'forbidden', 'reset of PAC by M'),
    (12, pg_temp.rs12(pg_temp.p12(8), 112, pg_temp.p12(3), pg_temp.bh12('g'), pg_temp.r12()), 'pin_change_required', 'reset of PAC by CP (pending)')
  ) as x(i, q, want, d)
 order by x.i;

-- =====================================================================================================================
-- AC-7 input codes before the claim (actor PA unless named; not stored, nothing written) (39) ------------------------
select is(pg_temp.run12(x.q), jsonb_build_object('r', pg_temp.e12(x.want), 'd', pg_temp.z12()),
          format('0061 AC-7: %s → %s (not stored, nothing written)', x.d, x.want))
  from (values
    -- add
    (1,  pg_temp.addq(null, pg_temp.k12(201), pg_temp.h12(201), pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_request', 'add: null actor'),
    (2,  pg_temp.addq(pg_temp.p12(1), null, pg_temp.h12(202), pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_request', 'add: null request id'),
    (3,  pg_temp.addq(pg_temp.p12(1), pg_temp.k12(203), null, pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_request', 'add: null request hash'),
    (4,  pg_temp.addq(pg_temp.p12(1), pg_temp.k12(204), 'abc', pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_request', 'add: malformed hash ''abc'''),
    (5,  pg_temp.addq(pg_temp.p12(1), pg_temp.k12(205), upper(pg_temp.h12(205)), pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_request', 'add: upper-case hex hash'),
    (6,  pg_temp.add12(pg_temp.p12(1), 206, null, 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: reason null'),
    (7,  pg_temp.add12(pg_temp.p12(1), 207, '', 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: reason empty'),
    (8,  pg_temp.add12(pg_temp.p12(1), 208, '   ', 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: reason whitespace only'),
    (9,  pg_temp.add12(pg_temp.p12(1), 209, 'ab', 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: reason 2 characters'),
    (10, pg_temp.add12(pg_temp.p12(1), 210, '  ab  ', 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: reason 2 characters after trim'),
    (11, pg_temp.add12(pg_temp.p12(1), 211, repeat('r', 201), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: reason 201 characters'),
    (12, pg_temp.add12(pg_temp.p12(5), 212, null, 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('i')), 'forbidden', 'add: CA with a null reason (gate before reason)'),
    (13, pg_temp.add12(pg_temp.p12(1), 213, pg_temp.r12(), 'E2E Plat12 New 46', null, pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_phone', 'add: phone null'),
    (14, pg_temp.add12(pg_temp.p12(1), 214, pg_temp.r12(), 'E2E Plat12 New 46', '+915000001246', pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_phone', 'add: phone +915… (first digit 5)'),
    (15, pg_temp.add12(pg_temp.p12(1), 215, pg_temp.r12(), 'E2E Plat12 New 46', '+91900001246', pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_phone', 'add: phone with 9 digits'),
    (16, pg_temp.add12(pg_temp.p12(1), 216, pg_temp.r12(), 'E2E Plat12 New 46', '+9190000124600', pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_phone', 'add: phone with 11 digits'),
    (17, pg_temp.add12(pg_temp.p12(1), 217, pg_temp.r12(), 'E2E Plat12 New 46', '919000001246', pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_phone', 'add: phone without +'),
    (18, pg_temp.add12(pg_temp.p12(1), 218, pg_temp.r12(), 'E2E Plat12 New 46', ' +919000001246', pg_temp.p12(46), pg_temp.bh12('i')), 'invalid_phone', 'add: phone with a leading space'),
    (19, pg_temp.add12(pg_temp.p12(1), 219, 'ab', 'E2E Plat12 New 46', '+915000001246', pg_temp.p12(46), pg_temp.bh12('i')), 'reason_required', 'add: bad reason and bad phone (reason before phone)'),
    -- remove
    (20, pg_temp.rmq(null, pg_temp.k12(220), pg_temp.h12(220), pg_temp.ra12('PAC'), pg_temp.r12()), 'invalid_request', 'remove: null actor'),
    (21, pg_temp.rmq(pg_temp.p12(1), pg_temp.k12(221), 'abc', pg_temp.ra12('PAC'), pg_temp.r12()), 'invalid_request', 'remove: malformed hash'),
    (22, pg_temp.rm12(pg_temp.p12(1), 222, null, pg_temp.r12()), 'invalid_request', 'remove: null assignment id'),
    (23, pg_temp.rm12(pg_temp.p12(1), 223, pg_temp.ra12('PAC'), null), 'reason_required', 'remove: reason null'),
    (24, pg_temp.rm12(pg_temp.p12(1), 224, pg_temp.ra12('PAC'), 'ab'), 'reason_required', 'remove: reason 2 characters'),
    (25, pg_temp.rm12(pg_temp.p12(1), 225, pg_temp.ra12('PAC'), repeat('r', 201)), 'reason_required', 'remove: reason 201 characters'),
    (26, pg_temp.rm12(pg_temp.p12(1), 226, pg_temp.ra12('PAC'), '   '), 'reason_required', 'remove: reason whitespace only'),
    (27, pg_temp.rm12(pg_temp.p12(5), 227, null, pg_temp.r12()), 'forbidden', 'remove: CA with a null assignment id (gate first)'),
    -- reset (target PAC)
    (28, pg_temp.rsq(null, pg_temp.k12(228), pg_temp.h12(228), pg_temp.p12(3), pg_temp.bh12('i'), pg_temp.r12()), 'invalid_request', 'reset: null actor'),
    (29, pg_temp.rsq(pg_temp.p12(1), null, pg_temp.h12(229), pg_temp.p12(3), pg_temp.bh12('i'), pg_temp.r12()), 'invalid_request', 'reset: null request id'),
    (30, pg_temp.rs12(pg_temp.p12(1), 230, null, pg_temp.bh12('i'), pg_temp.r12()), 'invalid_request', 'reset: null user id'),
    (31, pg_temp.rs12(pg_temp.p12(1), 231, pg_temp.p12(1), pg_temp.bh12('i'), pg_temp.r12()), 'cannot_reset_self', 'reset: own user id (AC-14, decided from the inputs)'),
    (32, pg_temp.rs12(pg_temp.p12(1), 232, pg_temp.p12(1), 'x', 'ab'), 'cannot_reset_self', 'reset: own user id with a bad reason and hash (self before reason)'),
    (33, pg_temp.rs12(pg_temp.p12(1), 233, pg_temp.p12(3), pg_temp.bh12('i'), null), 'reason_required', 'reset: reason null'),
    (34, pg_temp.rs12(pg_temp.p12(1), 234, pg_temp.p12(3), pg_temp.bh12('i'), 'ab'), 'reason_required', 'reset: reason 2 characters'),
    (35, pg_temp.rs12(pg_temp.p12(1), 235, pg_temp.p12(3), pg_temp.bh12('i'), repeat('r', 201)), 'reason_required', 'reset: reason 201 characters'),
    (36, pg_temp.rs12(pg_temp.p12(1), 236, pg_temp.p12(3), null, pg_temp.r12()), 'invalid_request', 'reset: temporary hash null'),
    (37, pg_temp.rs12(pg_temp.p12(1), 237, pg_temp.p12(3), 'x', pg_temp.r12()), 'invalid_request', 'reset: temporary hash ''x'''),
    (38, pg_temp.rs12(pg_temp.p12(1), 238, pg_temp.p12(3), '$2b$08$short', pg_temp.r12()), 'invalid_request', 'reset: temporary hash too short'),
    (39, pg_temp.rs12(pg_temp.p12(1), 239, pg_temp.p12(3), 'x', 'ab'), 'reason_required', 'reset: bad reason and bad hash (reason before hash)')
  ) as x(i, q, want, d)
 order by x.i;

-- AC-7 input codes after the claim, new phone only (stored: one idempotency row, nothing else) (8) --------------------
select is(pg_temp.run12(x.q), jsonb_build_object('r', pg_temp.e12(x.want), 'd', pg_temp.i12()),
          format('0061 AC-7: %s → %s (stored, nothing else written)', x.d, x.want))
  from (values
    (1, pg_temp.add12(pg_temp.p12(1), 241, pg_temp.r12(), 'A', pg_temp.ph12(44), pg_temp.p12(44), pg_temp.bh12('s')), 'invalid_name', 'add new phone: name 1 character'),
    (2, pg_temp.add12(pg_temp.p12(1), 242, pg_temp.r12(), repeat('n', 81), pg_temp.ph12(44), pg_temp.p12(44), pg_temp.bh12('s')), 'invalid_name', 'add new phone: name 81 characters'),
    (3, pg_temp.add12(pg_temp.p12(1), 243, pg_temp.r12(), '   ', pg_temp.ph12(44), pg_temp.p12(44), pg_temp.bh12('s')), 'invalid_name', 'add new phone: name whitespace only'),
    (4, pg_temp.add12(pg_temp.p12(1), 244, pg_temp.r12(), null, pg_temp.ph12(44), pg_temp.p12(44), pg_temp.bh12('s')), 'invalid_name', 'add new phone: name null'),
    (5, pg_temp.add12(pg_temp.p12(1), 245, pg_temp.r12(), 'E2E Plat12 New 45', pg_temp.ph12(45), null, pg_temp.bh12('s')), 'invalid_request', 'add new phone: no new user id'),
    (6, pg_temp.add12(pg_temp.p12(1), 246, pg_temp.r12(), 'E2E Plat12 New 45', pg_temp.ph12(45), pg_temp.p12(45), 'x'), 'invalid_request', 'add new phone: temporary hash ''x'''),
    (7, pg_temp.add12(pg_temp.p12(1), 247, pg_temp.r12(), 'E2E Plat12 New 45', pg_temp.ph12(45), pg_temp.p12(45), null), 'invalid_request', 'add new phone: temporary hash null')
  ) as x(i, q, want, d)
 order by x.i;
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 241, pg_temp.r12(), 'A', pg_temp.ph12(44), pg_temp.p12(44), pg_temp.bh12('s'))),
          jsonb_build_object('r', pg_temp.e12('invalid_name'), 'd', pg_temp.z12()),
          '0061 AC-7/AC-17: replay of the stored invalid_name (same key, same hash) → the stored reply, nothing written');

-- =====================================================================================================================
-- AC-3: PA adds new phone N1 (41); name 80 characters, reason '  E2E  ' (3 after trim) (7) ----------------------------
select pg_temp.save12('ac3', pg_temp.add12(pg_temp.p12(1), 301, '  E2E  ', 'E2E Plat12 New ' || repeat('n', 65),
                                           pg_temp.ph12(41), pg_temp.p12(41), pg_temp.bh12('n1')));
select is(pg_temp.rr12('ac3'),
          jsonb_build_object('ok', true, 'userId', pg_temp.p12(41), 'assignmentId', pg_temp.paid12(pg_temp.p12(41)),
                             'existingAccount', false),
          '0061 AC-3: add new phone → {ok, userId, assignmentId, existingAccount:false}');
select is(pg_temp.j12('ac3') -> 'd', '[1,1,1,1,1,1,0]'::jsonb,
          '0061 AC-3: … writes one role row, one profile, one auth_pins row, one audit row, one idempotency row');
select is((select format('%s|%s', p.display_name, p.phone_e164) from public.profiles p where p.id = pg_temp.p12(41)),
          'E2E Plat12 New ' || repeat('n', 65) || '|' || pg_temp.ph12(41),
          '0061 AC-3: … profile with the typed name (80 characters accepted) and the phone');
select is((select format('hash=%s must_change=%s failed=%s locked=%s', (a.pin_hash = pg_temp.bh12('n1'))::text, a.must_change_pin::text,
                         a.failed_attempts, coalesce(a.locked_until::text, '-'))
             from public.auth_pins a where a.user_id = pg_temp.p12(41)),
          'hash=true must_change=true failed=0 locked=-',
          '0061 AC-3: … auth_pins holds the temporary hash with must_change_pin');
select is(pg_temp.row12(pg_temp.paid12(pg_temp.p12(41))),
          format('role=platform_admin center=- created_by=%s revoked=false revoked_by=-', pg_temp.p12(1)),
          '0061 AC-3: … one active platform_admin row, center null, created_by = the actor');
select is(pg_temp.aud12(pg_temp.p12(1), 301),
          pg_temp.audx12(pg_temp.p12(1), 'account.platform_admin_created', 'account', pg_temp.p12(41), '  E2E  ', null,
                         jsonb_build_object('user_id', pg_temp.p12(41), 'role', 'platform_admin', 'center_id', null,
                                            'must_change_pin', true), 301),
          '0061 AC-3: … exactly the spec audit row account.platform_admin_created (actor_role platform_admin, center null, reason, after)');
select is(pg_temp.act12(), '01,03,41*', '0061 AC-3: active platform admins = PA, PAC, N1 (pending)');

-- AC-6: cap 3, the pending N1 counts (7) ------------------------------------------------------------------------------
select is(pg_temp.run12(pg_temp.pcq(pg_temp.p12(1))), jsonb_build_object('r', to_jsonb('platform_admin_cap'::text), 'd', pg_temp.z12()),
          '0061 AC-6: pre-check by PA with 3 active (one pending) → platform_admin_cap');
select is(pg_temp.run12(pg_temp.pcq(pg_temp.p12(3))), jsonb_build_object('r', to_jsonb('platform_admin_cap'::text), 'd', pg_temp.z12()),
          '0061 AC-6: pre-check by PAC with 3 active → platform_admin_cap');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 302, pg_temp.r12(), 'E2E Plat12 New 42', pg_temp.ph12(42), pg_temp.p12(42), pg_temp.bh12('n2'))),
          jsonb_build_object('r', pg_temp.e12('platform_admin_cap'), 'd', pg_temp.i12()),
          '0061 AC-6: add of new phone N2 at the cap → platform_admin_cap, stored, no profile / role / audit row');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 303, pg_temp.r12(), null, pg_temp.ph12(6), null, null)),
          jsonb_build_object('r', pg_temp.e12('platform_admin_cap'), 'd', pg_temp.i12()),
          '0061 AC-6: add of existing S at the cap → platform_admin_cap, stored');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 304, pg_temp.r12(), null, pg_temp.ph12(3), null, null)),
          jsonb_build_object('r', pg_temp.e12('platform_admin_cap'), 'd', pg_temp.i12()),
          '0061 AC-6: add of PAC''s phone at the cap → platform_admin_cap (cap decided before already_platform_admin), stored');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 302, pg_temp.r12(), 'E2E Plat12 New 42', pg_temp.ph12(42), pg_temp.p12(42), pg_temp.bh12('n2'))),
          jsonb_build_object('r', pg_temp.e12('platform_admin_cap'), 'd', pg_temp.z12()),
          '0061 AC-6/AC-17: replay of the stored platform_admin_cap → the stored reply, nothing written');
select is(pg_temp.act12(), '01,03,41*', '0061 AC-6: never 4 active: still PA, PAC, N1');

-- AC-9: PA removes N1 (a pending platform admin) (5) ------------------------------------------------------------------
select pg_temp.save12('rm_n1', pg_temp.rm12(pg_temp.p12(1), 401, pg_temp.paid12(pg_temp.p12(41)), 'E2E reason 12 remove'));
select is(pg_temp.rr12('rm_n1'),
          jsonb_build_object('ok', true, 'assignmentId', pg_temp.paid12(pg_temp.p12(41)), 'userId', pg_temp.p12(41)),
          '0061 AC-9: remove N1 → {ok, assignmentId, userId}');
select is(pg_temp.j12('rm_n1') -> 'd', '[0,-1,1,1,0,0,0]'::jsonb,
          '0061 AC-9: … one fewer active platform admin, one audit row, one idempotency row, no row deleted');
select is(pg_temp.row12(pg_temp.paid12(pg_temp.p12(41))),
          format('role=platform_admin center=- created_by=%s revoked=true revoked_by=%s', pg_temp.p12(1), pg_temp.p12(1)),
          '0061 AC-9: … the row is kept with revoked_at and revoked_by = the actor');
select is(pg_temp.aud12(pg_temp.p12(1), 401),
          pg_temp.audx12(pg_temp.p12(1), 'role.platform_admin_removed', 'role_assignment', pg_temp.paid12(pg_temp.p12(41)),
                         'E2E reason 12 remove',
                         jsonb_build_object('user_id', pg_temp.p12(41), 'role', 'platform_admin', 'center_id', null,
                                            'revoked', false),
                         '{"revoked": true}'::jsonb, 401),
          '0061 AC-9: … exactly the spec audit row role.platform_admin_removed (before / after)');
select is(pg_temp.act12(), '01,03', '0061 AC-9: active platform admins = PA, PAC');

-- AC-4 + AC-6 (revoked rows do not count) + AC-8 (PAC acts as platform admin): PAC adds existing member M (6) --------
insert into pg_temp.t61s (name, s) values ('m_before', pg_temp.snap12(pg_temp.p12(7)));
select pg_temp.save12('add_m', pg_temp.add12(pg_temp.p12(3), 305, repeat('r', 200), 'x', pg_temp.ph12(7), null, null));
select is(pg_temp.rr12('add_m'),
          jsonb_build_object('ok', true, 'userId', pg_temp.p12(7), 'assignmentId', pg_temp.paid12(pg_temp.p12(7)),
                             'existingAccount', true),
          '0061 AC-4: add existing M (2 active + 1 revoked: revoked rows do not count) → {ok, existingAccount:true}');
select is(pg_temp.j12('add_m') -> 'd', '[1,1,1,1,0,0,0]'::jsonb,
          '0061 AC-4: … one role row, one audit row, one idempotency row; no profile or auth_pins row');
select is(pg_temp.snap12(pg_temp.p12(7)), (select s from pg_temp.t61s where name = 'm_before'),
          '0061 AC-4: … M''s profile (typed name ''x'' ignored), auth_pins (hash, flag, counters), membership, center roles and sessions unchanged');
select is(pg_temp.row12(pg_temp.paid12(pg_temp.p12(7))),
          format('role=platform_admin center=- created_by=%s revoked=false revoked_by=-', pg_temp.p12(3)),
          '0061 AC-4: … one active platform_admin row, created_by = PAC');
select is(pg_temp.aud12(pg_temp.p12(3), 305),
          pg_temp.audx12(pg_temp.p12(3), 'role.platform_admin_added', 'role_assignment', pg_temp.paid12(pg_temp.p12(7)),
                         repeat('r', 200), null,
                         jsonb_build_object('user_id', pg_temp.p12(7), 'role', 'platform_admin', 'center_id', null,
                                            'existing_account', true), 305),
          '0061 AC-4/AC-8: … exactly the spec audit row role.platform_admin_added; PAC (also a center admin) acts as platform_admin; reason 200 characters accepted');
select is(pg_temp.act12(), '01,03,07', '0061 AC-4: active platform admins = PA, PAC, M');

-- AC-9: PA removes M; M's access ends at once, nothing else of M changes (5) ------------------------------------------
select is(pg_temp.rd12(pg_temp.p12(7), 'select private.is_platform_admin()::text'), 'true',
          '0061 AC-9: before: M (live session) is_platform_admin() → true');
insert into pg_temp.t61s (name, s) values ('m_before_rm', pg_temp.snap12(pg_temp.p12(7)));
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 402, pg_temp.paid12(pg_temp.p12(7)), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'assignmentId', pg_temp.paid12(pg_temp.p12(7)), 'userId', pg_temp.p12(7)),
                             'd', '[0,-1,1,1,0,0,0]'::jsonb),
          '0061 AC-9: remove M → ok; one audit row, one idempotency row');
select is(pg_temp.rd12(pg_temp.p12(7), 'select private.is_platform_admin()::text'), 'false',
          '0061 AC-9: after: M''s next request is_platform_admin() → false (D-20, same session)');
select is(pg_temp.snap12(pg_temp.p12(7)), (select s from pg_temp.t61s where name = 'm_before_rm'),
          '0061 AC-9: … M''s sessions, PIN, membership and center roles unchanged');
select is(pg_temp.act12(), '01,03', '0061 AC-9: active platform admins = PA, PAC');

-- AC-5: already a platform admin (3) ----------------------------------------------------------------------------------
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 306, pg_temp.r12(), null, pg_temp.ph12(3), null, null)),
          jsonb_build_object('r', pg_temp.e12('already_platform_admin'), 'd', pg_temp.i12()),
          '0061 AC-5: PA adds PAC''s phone → already_platform_admin, stored, nothing else written');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 307, pg_temp.r12(), null, pg_temp.ph12(1), null, null)),
          jsonb_build_object('r', pg_temp.e12('already_platform_admin'), 'd', pg_temp.i12()),
          '0061 AC-5: PA adds its own phone → already_platform_admin, stored');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 306, pg_temp.r12(), null, pg_temp.ph12(3), null, null)),
          jsonb_build_object('r', pg_temp.e12('already_platform_admin'), 'd', pg_temp.z12()),
          '0061 AC-5/AC-17: replay → the stored already_platform_admin, nothing written');

-- AC-4: existing staff S and center admin CA, then removed again; AC-7: new phone N3 with a 2-character name (10) -----
insert into pg_temp.t61s (name, s) values ('s_before', pg_temp.snap12(pg_temp.p12(6)));
select pg_temp.save12('add_s', pg_temp.add12(pg_temp.p12(1), 308, pg_temp.r12(), 'E2E Plat12 Other Name', pg_temp.ph12(6), pg_temp.p12(46), pg_temp.bh12('s6')));
select is(pg_temp.j12('add_s'),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(6), 'assignmentId', pg_temp.paid12(pg_temp.p12(6)), 'existingAccount', true),
                             'd', '[1,1,1,1,0,0,0]'::jsonb),
          '0061 AC-4: add existing S (typed name, new user id and hash ignored) → ok, existingAccount:true');
select is(pg_temp.snap12(pg_temp.p12(6)), (select s from pg_temp.t61s where name = 's_before'),
          '0061 AC-4: … S''s profile, auth_pins and staff role at A unchanged');
select is(pg_temp.aud12(pg_temp.p12(1), 308),
          pg_temp.audx12(pg_temp.p12(1), 'role.platform_admin_added', 'role_assignment', pg_temp.paid12(pg_temp.p12(6)),
                         pg_temp.r12(), null,
                         jsonb_build_object('user_id', pg_temp.p12(6), 'role', 'platform_admin', 'center_id', null,
                                            'existing_account', true), 308),
          '0061 AC-4: … exactly the spec audit row role.platform_admin_added');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 403, pg_temp.paid12(pg_temp.p12(6)), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'assignmentId', pg_temp.paid12(pg_temp.p12(6)), 'userId', pg_temp.p12(6)),
                             'd', '[0,-1,1,1,0,0,0]'::jsonb),
          '0061 AC-9: remove S''s platform_admin row → ok (S stays staff at A)');
insert into pg_temp.t61s (name, s) values ('ca_before', pg_temp.snap12(pg_temp.p12(5)));
select pg_temp.save12('add_ca', pg_temp.add12(pg_temp.p12(1), 309, pg_temp.r12(), null, pg_temp.ph12(5), null, null));
select is(pg_temp.j12('add_ca'),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(5), 'assignmentId', pg_temp.paid12(pg_temp.p12(5)), 'existingAccount', true),
                             'd', '[1,1,1,1,0,0,0]'::jsonb),
          '0061 AC-4: add existing CA → ok, existingAccount:true');
select is(pg_temp.snap12(pg_temp.p12(5)), (select s from pg_temp.t61s where name = 'ca_before'),
          '0061 AC-4: … CA''s profile, auth_pins and center admin role at A unchanged');
select is(pg_temp.aud12(pg_temp.p12(1), 309) -> 'action', '"role.platform_admin_added"'::jsonb,
          '0061 AC-4: … audit action role.platform_admin_added');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 404, pg_temp.paid12(pg_temp.p12(5)), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'assignmentId', pg_temp.paid12(pg_temp.p12(5)), 'userId', pg_temp.p12(5)),
                             'd', '[0,-1,1,1,0,0,0]'::jsonb),
          '0061 AC-9: remove CA''s platform_admin row → ok (CA stays center admin at A)');
select pg_temp.save12('add_n3', pg_temp.add12(pg_temp.p12(1), 310, pg_temp.r12(), ' Ab ', pg_temp.ph12(43), pg_temp.p12(43), pg_temp.bh12('n3')));
select is(pg_temp.j12('add_n3'),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(43), 'assignmentId', pg_temp.paid12(pg_temp.p12(43)), 'existingAccount', false),
                             'd', '[1,1,1,1,1,1,0]'::jsonb),
          '0061 AC-7: add new phone N3 with name '' Ab '' (2 characters after trim) → ok');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 405, pg_temp.paid12(pg_temp.p12(43)), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'assignmentId', pg_temp.paid12(pg_temp.p12(43)), 'userId', pg_temp.p12(43)),
                             'd', '[0,-1,1,1,0,0,0]'::jsonb),
          '0061 AC-9: remove N3 → ok');

-- AC-10: remove refusals after the claim (stored) (7) -----------------------------------------------------------------
select is(pg_temp.run12(x.q), jsonb_build_object('r', pg_temp.e12(x.want), 'd', pg_temp.i12()),
          format('0061 AC-10: %s → %s (stored, nothing else written)', x.d, x.want))
  from (values
    (1, pg_temp.rm12(pg_temp.p12(1), 411, pg_temp.ra12('PA'), pg_temp.r12()), 'cannot_remove_self', 'PA removes its own platform_admin row'),
    (2, pg_temp.rm12(pg_temp.p12(1), 412, pg_temp.ra12('S@A'), pg_temp.r12()), 'not_found', 'remove of a staff row'),
    (3, pg_temp.rm12(pg_temp.p12(1), 413, pg_temp.ra12('CA@A'), pg_temp.r12()), 'not_found', 'remove of a center_admin row'),
    (4, pg_temp.rm12(pg_temp.p12(1), 414, '00000000-0000-4000-9061-00000000dead'::uuid, pg_temp.r12()), 'not_found', 'remove of an unknown id'),
    (5, pg_temp.rm12(pg_temp.p12(1), 415, pg_temp.paid12(pg_temp.p12(41)), pg_temp.r12()), 'already_removed', 'remove of N1''s revoked platform_admin row')
  ) as x(i, q, want, d)
 order by x.i;
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 411, pg_temp.ra12('PA'), pg_temp.r12())),
          jsonb_build_object('r', pg_temp.e12('cannot_remove_self'), 'd', pg_temp.z12()),
          '0061 AC-10/AC-17: replay of the stored cannot_remove_self → the stored reply, nothing written');
select is(pg_temp.act12(), '01,03', '0061 AC-10: active platform admins still PA, PAC');

-- =====================================================================================================================
-- AC-13: reset PA3 (locked; then pending + locked; then plain) (12) ----------------------------------------------------
insert into public.role_assignments (id, user_id, role, center_id) values (pg_temp.ra12('PA3'), pg_temp.p12(4), 'platform_admin', null);
update public.auth_pins set failed_attempts = 4, locked_until = now() + interval '10 minutes' where user_id = pg_temp.p12(4);
insert into auth.sessions (id, user_id) values (md5('e2e-pa12-pa3-s1')::uuid, pg_temp.p12(4)), (md5('e2e-pa12-pa3-s2')::uuid, pg_temp.p12(4));
select is(pg_temp.act12(), '01,03,04', '0061 AC-13 setup: active platform admins = PA, PAC, PA3 (locked out, 2 sessions)');

select is(pg_temp.run12(pg_temp.rs12(pg_temp.p12(1), 501, pg_temp.p12(4), pg_temp.bh12('r1'), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(4)), 'd', '[0,0,1,1,0,0,-2]'::jsonb),
          '0061 AC-13: PA resets PA3 → {ok, userId}; one audit row, one idempotency row, PA3''s 2 sessions deleted');
select is((select format('hash=%s must_change=%s failed=%s locked=%s', (a.pin_hash = pg_temp.bh12('r1'))::text, a.must_change_pin::text,
                         a.failed_attempts, coalesce(a.locked_until::text, '-'))
             from public.auth_pins a where a.user_id = pg_temp.p12(4)),
          'hash=true must_change=true failed=0 locked=-',
          '0061 AC-13: … auth_pins = the new temporary hash, must_change_pin, failed_attempts 0, locked_until null');
select is((select count(*)::int from auth.sessions s where s.user_id = pg_temp.p12(4)), 0,
          '0061 AC-13: … every auth.sessions row of PA3 deleted (D-33/D-34)');
select is(pg_temp.aud12(pg_temp.p12(1), 501),
          pg_temp.audx12(pg_temp.p12(1), 'account.platform_admin_pin_reset', 'account', pg_temp.p12(4), pg_temp.r12(),
                         '{"must_change_pin": false, "locked": true}'::jsonb,
                         '{"must_change_pin": true, "locked": false}'::jsonb, 501),
          '0061 AC-13: … exactly the spec audit row account.platform_admin_pin_reset (before locked, not pending)');

update public.auth_pins set locked_until = now() + interval '10 minutes' where user_id = pg_temp.p12(4);
select is(pg_temp.run12(pg_temp.rs12(pg_temp.p12(3), 502, pg_temp.p12(4), pg_temp.bh12('r2'), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(4)), 'd', '[0,0,1,1,0,0,0]'::jsonb),
          '0061 AC-13: PAC resets PA3 again while PA3 is pending and locked → ok');
select is(pg_temp.aud12(pg_temp.p12(3), 502),
          pg_temp.audx12(pg_temp.p12(3), 'account.platform_admin_pin_reset', 'account', pg_temp.p12(4), pg_temp.r12(),
                         '{"must_change_pin": true, "locked": true}'::jsonb,
                         '{"must_change_pin": true, "locked": false}'::jsonb, 502),
          '0061 AC-13: … audit before {must_change_pin:true, locked:true}');

update public.auth_pins set must_change_pin = false, locked_until = null where user_id = pg_temp.p12(4);
select is(pg_temp.run12(pg_temp.rs12(pg_temp.p12(1), 503, pg_temp.p12(4), pg_temp.bh12('r3'), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(4)), 'd', '[0,0,1,1,0,0,0]'::jsonb),
          '0061 AC-13: PA resets PA3 (neither pending nor locked) → ok');
select is(pg_temp.aud12(pg_temp.p12(1), 503) -> 'before', '{"must_change_pin": false, "locked": false}'::jsonb,
          '0061 AC-13: … audit before {must_change_pin:false, locked:false}');

-- AC-14: reset refusals after the claim (stored) (5) --------------------------------------------------------------------
select is(pg_temp.run12(x.q), jsonb_build_object('r', pg_temp.e12('not_found'), 'd', pg_temp.i12()),
          format('0061 AC-14: reset of %s → not_found (stored, nothing else written)', x.d))
  from (values
    (1, pg_temp.rs12(pg_temp.p12(1), 511, pg_temp.p12(6), pg_temp.bh12('x'), pg_temp.r12()), 'S (staff)'),
    (2, pg_temp.rs12(pg_temp.p12(1), 512, pg_temp.p12(7), pg_temp.bh12('x'), pg_temp.r12()), 'M (member; removed platform admin)'),
    (3, pg_temp.rs12(pg_temp.p12(1), 513, pg_temp.p12(41), pg_temp.bh12('x'), pg_temp.r12()), 'N1 (removed platform admin)'),
    (4, pg_temp.rs12(pg_temp.p12(1), 514, pg_temp.p12(5), pg_temp.bh12('x'), pg_temp.r12()), 'CA (center admin)'),
    (5, pg_temp.rs12(pg_temp.p12(1), 515, '00000000-0000-4000-9061-00000000beef'::uuid, pg_temp.bh12('x'), pg_temp.r12()), 'an unknown user id')
  ) as x(i, q, d)
 order by x.i;

-- AC-8: a pending platform admin (PA3, after the last reset) counts and may not act (6) ------------------------------
select is(pg_temp.act12(), '01,03,04*', '0061 AC-8: active platform admins = PA, PAC, PA3 (pending)');
select is(pg_temp.run12(pg_temp.pcq(pg_temp.p12(1))), jsonb_build_object('r', to_jsonb('platform_admin_cap'::text), 'd', pg_temp.z12()),
          '0061 AC-6: pre-check by PA with PA3 pending → platform_admin_cap (pending admins count)');
select is(pg_temp.run12(pg_temp.pcq(pg_temp.p12(4))), jsonb_build_object('r', to_jsonb('pin_change_required'::text), 'd', pg_temp.z12()),
          '0061 AC-8: pre-check by PA3 (pending) → pin_change_required');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(4), 521, pg_temp.r12(), 'E2E Plat12 New 46', pg_temp.ph12(46), pg_temp.p12(46), pg_temp.bh12('p'))),
          jsonb_build_object('r', pg_temp.e12('pin_change_required'), 'd', pg_temp.z12()),
          '0061 AC-8: add by PA3 (pending) → pin_change_required, not stored');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(4), 522, pg_temp.ra12('PAC'), pg_temp.r12())),
          jsonb_build_object('r', pg_temp.e12('pin_change_required'), 'd', pg_temp.z12()),
          '0061 AC-8: remove of PAC by PA3 (pending) → pin_change_required, not stored');
select is(pg_temp.run12(pg_temp.rs12(pg_temp.p12(4), 523, pg_temp.p12(3), pg_temp.bh12('p'), pg_temp.r12())),
          jsonb_build_object('r', pg_temp.e12('pin_change_required'), 'd', pg_temp.z12()),
          '0061 AC-8: reset of PAC by PA3 (pending) → pin_change_required, not stored');

-- =====================================================================================================================
-- AC-11 (sequential half): PA removes PA2, then PA2's remove of PA is refused (5) ------------------------------------
update public.role_assignments set revoked_at = now() where id = pg_temp.ra12('PA3');
insert into public.role_assignments (id, user_id, role, center_id) values (pg_temp.ra12('PA2'), pg_temp.p12(2), 'platform_admin', null);
select is(pg_temp.act12(), '01,02,03', '0061 AC-11 setup: active platform admins = PA, PA2, PAC');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 421, pg_temp.ra12('PA2'), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'assignmentId', pg_temp.ra12('PA2'), 'userId', pg_temp.p12(2)),
                             'd', '[0,-1,1,1,0,0,0]'::jsonb),
          '0061 AC-11: PA removes PA2 → ok');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(2), 701, pg_temp.ra12('PA'), pg_temp.r12())),
          jsonb_build_object('r', pg_temp.e12('forbidden'), 'd', pg_temp.z12()),
          '0061 AC-11: then PA2 removes PA → forbidden (PA2 no longer a platform admin), nothing written');
select is(pg_temp.act12(), '01,03', '0061 AC-11: PA still active (active = PA, PAC)');
select ok((select count(*) from public.role_assignments where role = 'platform_admin' and revoked_at is null) >= 1,
          '0061 AC-11 / intent metric 3: at least one active platform admin after every case of this file');

-- =====================================================================================================================
-- AC-17: replays, conflicts, idempotency action names (7) -------------------------------------------------------------
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 301, '  E2E  ', 'E2E Plat12 New ' || repeat('n', 65), pg_temp.ph12(41), pg_temp.p12(41), pg_temp.bh12('n1'))),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(41), 'assignmentId', pg_temp.paid12(pg_temp.p12(41)),
                                                     'existingAccount', false), 'd', pg_temp.z12()),
          '0061 AC-17: add replay (same key, same hash) → the stored ok reply, no second profile / role / audit row');
select is(pg_temp.run12(pg_temp.add12(pg_temp.p12(1), 301, '  E2E  ', 'E2E Plat12 New ' || repeat('n', 65), pg_temp.ph12(41), pg_temp.p12(41), pg_temp.bh12('n1'), 9301)),
          jsonb_build_object('r', pg_temp.e12('idempotency_conflict'), 'd', pg_temp.z12()),
          '0061 AC-17: add with the same key and another hash → idempotency_conflict, nothing written');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 401, pg_temp.paid12(pg_temp.p12(41)), 'E2E reason 12 remove')),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'assignmentId', pg_temp.paid12(pg_temp.p12(41)), 'userId', pg_temp.p12(41)),
                             'd', pg_temp.z12()),
          '0061 AC-17: remove replay → the stored ok reply, nothing written');
select is(pg_temp.run12(pg_temp.rm12(pg_temp.p12(1), 401, pg_temp.paid12(pg_temp.p12(41)), 'E2E reason 12 remove', 9401)),
          jsonb_build_object('r', pg_temp.e12('idempotency_conflict'), 'd', pg_temp.z12()),
          '0061 AC-17: remove with the same key and another hash → idempotency_conflict');
select is(pg_temp.run12(pg_temp.rs12(pg_temp.p12(1), 501, pg_temp.p12(4), pg_temp.bh12('r1'), pg_temp.r12())),
          jsonb_build_object('r', jsonb_build_object('ok', true, 'userId', pg_temp.p12(4)), 'd', pg_temp.z12()),
          '0061 AC-17: reset replay → the stored ok reply, no second reset (PA3 keeps the third hash)');
select is(pg_temp.run12(pg_temp.rs12(pg_temp.p12(1), 501, pg_temp.p12(4), pg_temp.bh12('r1'), pg_temp.r12(), 9501)),
          jsonb_build_object('r', pg_temp.e12('idempotency_conflict'), 'd', pg_temp.z12()),
          '0061 AC-17: reset with the same key and another hash → idempotency_conflict');
select is((select string_agg(format('%s=%s', k.n, i.action), ',' order by k.n)
             from (values (301), (302), (401), (411), (501), (511)) k(n)
             left join public.idempotency_keys i on i.actor_id = pg_temp.p12(1) and i.key = pg_temp.k12(k.n)),
          '301=platform_admin.add,302=platform_admin.add,401=platform_admin.remove,411=platform_admin.remove,501=platform_admin.reset_pin,511=platform_admin.reset_pin',
          '0061 AC-17: idempotency action names platform_admin.add / .remove / .reset_pin (accepted and stored refusals)');

-- =====================================================================================================================
-- AC-12 / AC-15: the 02 paths still refuse platform_admin (green on arrival) (6) ---------------------------------------
select is(pg_temp.call12(format('select public.admin_remove_role(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                                pg_temp.p12(1), pg_temp.k12(801), pg_temp.h12(801), pg_temp.ra12('PAC'), pg_temp.r12())),
          pg_temp.e12('forbidden'),
          '0061 AC-12: 02 admin_remove_role on a platform_admin row → forbidden (unchanged)');
select is(pg_temp.call12(format('select to_jsonb(public.admin_check_assign(%L::uuid, %L::uuid, %L::public.staff_role))',
                                pg_temp.p12(1), pg_temp.ca12(), 'platform_admin')),
          to_jsonb('invalid_role'::text),
          '0061 AC-12: 02 admin_check_assign with platform_admin → invalid_role (unchanged)');
select is(pg_temp.call12(format('select public.admin_create_or_attach(%L::uuid, %L::uuid, %L::text, %L::uuid, '
                                '%L::public.staff_role, %L::text, %L::text, %L::uuid, %L::text)',
                                pg_temp.p12(1), pg_temp.k12(802), pg_temp.h12(802), pg_temp.ca12(), 'platform_admin',
                                pg_temp.ph12(47), 'E2E Plat12 New 47', pg_temp.p12(47), pg_temp.bh12('c'))),
          pg_temp.e12('invalid_role'),
          '0061 AC-12: 02 admin_create_or_attach with platform_admin → invalid_role (unchanged)');
select is(pg_temp.call12(format('select public.admin_reset_pin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                                pg_temp.p12(1), pg_temp.k12(803), pg_temp.h12(803), pg_temp.ca12(), pg_temp.p12(3),
                                pg_temp.bh12('c'), pg_temp.r12())),
          pg_temp.e12('forbidden'),
          '0061 AC-15: 02 admin_reset_pin of a platform admin (PAC, also center admin at A) → forbidden (unchanged)');
select is(pg_temp.call12(format('select public.admin_reset_pin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                                pg_temp.p12(1), pg_temp.k12(804), pg_temp.h12(804), pg_temp.ca12(), pg_temp.p12(1),
                                pg_temp.bh12('c'), pg_temp.r12())),
          pg_temp.e12('forbidden'),
          '0061 AC-15: 02 admin_reset_pin of one''s own PIN → forbidden (unchanged)');
select is(pg_temp.rd12(pg_temp.p12(1), format('select private.can_reset_pin(%L::uuid, %L::uuid)::text', pg_temp.p12(3), pg_temp.ca12())),
          'false',
          '0061 AC-15: can_reset_pin as PA (live session) for PAC at A → false (unchanged)');

-- =====================================================================================================================
-- D-23: the 12 audit rows (3) -----------------------------------------------------------------------------------------
create temp table t61a as
select a.* from public.audit_events a
 where a.action in ('role.platform_admin_added', 'account.platform_admin_created', 'role.platform_admin_removed',
                    'account.platform_admin_pin_reset');
select is((select format('n=%s reason=%s center_null=%s actor_role_pa=%s', count(*), count(reason), count(*) filter (where center_id is null),
                         count(*) filter (where actor_role = 'platform_admin'))
             from pg_temp.t61a),
          'n=14 reason=14 center_null=14 actor_role_pa=14',
          '0061 D-23 / intent metric 2: 14 new audit rows (5 adds, 6 removes, 3 resets), each with a reason, center_id null, actor_role platform_admin');
select is((select count(*)::int from pg_temp.t61a a
            where to_jsonb(a)::text ~ '(\+91[6-9][0-9]{9}|9000001[2-9][0-9]|E2E Plat12|\$2[aby]\$|E2EtestOnly)'),
          0,
          '0061 D-23: no new audit row holds a phone (any form), a display name or a PIN hash');
select is((select string_agg(x.shape, ' ; ' order by x.shape collate "C")
             from (select distinct format('%s before=%s after=%s', a.action,
                                          coalesce((select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(a.before) k), '-'),
                                          coalesce((select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(a.after) k), '-')) as shape
                     from pg_temp.t61a a) x),
          'account.platform_admin_created before=- after=center_id,must_change_pin,role,user_id ; '
          || 'account.platform_admin_pin_reset before=locked,must_change_pin after=locked,must_change_pin ; '
          || 'role.platform_admin_added before=- after=center_id,existing_account,role,user_id ; '
          || 'role.platform_admin_removed before=center_id,revoked,role,user_id after=revoked',
          '0061 D-23: before / after keys of the four actions are exactly the spec''s');

-- AC-20 (RLS half): Platform scope rows (2) ---------------------------------------------------------------------------
select is(pg_temp.rd12(pg_temp.p12(5), $q$ select count(*)::text from public.console_audit_events
                                          where action in ('role.platform_admin_added', 'account.platform_admin_created',
                                                           'role.platform_admin_removed', 'account.platform_admin_pin_reset') $q$),
          '0',
          '0061 AC-20: as CA (live session) console_audit_events shows none of the four 12 actions (center_id null)');
select is(pg_temp.rd12(pg_temp.p12(1), $q$ select format('n=%s null=%s role=%s', count(*), count(*) filter (where center_id is null),
                                                   count(*) filter (where category = 'role'))
                                            from public.console_audit_events
                                           where action in ('role.platform_admin_added', 'account.platform_admin_created',
                                                            'role.platform_admin_removed', 'account.platform_admin_pin_reset') $q$),
          'n=14 null=14 role=14',
          '0061 AC-20: as PA (live session) console_audit_events shows all 14, center_id null, category role');

select * from finish();
rollback;
