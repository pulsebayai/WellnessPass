-- 08-B audited menu functions (M 1701, D-66), grown per step (plan-08b P-B1):
--   part B2 (this part): the two private helpers of SQL §1–§2 — private.menu_label (AC-B7 SQL side: JS trim set,
--     1–40 code points after the trim, no control character, no unspaced +91 phone, no bcrypt prefix; IMMUTABLE) and
--     private.menu_center_check (AC-B9 helper matrix: ok / forbidden / center_inactive / not_found per gate and role;
--     STABLE; SECURITY INVOKER, R-T1, R-T2).
--   part B3 (appended later): the four public definer functions, AC-B1..B8, B11, B12. B3 changes no line of part B2.
-- Spec: spec-08b.md "Data model changes" → M 1701 §1–§2, AC-B7, AC-B9, Test strategy §3 rows B7 / B9 and §10,
-- architect rulings R-T1 / R-T2; plan-08b.md B2 "tests first".
-- Signatures under test:
--   private.menu_label(p_label text) returns text
--   private.menu_center_check(p_actor uuid, p_gate text, p_center_id uuid) returns text
-- Expected (spec SQL §1): btrim with the JS trim() set of M 1202 l.188 (space, \t \n \r \v \f, U+00A0, U+1680,
--   U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF), then null unless 1–40 code points, no [[:cntrl:]],
--   no '\+91[6-9][0-9]{9}' or '\$2[aby]\$' (the menu_items.label CHECK of M 0610 l.19–20); a non-null result is always
--   insertable (never 23514). (spec SQL §2): gate 'center_admin' → 'ok' iff the center is among
--   private.user_center_ids(actor, '{center_admin}') (non-revoked role, active center, no pending PIN), else
--   'forbidden' (also inactive or unknown center: no oracle); gate 'platform_admin' → 'ok' (active center) /
--   'center_inactive' / 'not_found' (the caller has already checked the actor is a platform admin); any other gate
--   (incl. 'staff' and null) → 'forbidden'.
-- Calls run as the owner (the helpers run inside the definer functions as their owner, R-T1); EXECUTE grants are
-- pinned in 0055. Each call is dynamic SQL inside a wrapper: any error (incl. 42883 for a missing function) →
-- {"raised": sqlstate, "message": …}, so a missing function is one not-ok line per case, never a file abort.
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only; writes nothing on load). pgTAP personas
-- +91 90000 030nn (ck_user): CA = u70 (center admin at A), CX = u71 (center admin at the inactive X), CR = u72
-- (center admin at A, revoked), CP = u73 (center admin at A, PIN change pending), PA = u74 (platform admin, no center
-- role), S = u75 (staff at A). Centers (fresh, "E2E M53 …", slugs e2e-m53-*): A, B active, X inactive; one
-- in-transaction menu at A (codes e2e-m53-ins-*). In-transaction, rolled back. No fixture user, center, menu or
-- wallet is read or written.
-- Red before B2 (M 1701 absent; CI db): every menu_label / menu_center_check line has
--   {"raised": "42883", "message": "function private.menu_label(text) does not exist"} (resp.
--   private.menu_center_check(uuid, text, uuid)); the index line the same 42883; the two catalog lines 'missing'.
--   The file runs to finish().
begin;
create extension if not exists pgtap with schema extensions;
select plan(45);

\ir test-utils/checkin_prelude_04.psql

-- helpers -----------------------------------------------------------------------------------------------------------
-- private.menu_label(p) → {"v": result} (owner)
create function pg_temp.ml53(p text) returns jsonb language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  begin
    execute 'select private.menu_label($1)' into v using p;
  exception when others then
    return jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return jsonb_build_object('v', v);
end $$;
-- the code points of the JS trim set that menu_label does NOT strip from both ends of 'Mint' → {"v": [...]}
create function pg_temp.trimset53() returns jsonb language plpgsql as $$
declare v text; cp int; bad jsonb := '[]'::jsonb;
begin
  perform pg_temp.ck_owner();
  foreach cp in array array[32, 9, 10, 13, 11, 12, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200,
                            8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279] loop
    begin
      execute 'select private.menu_label($1)' into v using chr(cp) || 'Mint' || chr(cp);
    exception when others then
      return jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
    end;
    if v is distinct from 'Mint' then
      bad := bad || to_jsonb(format('U+%s', upper(lpad(to_hex(cp), 4, '0'))));
    end if;
  end loop;
  return jsonb_build_object('v', bad);
end $$;
-- IMMUTABLE, behaviourally: Postgres accepts the function in an index expression only if it is IMMUTABLE (else 42P17)
create function pg_temp.idx53() returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  begin
    create temp table t53_idx (l text);
    create index t53_idx_label on pg_temp.t53_idx (private.menu_label(l));
  exception when others then
    return jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return jsonb_build_object('v', 'indexed');
end $$;
-- menu_label(p), then insert the non-null result as a menu_items label at A (owner) → {"inserted": stored label},
-- {"v": null} when menu_label refuses, or {"raised": …} (23514 would mean the helper let a CHECK-breaking label through)
create function pg_temp.ins53(p_n int, p text) returns jsonb language plpgsql as $$
declare v text; r text;
begin
  perform pg_temp.ck_owner();
  begin
    execute 'select private.menu_label($1)' into v using p;
    if v is null then
      return jsonb_build_object('v', null);
    end if;
    insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
    values (pg_temp.ck('A'), 'tea_flavor', 'e2e-m53-ins-' || p_n, v, 0, true)
    returning label into r;
  exception when others then
    return jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return jsonb_build_object('inserted', r);
end $$;
-- private.menu_center_check(actor label, gate, center label | 'UNKNOWN' | null) → {"v": result} (owner)
create function pg_temp.mcc53(p_actor text, p_gate text, p_center text) returns jsonb language plpgsql as $$
declare v text; c uuid;
begin
  perform pg_temp.ck_owner();
  c := case when p_center is null then null
            when p_center = 'UNKNOWN' then '00000000-0000-4000-8000-0000000c53fe'::uuid
            else pg_temp.ck(p_center) end;
  begin
    execute 'select private.menu_center_check($1, $2, $3)' into v using pg_temp.ck(p_actor), p_gate, c;
  exception when others then
    return jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return jsonb_build_object('v', v);
end $$;
-- language, volatility and SECURITY DEFINER flag of one function, or 'missing'
create function pg_temp.cat53(p_sig text) returns text language sql stable as $$
  select coalesce((select format('lang=%s volatility=%s definer=%s', l.lanname, p.provolatile, p.prosecdef::text)
                     from pg_proc p join pg_language l on l.oid = p.prolang
                    where p.oid = to_regprocedure(p_sig)), 'missing') $$;

-- setup (owner) -----------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('A', 'e2e-m53-a', 'E2E M53 A', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('B', 'e2e-m53-b', 'E2E M53 B', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('X', 'e2e-m53-x', 'E2E M53 X', 'Asia/Kolkata', false);   -- inactive
  perform pg_temp.ck_user(70);             -- CA
  perform pg_temp.ck_user(71);             -- CX
  perform pg_temp.ck_user(72);             -- CR
  perform pg_temp.ck_user(73);             -- CP
  perform pg_temp.ck_user(74);             -- PA
  perform pg_temp.ck_user(75);             -- S
end $$;
-- own statements: pg_temp.ck is STABLE and does not see labels inserted in the same DO block (0032 note)
insert into public.role_assignments (user_id, role, center_id) values
  (pg_temp.ck('u70'), 'center_admin', pg_temp.ck('A')),
  (pg_temp.ck('u71'), 'center_admin', pg_temp.ck('X')),
  (pg_temp.ck('u72'), 'center_admin', pg_temp.ck('A')),
  (pg_temp.ck('u73'), 'center_admin', pg_temp.ck('A')),
  (pg_temp.ck('u74'), 'platform_admin', null),
  (pg_temp.ck('u75'), 'staff', pg_temp.ck('A'));
update public.role_assignments set revoked_at = now() where user_id = pg_temp.ck('u72');
update public.auth_pins set must_change_pin = true where user_id = pg_temp.ck('u73');

-- =====================================================================================================================
-- part B2: private.menu_label (AC-B7 SQL side) (19 + 1 + 1 + 1 + 8) ---------------------------------------------------
select is(pg_temp.ml53(x.input), jsonb_build_object('v', x.want), format('0053 menu_label: %s', x.d))
  from (values
    (1,  '',                                              null,                       '''''  → null'),
    (2,  '   ',                                           null,                       '''   '' → null'),
    (3,  E'  　﻿',                               null,                       'JS-trim-set blank (spaces, U+3000, U+FEFF) → null'),
    (4,  E' \t\n\r\u000B\u000C                 　﻿',
                                                          null,                       'the whole JS trim set → null'),
    (5,  E' Mint　',                                  'Mint',                     'E'' Mint<U+3000>'' → Mint'),
    (6,  E'\t Mint﻿ ',                     'Mint',                     'tab, NBSP, BOM, U+2028 trimmed → Mint'),
    (7,  'Ginger lemon',                                  'Ginger lemon',             'inner space kept'),
    (8,  E'Ginger　lemon',                            E'Ginger　lemon',       'inner U+3000 kept (trim ends only)'),
    (9,  'a',                                             'a',                        '1 code point ok'),
    (10, repeat('a', 40),                                 repeat('a', 40),            '40 code points ok'),
    (11, repeat(E'\U0001F600', 40),                       repeat(E'\U0001F600', 40),  '40 × U+1F600 ok (code points, not bytes or UTF-16 units)'),
    (12, ' ' || repeat('a', 40) || E'　',             repeat('a', 40),            'trimmed before counting: 40 + 2 blanks → 40 ok'),
    (13, repeat('a', 41),                                 null,                       '41 code points → null'),
    (14, repeat(E'\U0001F600', 41),                       null,                       '41 × U+1F600 → null'),
    (15, E'Min\tt',                                       null,                       'inner tab → null'),
    (16, E'Mi\nnt',                                       null,                       'inner newline → null'),
    (17, 'Call +919000000999',                            null,                       'unspaced +91 phone (fixture range) → null'),
    (18, '$2a$ x',                                        null,                       'bcrypt prefix $2a$ → null'),
    (19, null::text,                                      null,                       'null → null')
  ) as x(i, input, want, d)
 order by x.i;

select is(pg_temp.trimset53(), '{"v": []}'::jsonb,
  '0053 menu_label: every one of the 25 JS trim() code points (M 1202 l.188) is stripped from both ends');

select is(pg_temp.idx53(), '{"v": "indexed"}'::jsonb,
  '0053 menu_label: IMMUTABLE (accepted in an index expression)');

select is(pg_temp.cat53('private.menu_label(text)'), 'lang=sql volatility=i definer=false',
  '0053 menu_label: language sql, IMMUTABLE, SECURITY INVOKER (R-T1, R-T2)');

-- every accepted label inserts as a menu_items label (never 23514)
select is(pg_temp.ins53(x.i, x.input), jsonb_build_object('inserted', x.want),
          format('0053 menu_label: accepted result inserts into menu_items unchanged (%s)', x.d))
  from (values
    (1, E' Mint　',                       'Mint',                    'Mint'),
    (2, E'\t Mint﻿ ',          'Mint',                    'Mint after tab/NBSP/BOM/U+2028'),
    (3, 'Ginger lemon',                       'Ginger lemon',            'Ginger lemon'),
    (4, E'Ginger　lemon',                 E'Ginger　lemon',      'inner U+3000'),
    (5, 'a',                                  'a',                       '1 code point'),
    (6, repeat('a', 40),                      repeat('a', 40),           '40 code points'),
    (7, repeat(E'\U0001F600', 40),            repeat(E'\U0001F600', 40), '40 × U+1F600'),
    (8, ' ' || repeat('a', 40) || E'　',  repeat('a', 40),           '40 after trim')
  ) as x(i, input, want, d)
 order by x.i;

-- part B2: private.menu_center_check (AC-B9 helper matrix) (14 + 1) -------------------------------------------------
select is(pg_temp.mcc53(x.actor, x.gate, x.center), jsonb_build_object('v', x.want),
          format('0053 menu_center_check: %s → %s', x.d, x.want))
  from (values
    (1,  'u70', 'center_admin',   'A',       'ok',              'CA@A, gate center_admin, at A'),
    (2,  'u70', 'center_admin',   'B',       'forbidden',       'CA@A, gate center_admin, at B'),
    (3,  'u70', 'center_admin',   'UNKNOWN', 'forbidden',       'CA@A, gate center_admin, unknown center (no oracle)'),
    (4,  'u70', 'center_admin',   null,      'forbidden',       'CA@A, gate center_admin, null center'),
    (5,  'u71', 'center_admin',   'X',       'forbidden',       'CA@X, gate center_admin, at the inactive X (no oracle)'),
    (6,  'u72', 'center_admin',   'A',       'forbidden',       'revoked CA@A, gate center_admin, at A'),
    (7,  'u73', 'center_admin',   'A',       'forbidden',       'CA@A with a pending PIN change, gate center_admin, at A'),
    (8,  'u75', 'center_admin',   'A',       'forbidden',       'staff@A, gate center_admin, at A'),
    (9,  'u74', 'center_admin',   'A',       'forbidden',       'PA (no center role), gate center_admin, at A'),
    (10, 'u74', 'platform_admin', 'A',       'ok',              'PA, gate platform_admin, active A'),
    (11, 'u74', 'platform_admin', 'X',       'center_inactive', 'PA, gate platform_admin, inactive X'),
    (12, 'u74', 'platform_admin', 'UNKNOWN', 'not_found',       'PA, gate platform_admin, unknown center'),
    (13, 'u70', 'staff',          'A',       'forbidden',       'CA@A, gate staff, at A'),
    (14, 'u70', null,             'A',       'forbidden',       'CA@A, gate null, at A')
  ) as x(i, actor, gate, center, want, d)
 order by x.i;

select is(pg_temp.cat53('private.menu_center_check(uuid, text, uuid)'), 'lang=sql volatility=s definer=false',
  '0053 menu_center_check: language sql, STABLE, SECURITY INVOKER (R-T1, R-T2)');

select * from finish();
rollback;
