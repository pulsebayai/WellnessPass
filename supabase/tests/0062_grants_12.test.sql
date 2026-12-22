-- 12 step S2 (12-M1 20261223000001_platform_admins; AC-1, AC-2 catalog half; D-69 proposed).
-- Spec: "Data model changes" (exact migration text), "Grants summary after 12-M1", Test strategy §3 (0062 row);
-- plan.md S2 "tests first" + architect review I-1 / N-2 (T-1): the 12 objects are pinned BY NAME only; no absolute
-- catalog counts and no copied exact sets except the two the spec names (the anon definer set {tv_board, tv_center,
-- tv_settings} and the 15-action audit_reason_required list). "Nothing else changed" is proven by
-- supabase/tests/migrations/12_down.test.sh (catalog diff against the derived base), not here.
--   AC-1 per function (five): exactly one overload of that name in its schema; language, volatility, SECURITY DEFINER,
--     proconfig exactly {search_path=""}, return type, argument names (console-admin calls them by name over RPC);
--     EXECUTE = service_role only (none for PUBLIC, anon, authenticated).
--   AC-1 helper: private.platform_admin_actor_live(uuid) is not executable by authenticated (by name; the exact
--     authenticated private set stays pinned in 0055 only).
--   AC-1 anon: public definers with anon EXECUTE = exactly {tv_board(text), tv_center(text), tv_settings()}.
--   AC-2 catalog: audit_reason_required lists exactly the 11 earlier actions + the four 12 actions (15).
-- No case aborts the file: every catalog read goes through to_regprocedure / coalesce (missing → 'missing').
-- Red before 12-M1 (CI db): every per-function line ('missing' / count 0) and the CHECK-list line (11 ≠ 15).
-- Green on arrival (guards): the anon definer set line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

-- helpers -----------------------------------------------------------------------------------------------------------
-- EXECUTE grantees among PUBLIC, anon, authenticated, service_role ('missing' if the function does not exist)
create function pg_temp.exec62(p_sig text) returns text language sql stable as $$
  select case when to_regprocedure(p_sig) is null then 'missing'
              else coalesce((
                select string_agg(g, ',' order by g collate "C")
                  from (select distinct case when x.grantee = 0 then 'PUBLIC' else r.rolname::text end as g
                          from pg_proc p
                         cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                          left join pg_roles r on r.oid = x.grantee
                         where p.oid = to_regprocedure(p_sig) and x.privilege_type = 'EXECUTE'
                           and (x.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))) q), '')
         end $$;
-- language, volatility, definer, config, return type, set-returning, argument names ('missing' if absent)
create function pg_temp.cat62(p_sig text) returns text language sql stable as $$
  select coalesce((select format('lang=%s volatile=%s definer=%s config=%s returns=%s retset=%s argnames=%s',
                                 l.lanname, p.provolatile, p.prosecdef::text, p.proconfig::text,
                                 p.prorettype::regtype::text, p.proretset::text, p.proargnames::text)
                     from pg_proc p join pg_language l on l.oid = p.prolang
                    where p.oid = to_regprocedure(p_sig)), 'missing') $$;
-- number of functions with this name in this schema (overloads)
create function pg_temp.n62(p_schema text, p_name text) returns int language sql stable as $$
  select count(*)::int from pg_proc p
   where p.pronamespace = to_regnamespace(p_schema) and p.proname = p_name $$;

-- AC-1: private.platform_admin_actor_live(uuid) (4) -----------------------------------------------------------------
select is(pg_temp.n62('private', 'platform_admin_actor_live'), 1,
  '0062 AC-1: exactly one function named platform_admin_actor_live in private');
select is(pg_temp.cat62('private.platform_admin_actor_live(uuid)'),
  'lang=sql volatile=v definer=true config={"search_path=\"\""} returns=boolean retset=false argnames={p_actor}',
  '0062 AC-1: private.platform_admin_actor_live(uuid): language sql, VOLATILE (fresh snapshot after the class-12 lock), SECURITY DEFINER, search_path '''', returns boolean, argument names {p_actor}');
select is(pg_temp.exec62('private.platform_admin_actor_live(uuid)'), 'service_role',
  '0062 AC-1: EXECUTE on private.platform_admin_actor_live(uuid) for service_role only (none for PUBLIC, anon, authenticated)');
select is(coalesce((select (not has_function_privilege('authenticated', to_regprocedure('private.platform_admin_actor_live(uuid)'), 'EXECUTE'))::text
                     where to_regprocedure('private.platform_admin_actor_live(uuid)') is not null), 'missing'),
  'true',
  '0062 AC-1 (I-1/N-2): authenticated cannot EXECUTE private.platform_admin_actor_live(uuid) (by name; not a D-24 RLS helper)');

-- AC-1: public.admin_check_platform_admin_add(uuid) (3) --------------------------------------------------------------
select is(pg_temp.n62('public', 'admin_check_platform_admin_add'), 1,
  '0062 AC-1: exactly one function named admin_check_platform_admin_add in public');
select is(pg_temp.cat62('public.admin_check_platform_admin_add(uuid)'),
  'lang=plpgsql volatile=v definer=true config={"search_path=\"\""} returns=text retset=false argnames={p_actor}',
  '0062 AC-1: public.admin_check_platform_admin_add(uuid): plpgsql, SECURITY DEFINER, search_path '''', returns text, argument names {p_actor}');
select is(pg_temp.exec62('public.admin_check_platform_admin_add(uuid)'), 'service_role',
  '0062 AC-1: EXECUTE on public.admin_check_platform_admin_add(uuid) for service_role only');

-- AC-1: public.admin_add_platform_admin(…8) (3) ---------------------------------------------------------------------
select is(pg_temp.n62('public', 'admin_add_platform_admin'), 1,
  '0062 AC-1: exactly one function named admin_add_platform_admin in public');
select is(pg_temp.cat62('public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)'),
  'lang=plpgsql volatile=v definer=true config={"search_path=\"\""} returns=jsonb retset=false '
  || 'argnames={p_actor,p_request_id,p_request_hash,p_reason,p_display_name,p_phone_e164,p_new_user_id,p_temp_pin_hash}',
  '0062 AC-1: public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text): plpgsql, SECURITY DEFINER, search_path '''', returns jsonb, spec argument names');
select is(pg_temp.exec62('public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)'), 'service_role',
  '0062 AC-1: EXECUTE on public.admin_add_platform_admin(…8) for service_role only');

-- AC-1: public.admin_remove_platform_admin(…5) (3) ------------------------------------------------------------------
select is(pg_temp.n62('public', 'admin_remove_platform_admin'), 1,
  '0062 AC-1: exactly one function named admin_remove_platform_admin in public');
select is(pg_temp.cat62('public.admin_remove_platform_admin(uuid, uuid, text, uuid, text)'),
  'lang=plpgsql volatile=v definer=true config={"search_path=\"\""} returns=jsonb retset=false '
  || 'argnames={p_actor,p_request_id,p_request_hash,p_assignment_id,p_reason}',
  '0062 AC-1: public.admin_remove_platform_admin(uuid, uuid, text, uuid, text): plpgsql, SECURITY DEFINER, search_path '''', returns jsonb, spec argument names');
select is(pg_temp.exec62('public.admin_remove_platform_admin(uuid, uuid, text, uuid, text)'), 'service_role',
  '0062 AC-1: EXECUTE on public.admin_remove_platform_admin(…5) for service_role only');

-- AC-1: public.admin_reset_platform_admin_pin(…6) (3) ---------------------------------------------------------------
select is(pg_temp.n62('public', 'admin_reset_platform_admin_pin'), 1,
  '0062 AC-1: exactly one function named admin_reset_platform_admin_pin in public');
select is(pg_temp.cat62('public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text)'),
  'lang=plpgsql volatile=v definer=true config={"search_path=\"\""} returns=jsonb retset=false '
  || 'argnames={p_actor,p_request_id,p_request_hash,p_user_id,p_temp_pin_hash,p_reason}',
  '0062 AC-1: public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text): plpgsql, SECURITY DEFINER, search_path '''', returns jsonb, spec argument names');
select is(pg_temp.exec62('public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text)'), 'service_role',
  '0062 AC-1: EXECUTE on public.admin_reset_platform_admin_pin(…6) for service_role only');

-- AC-1: anon definer set unchanged (1) ------------------------------------------------------------------------------
select is(
  (select coalesce(array_agg(f.sig order by f.sig collate "C"), '{}')
     from (select format('public.%s(%s)', p.proname, oidvectortypes(p.proargtypes)) as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prosecdef
              and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
              and has_function_privilege('anon', p.oid, 'EXECUTE')) f),
  array['public.tv_board(text)', 'public.tv_center(text)', 'public.tv_settings()']::text[],
  '0062 AC-1: public definers with anon EXECUTE still exactly {public.tv_board(text), public.tv_center(text), public.tv_settings()} (no 12 function callable by anon)');

-- AC-2 catalog: audit_reason_required lists the 15 actions (1) ------------------------------------------------------
select is(
  (select coalesce(array_agg(m[1] order by m[1] collate "C"), '{}')
     from pg_constraint c
    cross join lateral regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+\.[a-z_]+)''', 'g') m
    where c.conrelid = 'public.audit_events'::regclass and c.conname = 'audit_reason_required'),
  array['account.pin_reset', 'account.platform_admin_created', 'account.platform_admin_pin_reset',
        'center.deactivated', 'center.reactivated', 'credit.adjusted', 'credit.opening_balance', 'credit.refunded',
        'credit.voided', 'member.paused', 'member.resumed', 'role.platform_admin_added', 'role.platform_admin_removed',
        'role.removed', 'visit.cancelled']::text[],
  '0062 AC-2: audit_reason_required names exactly the 11 earlier actions + role.platform_admin_added, account.platform_admin_created, role.platform_admin_removed, account.platform_admin_pin_reset (15)');

select * from finish();
rollback;
