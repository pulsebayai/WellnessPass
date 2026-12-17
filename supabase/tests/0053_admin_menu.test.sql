-- 08-B audited menu functions (M 1701, D-66), grown per step (plan-08b P-B1):
--   part B2 (this part): the two private helpers of SQL §1–§2 — private.menu_label (AC-B7 SQL side: JS trim set,
--     1–40 code points after the trim, no control character, no unspaced +91 phone, no bcrypt prefix; IMMUTABLE) and
--     private.menu_center_check (AC-B9 helper matrix: ok / forbidden / center_inactive / not_found per gate and role;
--     STABLE; SECURITY INVOKER, R-T1, R-T2).
--   part B3 (appended): the four public definer functions of SQL §3–§6 — AC-B1 (add: body, sortOrder, code generation,
--     renumber above 999), AC-B2 (rename; no_change before state_changed; expectedLabel compared as sent), AC-B3
--     (deactivate / reactivate to the end, 999 renumber, idempotency_conflict across the two), AC-B4 (last active
--     item), AC-B5 (reorder; unchanged rows keep xmin; tooling gaps and tie; step-0 refusals), AC-B6 (duplicates, ASCII
--     fold lower(x collate "C"), R-T5: "Café"/"CAFÉ" both accepted), AC-B7 (function level, not stored), AC-B8 (cap
--     50), AC-B11 (exactly one audit row, jsonb-equal to the spec "Audit rows" table; none on refusal / no_change /
--     replay), AC-B12 (stored replays byte-equal; not-stored refusals leave no key), invariants (sort_order unique, no
--     personal data in the audit rows). B3 changes no assertion of part B2 (only this header and the plan count).
-- Spec: spec-08b.md "Data model changes" → M 1701 §1–§2, AC-B7, AC-B9, Test strategy §3 rows B7 / B9 and §10,
-- architect rulings R-T1 / R-T2; plan-08b.md B2 "tests first".
-- Signatures under test:
--   private.menu_label(p_label text) returns text
--   private.menu_center_check(p_actor uuid, p_gate text, p_center_id uuid) returns text
--   public.admin_add_menu_item(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--       p_kind public.menu_item_kind, p_label text) returns jsonb
--   public.admin_rename_menu_item(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--       p_item_id uuid, p_expected_label text, p_label text) returns jsonb
--   public.admin_set_menu_item_active(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--       p_item_id uuid, p_active boolean) returns jsonb
--   public.admin_reorder_menu_items(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--       p_kind public.menu_item_kind, p_expected_ids uuid[], p_item_ids uuid[]) returns jsonb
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
-- Red before B3 (SQL §3–§6 absent; CI db; part B2 green): every B3 line not ok — each call returns
--   {"raised": "42883", "message": "function public.admin_add_menu_item(uuid, uuid, text, uuid, menu_item_kind, text)
--   does not exist"} (resp. admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text),
--   admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean), admin_reorder_menu_items(uuid, uuid, text, uuid,
--   menu_item_kind, uuid[], uuid[])) with d [0,0,0,0,0]; the row, audit and invariant lines show the writes that did
--   not happen ('<no row>', '[]', '<no generated code> n=2', the seeded F/T sort_order ties '2', '0/0'). The file runs
--   to finish(); 45 ok + 109 not ok.
begin;
create extension if not exists pgtap with schema extensions;
select plan(154);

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

-- =====================================================================================================================
-- part B3: the four public definer functions (SQL §3–§6; AC-B1..B8, B11, B12) --------------------------------------
-- Calls as service_role with service-role claims (as console-admin), then H-4 as the owner (every deferred check
-- forced, then deferred again); any error (incl. 42883) → {"raised": sqlstate, "message": …}, the call's effects
-- rolled back. Per call: "r" = response, "d" = [Δmenu_items, Δaudit_events, Δidempotency_keys, Δvisits, Δorders]
-- (accept add [1,1,1,0,0]; accept rename / (de)activate / reorder [0,1,1,0,0]; stored refusal [0,0,1,0,0]; not stored
-- [0,0,0,0,0]); "m" = 'same' when every menu_items row of the named center (id, label, sort_order, is_active, xmin)
-- is unchanged by the call, else 'changed'. Items are seeded by the owner (codes e2e-m53-*), so no case depends on an
-- earlier add; items written by the functions are found by (center, label) at read time (null-safe).

-- persona labels: CA = u70 (center admin at every B3 center), PA = u74 (platform admin, no center role)
create function pg_temp.k53(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9053-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h53(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-m53-request-' || p_n, 'UTF8')), 'hex') $$;
-- label → id, null-safe: null → null; 'UNKNOWN' → an id no row has; unknown label → null
create function pg_temp.id53(p text) returns uuid language sql stable as $$
  select case when p is null then null
              when p = 'UNKNOWN' then '00000000-0000-4000-8000-0000000c53fd'::uuid
              else (select f.id from pg_temp.ck_fx f where f.label = p) end $$;
-- labels → uuid[] (order kept; a null element stays null)
create function pg_temp.ids53(p text[]) returns uuid[] language sql stable as $$
  select case when p is null then null
              else array(select pg_temp.id53(x.l) from unnest(p) with ordinality as x(l, o) order by x.o) end $$;
-- id of the item with this exact label at (center, kind) (owner read; null when none)
create function pg_temp.byl53(p_center text, p_kind text, p_label text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.ck_owner();
  select mi.id into v from public.menu_items mi
   where mi.center_id = pg_temp.id53(p_center) and mi.kind::text = p_kind and mi.label = p_label
   order by mi.created_at, mi.id limit 1;
  return v;
end $$;
-- one seeded item (owner insert): label '<center>:<key>', code e2e-m53-<key> unless given, created now() − age
create function pg_temp.mi53(p_center text, p_key text, p_kind text, p_label text, p_sort int, p_active boolean,
                             p_age_min int default 0, p_code text default null) returns uuid language plpgsql as $$
declare v uuid := md5('e2e-m53-item-' || p_center || ':' || p_key)::uuid;
begin
  perform pg_temp.ck_owner();
  insert into public.menu_items (id, center_id, kind, code, label, sort_order, is_active, created_at, updated_at)
  values (v, pg_temp.ck(p_center), p_kind::public.menu_item_kind, coalesce(p_code, 'e2e-m53-' || p_key), p_label,
          p_sort, p_active, now() - make_interval(mins => p_age_min), now() - make_interval(mins => p_age_min));
  insert into pg_temp.ck_fx (label, id) values (p_center || ':' || p_key, v);
  return v;
end $$;

-- SQL text of one call (typed literals; nulls allowed everywhere); hash n defaults to key n
create function pg_temp.add53(p_actor text, p_key int, p_center text, p_kind text, p_label text, p_hash int default null)
returns text language sql stable as $$
  select format('select public.admin_add_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.menu_item_kind, %L::text)',
                pg_temp.id53(p_actor), pg_temp.k53(p_key), pg_temp.h53(coalesce(p_hash, p_key)), pg_temp.id53(p_center),
                p_kind, p_label) $$;
create function pg_temp.ren53i(p_actor text, p_key int, p_center text, p_item uuid, p_expected text, p_label text,
                               p_hash int default null) returns text language sql stable as $$
  select format('select public.admin_rename_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                pg_temp.id53(p_actor), pg_temp.k53(p_key), pg_temp.h53(coalesce(p_hash, p_key)), pg_temp.id53(p_center),
                p_item, p_expected, p_label) $$;
create function pg_temp.ren53(p_actor text, p_key int, p_center text, p_item text, p_expected text, p_label text,
                              p_hash int default null) returns text language sql stable as $$
  select pg_temp.ren53i(p_actor, p_key, p_center, pg_temp.id53(p_item), p_expected, p_label, p_hash) $$;
create function pg_temp.act53(p_actor text, p_key int, p_center text, p_item text, p_active boolean,
                              p_hash int default null) returns text language sql stable as $$
  select format('select public.admin_set_menu_item_active(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::boolean)',
                pg_temp.id53(p_actor), pg_temp.k53(p_key), pg_temp.h53(coalesce(p_hash, p_key)), pg_temp.id53(p_center),
                pg_temp.id53(p_item), p_active) $$;
create function pg_temp.ordq53(p_actor text, p_key int, p_center text, p_kind text, p_expected uuid[], p_items uuid[],
                               p_hash int default null) returns text language sql stable as $$
  select format('select public.admin_reorder_menu_items(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.menu_item_kind, %L::uuid[], %L::uuid[])',
                pg_temp.id53(p_actor), pg_temp.k53(p_key), pg_temp.h53(coalesce(p_hash, p_key)), pg_temp.id53(p_center),
                p_kind, p_expected, p_items) $$;
create function pg_temp.ord53(p_actor text, p_key int, p_center text, p_kind text, p_expected text[], p_items text[],
                              p_hash int default null) returns text language sql stable as $$
  select pg_temp.ordq53(p_actor, p_key, p_center, p_kind, pg_temp.ids53(p_expected), pg_temp.ids53(p_items), p_hash) $$;
-- the current read order (sort_order, id) of (center, kind) as uuid[] (owner)
create function pg_temp.cur53(p_center text, p_kind text) returns uuid[] language plpgsql as $$
declare v uuid[];
begin
  perform pg_temp.ck_owner();
  select array(select mi.id from public.menu_items mi
                where mi.center_id = pg_temp.id53(p_center) and mi.kind::text = p_kind order by mi.sort_order, mi.id)
    into v;
  return v;
end $$;

-- one call as service_role (service-role claims), then H-4 as the owner
create function pg_temp.call53(p_sql text) returns jsonb language plpgsql as $$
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
create function pg_temp.counts53() returns int[] language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return array[(select count(*) from public.menu_items)::int, (select count(*) from public.audit_events)::int,
               (select count(*) from public.idempotency_keys)::int, (select count(*) from public.visits)::int,
               (select count(*) from public.orders)::int];
end $$;
-- every menu_items row of a center with its xmin (owner); a row rewritten with equal values still differs (xmin)
create function pg_temp.snap53(p_center uuid) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((select jsonb_agg(jsonb_build_array(mi.id, mi.label, mi.sort_order, mi.is_active, mi.xmin::text)
                                    order by mi.id)
                     from public.menu_items mi where mi.center_id = p_center), '[]'::jsonb);
end $$;
create temp table t53_r (name text primary key, center text, sql text, j jsonb);
-- {"r": response, "d": deltas, "m": same|changed}
create function pg_temp.run53(p_center text, p_sql text) returns jsonb language plpgsql as $$
declare b int[]; a int[]; r jsonb; s0 jsonb; s1 jsonb;
begin
  b := pg_temp.counts53();
  s0 := pg_temp.snap53(pg_temp.id53(p_center));
  r := pg_temp.call53(p_sql);
  a := pg_temp.counts53();
  s1 := pg_temp.snap53(pg_temp.id53(p_center));
  return jsonb_build_object('r', r, 'd', jsonb_build_array(a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4], a[5] - b[5]),
                            'm', case when s0 = s1 then 'same' else 'changed' end);
end $$;
create function pg_temp.save53(p_name text, p_center text, p_sql text) returns void language plpgsql as $$
begin
  insert into pg_temp.t53_r (name, center, sql, j) values (p_name, p_center, p_sql, pg_temp.run53(p_center, p_sql));
end $$;
create function pg_temp.r53(p_name text) returns jsonb language sql stable as $$
  select j -> 'r' from pg_temp.t53_r where name = p_name $$;
-- one key of a response as text; the whole response when the key is absent (so a red line shows the raise)
create function pg_temp.rv53(p_name text, p_key text) returns text language sql stable as $$
  select coalesce((select coalesce(j -> 'r' ->> p_key, (j -> 'r')::text) from pg_temp.t53_r where name = p_name), '<not run>') $$;
-- 'r=<response> d=<deltas> m=<same|changed>'
create function pg_temp.line53(p_name text) returns text language sql stable as $$
  select coalesce((select format('r=%s d=%s m=%s', j -> 'r', j -> 'd', j ->> 'm') from pg_temp.t53_r where name = p_name),
                  '<not run>') $$;
create function pg_temp.want53(p_r jsonb, p_d text, p_m text) returns text language sql immutable as $$
  select format('r=%s d=%s m=%s', p_r, p_d::jsonb, p_m) $$;
create function pg_temp.err53(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;
-- the same call again (same SQL text: same actor, key, hash, arguments): 'body=stored' when the response equals the
-- first response (and the first was not an error), with its deltas and m
create function pg_temp.replay53(p_name text) returns text language plpgsql as $$
declare v pg_temp.t53_r; x jsonb;
begin
  select * into v from pg_temp.t53_r where name = p_name;
  if v.name is null then return '<not run>'; end if;
  x := pg_temp.run53(v.center, v.sql);
  return format('body=%s d=%s m=%s',
                case when x -> 'r' = v.j -> 'r' and not (v.j -> 'r') ? 'raised' then 'stored' else (x -> 'r')::text end,
                x -> 'd', x ->> 'm');
end $$;
-- the rows of (center, kind) in read order (sort_order, id) as 'label:sort:t|f', comma-joined (owner)
create function pg_temp.rows53(p_center text, p_kind text) returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((select string_agg(format('%s:%s:%s', mi.label, mi.sort_order, case when mi.is_active then 't' else 'f' end),
                                     ',' order by mi.sort_order, mi.id)
                     from public.menu_items mi
                    where mi.center_id = pg_temp.id53(p_center) and mi.kind::text = p_kind), '');
end $$;
-- one row's identity and values (owner)
create function pg_temp.row53(p_id uuid) returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((select format('center=%s kind=%s code=%s label=%s sort=%s active=%s',
                                 coalesce((select f.label from pg_temp.ck_fx f where f.id = mi.center_id), '?'),
                                 mi.kind, mi.code, mi.label, mi.sort_order, mi.is_active::text)
                     from public.menu_items mi where mi.id = p_id), '<no row>');
end $$;
-- every audit row written under request key n by any actor (owner), as objects of the audited columns
create function pg_temp.aud53(p_key int) returns jsonb language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object('actor_id', a.actor_id, 'actor_role', a.actor_role, 'action', a.action,
                                        'object_type', a.object_type, 'object_id', a.object_id,
                                        'center_id', a.center_id, 'reason', a.reason, 'request_id', a.request_id,
                                        'before', a.before, 'after', a.after) order by a.id)
      from public.audit_events a where a.request_id = pg_temp.k53(p_key)), '[]'::jsonb);
end $$;
-- the expected single audit row (spec "Audit rows")
create function pg_temp.eaud53(p_actor text, p_role text, p_action text, p_otype text, p_oid uuid, p_center text,
                               p_key int, p_before jsonb, p_after jsonb) returns jsonb language sql stable as $$
  select jsonb_build_array(jsonb_build_object(
           'actor_id', pg_temp.id53(p_actor), 'actor_role', p_role, 'action', p_action, 'object_type', p_otype,
           'object_id', p_oid, 'center_id', pg_temp.id53(p_center), 'reason', null, 'request_id', pg_temp.k53(p_key),
           'before', p_before, 'after', p_after)) $$;
create function pg_temp.code53(p_id uuid) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select mi.code into v from public.menu_items mi where mi.id = p_id;
  return v;
end $$;
create temp table t53_xmin (name text primary key, x text);
create function pg_temp.xsave53(p_name text, p_id uuid) returns void language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  insert into pg_temp.t53_xmin (name, x) values (p_name, (select mi.xmin::text from public.menu_items mi where mi.id = p_id));
end $$;
-- 'kept' / 'changed' vs the saved xmin
create function pg_temp.xcmp53(p_name text, p_id uuid) returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  return case when (select mi.xmin::text from public.menu_items mi where mi.id = p_id)
                   = (select x.x from pg_temp.t53_xmin x where x.name = p_name) then 'kept' else 'changed' end;
end $$;

-- setup part B3 (owner) ---------------------------------------------------------------------------------------------
-- centers (fresh, "E2E M53 …", slugs e2e-m53-*): D add · E codes · F renumber on add · G rename · H (de)activate ·
-- I renumber on reactivate · J last active · K reorder · L reorder over tooling gaps · T reorder over a tooling tie ·
-- N duplicates · N2 duplicates elsewhere · O tooling duplicates · P non-ASCII fold · Q cap · R idempotency · V shapes
do $$
declare c text;
begin
  foreach c in array array['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'T', 'N', 'N2', 'O', 'P', 'Q', 'R', 'V'] loop
    perform pg_temp.ck_center(c, 'e2e-m53-' || lower(c), 'E2E M53 ' || c, 'Asia/Kolkata', true);
  end loop;
end $$;
insert into public.role_assignments (user_id, role, center_id)
select pg_temp.ck('u70'), 'center_admin', pg_temp.ck(c)
  from unnest(array['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'T', 'N', 'N2', 'O', 'P', 'Q', 'R', 'V']) as c;
do $$
begin
  -- D: tea flavors 0, 1, 2 (Peach inactive); no shake
  perform pg_temp.mi53('D', 'ginger', 'tea_flavor', 'Ginger', 0, true);
  perform pg_temp.mi53('D', 'lemon', 'tea_flavor', 'Lemon', 1, true);
  perform pg_temp.mi53('D', 'peach', 'tea_flavor', 'Peach', 2, false);
  -- E: code 'ginger' already taken by a renamed item, code 'mango' by an inactive one
  perform pg_temp.mi53('E', 'zest', 'tea_flavor', 'Zest', 0, true, 0, 'ginger');
  perform pg_temp.mi53('E', 'oldmango', 'tea_flavor', 'Old mango', 1, false, 0, 'mango');
  -- F: tooling wrote 999; a sort_order tie broken by created_at (P2 older)
  perform pg_temp.mi53('F', 'q0', 'tea_flavor', 'Q0', 0, true);
  perform pg_temp.mi53('F', 'p1', 'tea_flavor', 'P1', 5, true, 0);
  perform pg_temp.mi53('F', 'p2', 'tea_flavor', 'P2', 5, true, 60);
  perform pg_temp.mi53('F', 'p3', 'tea_flavor', 'P3', 999, true);
  -- G: rename
  perform pg_temp.mi53('G', 'ginger', 'tea_flavor', 'Ginger', 0, true);
  perform pg_temp.mi53('G', 'lemon', 'tea_flavor', 'Lemon', 1, true);
  perform pg_temp.mi53('G', 'peach', 'tea_flavor', 'Peach', 2, false);
  -- H: (de)activate
  perform pg_temp.mi53('H', 'ginger', 'tea_flavor', 'Ginger', 0, true);
  perform pg_temp.mi53('H', 'mint', 'tea_flavor', 'Mint', 1, false);
  perform pg_temp.mi53('H', 'lemon', 'tea_flavor', 'Lemon', 2, true);
  perform pg_temp.mi53('H', 'peach', 'tea_flavor', 'Peach', 3, true);
  -- I: reactivate over a tooling 999
  perform pg_temp.mi53('I', 'r1', 'tea_flavor', 'R1', 3, true);
  perform pg_temp.mi53('I', 'r2', 'tea_flavor', 'R2', 999, true);
  perform pg_temp.mi53('I', 'r3', 'tea_flavor', 'R3', 7, false);
  -- J: one active tea flavor (+ one inactive); two active shakes
  perform pg_temp.mi53('J', 'only', 'tea_flavor', 'Only', 0, true);
  perform pg_temp.mi53('J', 'old', 'tea_flavor', 'Old', 1, false);
  perform pg_temp.mi53('J', 's1', 'shake', 'S1', 0, true);
  perform pg_temp.mi53('J', 's2', 'shake', 'S2', 1, true);
  -- K: reorder (3 active + 1 inactive) + one temperature
  perform pg_temp.mi53('K', 'k1', 'tea_flavor', 'K1', 0, true);
  perform pg_temp.mi53('K', 'k2', 'tea_flavor', 'K2', 1, true);
  perform pg_temp.mi53('K', 'k3', 'tea_flavor', 'K3', 2, true);
  perform pg_temp.mi53('K', 'k4', 'tea_flavor', 'K4', 3, false);
  perform pg_temp.mi53('K', 'hot', 'tea_temperature', 'Hot', 0, true);
  -- L: tooling gaps 0, 5, 9
  perform pg_temp.mi53('L', 'l1', 'tea_flavor', 'L1', 0, true);
  perform pg_temp.mi53('L', 'l2', 'tea_flavor', 'L2', 5, true);
  perform pg_temp.mi53('L', 'l3', 'tea_flavor', 'L3', 9, true);
  -- T: tooling tie at 0
  perform pg_temp.mi53('T', 't1', 'tea_flavor', 'T1', 0, true);
  perform pg_temp.mi53('T', 't2', 'tea_flavor', 'T2', 0, true);
  perform pg_temp.mi53('T', 't3', 'tea_flavor', 'T3', 1, true);
  -- N: duplicates (Peach inactive)
  perform pg_temp.mi53('N', 'ginger', 'tea_flavor', 'Ginger', 0, true);
  perform pg_temp.mi53('N', 'peach', 'tea_flavor', 'Peach', 1, false);
  perform pg_temp.mi53('N', 'lemon', 'tea_flavor', 'Lemon', 2, true);
  perform pg_temp.mi53('N2', 'tulsi', 'tea_flavor', 'Tulsi', 0, true);
  -- O: two tooling duplicates; 'Dup' is the older
  perform pg_temp.mi53('O', 'new', 'tea_flavor', 'dup', 0, true, 0);
  perform pg_temp.mi53('O', 'old', 'tea_flavor', 'Dup', 1, true, 120);
  -- P: non-ASCII
  perform pg_temp.mi53('P', 'cafe', 'tea_flavor', 'Café', 0, true);
  perform pg_temp.mi53('P', 'tea', 'tea_flavor', 'Tea', 1, true);
  -- R: idempotency
  perform pg_temp.mi53('R', 'base', 'tea_flavor', 'Base', 0, true);
  -- V: shapes and label rules
  perform pg_temp.mi53('V', 'base', 'tea_flavor', 'Base', 0, true);
  perform pg_temp.mi53('V', 'two', 'tea_flavor', 'Two', 1, true);
end $$;
-- Q: 49 tea flavors (1 active + 48 inactive, sort 0..48)
insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
select pg_temp.ck('Q'), 'tea_flavor', 'e2e-m53-cap-' || n, 'Cap ' || n, n - 1, n = 1 from generate_series(1, 49) n;

-- part B3: AC-B1 add (4 + 4 + 2) ----------------------------------------------------------------------------------
select pg_temp.save53('d1', 'D', pg_temp.add53('u70', 101, 'D', 'tea_flavor', '  Mint '));
select is(pg_temp.line53('d1'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.byl53('D', 'tea_flavor', 'Mint'), 'kind', 'tea_flavor',
                                    'code', 'mint', 'label', 'Mint', 'sortOrder', 3, 'isActive', true), '[1,1,1,0,0]', 'changed'),
  'AC-B1 0053 add: CA adds ''  Mint '' (tea_flavor, D has 0, 1, 2) → 200 body exactly {ok, itemId, kind, code ''mint'', label ''Mint'' (trimmed), sortOrder 3, isActive true}; deltas [1,1,1,0,0]');
select is(pg_temp.rows53('D', 'tea_flavor') || ' | ' || pg_temp.row53(pg_temp.byl53('D', 'tea_flavor', 'Mint')),
  'Ginger:0:t,Lemon:1:t,Peach:2:f,Mint:3:t | center=D kind=tea_flavor code=mint label=Mint sort=3 active=true',
  'AC-B1 0053 add: the new row equals the body (active, sort_order = max + 1 = 3, at the end); other rows unchanged');
select is(pg_temp.aud53(101),
  pg_temp.eaud53('u70', 'center_admin', 'menu.item_added', 'menu_item', pg_temp.byl53('D', 'tea_flavor', 'Mint'), 'D', 101,
                 null, jsonb_build_object('kind', 'tea_flavor', 'code', 'mint', 'label', 'Mint', 'sort_order', 3, 'is_active', true)),
  'AC-B1/B11 0053 add: exactly one menu.item_added row (actor CA, center_admin, menu_item/new id, center D, reason null, request_id = key, before null, after {kind, code, label, sort_order, is_active})');
select pg_temp.save53('d2', 'D', pg_temp.add53('u74', 102, 'D', 'shake', 'Vanilla'));
select is(pg_temp.line53('d2') || ' | ' || pg_temp.aud53(102)::text,
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.byl53('D', 'shake', 'Vanilla'), 'kind', 'shake',
                                    'code', 'vanilla', 'label', 'Vanilla', 'sortOrder', 0, 'isActive', true), '[1,1,1,0,0]', 'changed')
  || ' | ' || pg_temp.eaud53('u74', 'platform_admin', 'menu.item_added', 'menu_item', pg_temp.byl53('D', 'shake', 'Vanilla'),
                             'D', 102, null, jsonb_build_object('kind', 'shake', 'code', 'vanilla', 'label', 'Vanilla',
                                                                'sort_order', 0, 'is_active', true))::text,
  'AC-B1/B11 0053 add: PA adds the first shake of D → sortOrder 0 (no item of the kind); audit actor_role platform_admin');

-- code generation at E (code 'ginger' held by "Zest", 'mango' by an inactive item)
select pg_temp.save53('e1', 'E', pg_temp.add53('u70', 111, 'E', 'tea_flavor', 'Ginger lemon'));
select pg_temp.save53('e2', 'E', pg_temp.add53('u70', 112, 'E', 'tea_flavor', 'Ginger'));
select pg_temp.save53('e3', 'E', pg_temp.add53('u70', 113, 'E', 'tea_flavor', 'Ginger!'));
select pg_temp.save53('e4', 'E', pg_temp.add53('u70', 114, 'E', 'tea_flavor', 'இஞ்சி'));
select pg_temp.save53('e5', 'E', pg_temp.add53('u70', 115, 'E', 'tea_flavor', 'தேநீர்'));
select pg_temp.save53('e6', 'E', pg_temp.add53('u70', 116, 'E', 'tea_flavor', repeat('A', 31) || ' ' || repeat('b', 8)));
select pg_temp.save53('e7', 'E', pg_temp.add53('u70', 117, 'E', 'tea_flavor', 'Mango'));
select is(x.got, x.want, format('AC-B1 0053 add code: %s', x.d))
  from (values
    (1, pg_temp.rv53('e1', 'code'), 'ginger-lemon', '''Ginger lemon'' → ginger-lemon'),
    (2, pg_temp.rv53('e2', 'code'), 'ginger-1', '''Ginger'' while code ginger is held (renamed item "Zest") → ginger-1'),
    (3, pg_temp.rv53('e3', 'code'), 'ginger-2', '''Ginger!'' (base ginger; ginger, ginger-1 taken) → ginger-2'),
    (4, pg_temp.rv53('e4', 'code'), 'item', 'Tamil-only label → item'),
    (5, pg_temp.rv53('e5', 'code'), 'item-1', 'second Tamil-only label → item-1'),
    (6, pg_temp.rv53('e6', 'code'), repeat('a', 31),
        '40-char label (31 × A, space, 8 × b) → base = first 32 of ''a…a-b…b'' with the trailing ''-'' trimmed (31 × a)'),
    (7, pg_temp.rv53('e7', 'code'), 'mango-1', '''Mango'' while an inactive item holds mango → mango-1 (unique among inactive too)')
  ) as x(i, got, want, d)
 order by x.i;
select is(coalesce((select string_agg(format('%s:%s', (mi.code ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(mi.code) <= 37)::text,
                                    (select count(*) from public.menu_items m2
                                      where m2.center_id = mi.center_id and m2.kind = mi.kind and m2.code = mi.code)),
                             ',' order by mi.sort_order, mi.id)
             from public.menu_items mi where mi.center_id = pg_temp.ck('E') and mi.code not in ('ginger', 'mango')), '<no generated code>')
           || format(' n=%s', (select count(*) from public.menu_items mi where mi.center_id = pg_temp.ck('E'))),
  'true:1,true:1,true:1,true:1,true:1,true:1,true:1 n=9',
  'AC-B1 0053 add code: every generated code matches ^[a-z0-9]+(-[a-z0-9]+)*$, is ≤ 37 chars and unique at (center, kind); 7 items added at E');

-- renumber: F holds Q0 0, P2 5 (older), P1 5, P3 999 (tooling)
select pg_temp.xsave53('f-q0', pg_temp.id53('F:q0'));
select pg_temp.save53('f1', 'F', pg_temp.add53('u70', 121, 'F', 'tea_flavor', 'New'));
select is(pg_temp.line53('f1') || ' | ' || pg_temp.rows53('F', 'tea_flavor') || ' | q0 ' || pg_temp.xcmp53('f-q0', pg_temp.id53('F:q0')),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.byl53('F', 'tea_flavor', 'New'), 'kind', 'tea_flavor',
                                    'code', 'new', 'label', 'New', 'sortOrder', 4, 'isActive', true), '[1,1,1,0,0]', 'changed')
  || ' | Q0:0:t,P2:1:t,P1:2:t,P3:3:t,New:4:t | q0 kept',
  'AC-B1 0053 add renumber: max = 999 → the kind is renumbered 0…n−1 in the old visible order (sort_order, created_at, id), the new item last (sortOrder = count = 4); rows whose value does not change keep their xmin');
select is(pg_temp.aud53(121),
  pg_temp.eaud53('u70', 'center_admin', 'menu.item_added', 'menu_item', pg_temp.byl53('F', 'tea_flavor', 'New'), 'F', 121,
                 null, jsonb_build_object('kind', 'tea_flavor', 'code', 'new', 'label', 'New', 'sort_order', 4, 'is_active', true)),
  'AC-B1/B11 0053 add renumber: exactly one audit row (menu.item_added, after.sort_order 4); the renumber writes no row of its own');

-- part B3: AC-B2 rename (G: Ginger 0, Lemon 1, Peach 2 inactive) (9) ------------------------------------------------
select pg_temp.save53('g1', 'G', pg_temp.ren53('u70', 201, 'G', 'G:lemon', 'Lemon', 'Lemon zest'));
select is(pg_temp.line53('g1') || ' | ' || pg_temp.row53(pg_temp.id53('G:lemon')),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('G:lemon'), 'label', 'Lemon zest'), '[0,1,1,0,0]', 'changed')
  || ' | center=G kind=tea_flavor code=e2e-m53-lemon label=Lemon zest sort=1 active=true',
  'AC-B2 0053 rename: expectedLabel = stored → body {ok, itemId, label}; only label changes (id, code, kind, sort_order, is_active kept); deltas [0,1,1,0,0]');
select is(pg_temp.aud53(201),
  pg_temp.eaud53('u70', 'center_admin', 'menu.item_renamed', 'menu_item', pg_temp.id53('G:lemon'), 'G', 201,
                 '{"label": "Lemon"}', '{"label": "Lemon zest", "kind": "tea_flavor", "code": "e2e-m53-lemon"}'),
  'AC-B2/B11 0053 rename: exactly one menu.item_renamed row, before {label: old}, after {label: new, kind, code}');
select pg_temp.save53('g2', 'G', pg_temp.ren53('u70', 202, 'G', 'G:ginger', 'Ginger', 'ginger'));
select is(pg_temp.line53('g2') || ' | ' || pg_temp.row53(pg_temp.id53('G:ginger')),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('G:ginger'), 'label', 'ginger'), '[0,1,1,0,0]', 'changed')
  || ' | center=G kind=tea_flavor code=e2e-m53-ginger label=ginger sort=0 active=true',
  'AC-B2 0053 rename: ''Ginger'' → ''ginger'' (case only) is a rename, not no_change and not name_taken');
select pg_temp.save53('g3', 'G', pg_temp.ren53('u70', 203, 'G', 'G:lemon', 'Lemon zest', ' Lemon zest '));
select is(pg_temp.line53('g3') || ' audit=' || jsonb_array_length(pg_temp.aud53(203)),
  pg_temp.want53(pg_temp.err53('no_change'), '[0,0,1,0,0]', 'same') || ' audit=0',
  'AC-B2 0053 rename: the identical label after trim → 409 no_change, stored, nothing written, no audit row');
select pg_temp.save53('g4', 'G', pg_temp.ren53('u70', 204, 'G', 'G:lemon', 'Lemon', 'Lime'));
select is(pg_temp.line53('g4'), pg_temp.want53(pg_temp.err53('state_changed'), '[0,0,1,0,0]', 'same'),
  'AC-B2 0053 rename: stale expectedLabel (''Lemon'', stored ''Lemon zest'') → 409 state_changed, stored, nothing written');
select pg_temp.save53('g5', 'G', pg_temp.ren53('u70', 205, 'G', 'G:lemon', 'Lemon', 'Lemon zest'));
select is(pg_temp.line53('g5'), pg_temp.want53(pg_temp.err53('no_change'), '[0,0,1,0,0]', 'same'),
  'AC-B2 0053 rename: label = stored and expectedLabel stale → no_change (checked before state_changed)');
select pg_temp.save53('g6', 'G', pg_temp.ren53('u70', 206, 'G', 'G:lemon', ' Lemon zest', 'Lime'));
select is(pg_temp.line53('g6'), pg_temp.want53(pg_temp.err53('state_changed'), '[0,0,1,0,0]', 'same'),
  'AC-B2 0053 rename: expectedLabel compared as sent (stored ''Lemon zest'', expected '' Lemon zest'') → state_changed');
select pg_temp.save53('g7', 'G', pg_temp.ren53('u70', 207, 'G', 'G:lemon', 'Lemon zest', '   '));
select is(pg_temp.line53('g7'), pg_temp.want53(pg_temp.err53('invalid_name'), '[0,0,0,0,0]', 'same'),
  'AC-B7 0053 rename: blank label → 400 invalid_name, not stored, nothing written');
select pg_temp.save53('g8', 'G', pg_temp.ren53('u74', 208, 'G', 'G:peach', 'Peach', 'Peach melba'));
select is(pg_temp.line53('g8') || ' | ' || pg_temp.row53(pg_temp.id53('G:peach')) || ' | ' || coalesce(pg_temp.aud53(208) -> 0 ->> 'actor_role', '<no audit row>'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('G:peach'), 'label', 'Peach melba'), '[0,1,1,0,0]', 'changed')
  || ' | center=G kind=tea_flavor code=e2e-m53-peach label=Peach melba sort=2 active=false | platform_admin',
  'AC-B2 0053 rename: PA renames an inactive item → ok, stays inactive at its place; audit actor_role platform_admin');

-- part B3: AC-B3 deactivate / reactivate (H: Ginger 0, Mint 1 inactive, Lemon 2, Peach 3) (9) ----------------------
select pg_temp.save53('h1', 'H', pg_temp.act53('u70', 301, 'H', 'H:lemon', false));
select is(pg_temp.line53('h1') || ' | ' || pg_temp.rows53('H', 'tea_flavor'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('H:lemon'), 'isActive', false, 'sortOrder', 2),
                 '[0,1,1,0,0]', 'changed') || ' | Ginger:0:t,Mint:1:f,Lemon:2:f,Peach:3:t',
  'AC-B3 0053 deactivate: is_active false, sort_order kept (2); body {ok, itemId, isActive false, sortOrder}');
select is(pg_temp.aud53(301),
  pg_temp.eaud53('u70', 'center_admin', 'menu.item_deactivated', 'menu_item', pg_temp.id53('H:lemon'), 'H', 301,
                 '{"is_active": true}', '{"is_active": false, "kind": "tea_flavor", "code": "e2e-m53-lemon", "label": "Lemon"}'),
  'AC-B3/B11 0053 deactivate: exactly one menu.item_deactivated row, before {is_active true}, after {is_active false, kind, code, label}');
select pg_temp.save53('h2', 'H', pg_temp.act53('u70', 302, 'H', 'H:lemon', false));
select is(pg_temp.line53('h2'), pg_temp.want53(pg_temp.err53('no_change'), '[0,0,1,0,0]', 'same'),
  'AC-B3 0053 deactivate: an inactive item again → 409 no_change, stored, nothing written');
select pg_temp.save53('h3', 'H', pg_temp.act53('u70', 303, 'H', 'H:mint', true));
select is(pg_temp.line53('h3') || ' | ' || pg_temp.rows53('H', 'tea_flavor'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('H:mint'), 'isActive', true, 'sortOrder', 4),
                 '[0,1,1,0,0]', 'changed') || ' | Ginger:0:t,Lemon:2:f,Peach:3:t,Mint:4:t',
  'AC-B3 0053 reactivate: is_active true and sort_order = max of the other items + 1 (goes to the end); body sortOrder = the stored 4');
select is(pg_temp.aud53(303),
  pg_temp.eaud53('u70', 'center_admin', 'menu.item_reactivated', 'menu_item', pg_temp.id53('H:mint'), 'H', 303,
                 '{"is_active": false, "sort_order": 1}',
                 '{"is_active": true, "kind": "tea_flavor", "code": "e2e-m53-mint", "label": "Mint", "sort_order": 4}'),
  'AC-B3/B11 0053 reactivate: exactly one menu.item_reactivated row, before {is_active false, sort_order old}, after {is_active true, kind, code, label, sort_order new}');
select pg_temp.save53('h4', 'H', pg_temp.act53('u70', 304, 'H', 'H:mint', true));
select is(pg_temp.line53('h4'), pg_temp.want53(pg_temp.err53('no_change'), '[0,0,1,0,0]', 'same'),
  'AC-B3 0053 reactivate: an active item again → 409 no_change, stored, nothing written');
select pg_temp.save53('h5', 'H', pg_temp.act53('u70', 305, 'H', 'H:ginger', false));
select pg_temp.save53('h6', 'H', pg_temp.act53('u70', 305, 'H', 'H:ginger', true, 1305));
select is((pg_temp.rv53('h5', 'ok')) || ' | ' || pg_temp.line53('h6'),
  'true | ' || pg_temp.want53(pg_temp.err53('idempotency_conflict'), '[0,0,0,0,0]', 'same'),
  'AC-B3/B12 0053: one key used for deactivate (ok), then for reactivate (other body) → 409 idempotency_conflict, nothing written');
-- I: reactivate R3 (inactive, 7) while the others are R1 3, R2 999
select pg_temp.save53('i1', 'I', pg_temp.act53('u70', 311, 'I', 'I:r3', true));
select is(pg_temp.line53('i1') || ' | ' || pg_temp.rows53('I', 'tea_flavor'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('I:r3'), 'isActive', true, 'sortOrder', 2),
                 '[0,1,1,0,0]', 'changed') || ' | R1:0:t,R2:1:t,R3:2:t',
  'AC-B3 0053 reactivate renumber: max of the others = 999 → the others renumbered 0…n−1 (order kept), the item last (sortOrder = count of the others = 2)');
select is(pg_temp.aud53(311),
  pg_temp.eaud53('u70', 'center_admin', 'menu.item_reactivated', 'menu_item', pg_temp.id53('I:r3'), 'I', 311,
                 '{"is_active": false, "sort_order": 7}',
                 '{"is_active": true, "kind": "tea_flavor", "code": "e2e-m53-r3", "label": "R3", "sort_order": 2}'),
  'AC-B3/B11 0053 reactivate renumber: exactly one audit row (no row for the renumber)');

-- part B3: AC-B4 last active item (J) (3) ---------------------------------------------------------------------------
select pg_temp.save53('j1', 'J', pg_temp.act53('u70', 401, 'J', 'J:only', false));
select is(pg_temp.line53('j1'),
  pg_temp.want53(jsonb_build_object('ok', false, 'code', 'last_active_item', 'kind', 'tea_flavor'), '[0,0,1,0,0]', 'same'),
  'AC-B4 0053: deactivating the only active tea flavor (an inactive sibling does not count) → 409 {last_active_item, kind}, stored, nothing written');
select pg_temp.save53('j2', 'J', pg_temp.act53('u70', 402, 'J', 'J:s1', false));
select is(pg_temp.line53('j2'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.id53('J:s1'), 'isActive', false, 'sortOrder', 0),
                 '[0,1,1,0,0]', 'changed'),
  'AC-B4 0053: deactivating one of two active shakes → ok');
select pg_temp.save53('j3', 'J', pg_temp.act53('u70', 403, 'J', 'J:s2', false));
select is(pg_temp.line53('j3'),
  pg_temp.want53(jsonb_build_object('ok', false, 'code', 'last_active_item', 'kind', 'shake'), '[0,0,1,0,0]', 'same'),
  'AC-B4 0053: then the last active shake → last_active_item {kind shake}');

-- part B3: AC-B5 reorder (K: K1 0, K2 1, K3 2, K4 3 inactive; Hot temperature) (10 + 1 + 2 + 1) --------------------
select pg_temp.xsave53('k-k4', pg_temp.id53('K:k4'));
select pg_temp.xsave53('k-k1', pg_temp.id53('K:k1'));
select pg_temp.save53('k1', 'K', pg_temp.ord53('u70', 501, 'K', 'tea_flavor', array['K:k1', 'K:k2', 'K:k3', 'K:k4'],
                                                array['K:k3', 'K:k1', 'K:k2', 'K:k4']));
select is(pg_temp.line53('k1') || ' | ' || pg_temp.rows53('K', 'tea_flavor')
          || format(' | k4 %s k1 %s', pg_temp.xcmp53('k-k4', pg_temp.id53('K:k4')), pg_temp.xcmp53('k-k1', pg_temp.id53('K:k1'))),
  pg_temp.want53(jsonb_build_object('ok', true, 'kind', 'tea_flavor',
                                    'itemIds', to_jsonb(pg_temp.ids53(array['K:k3', 'K:k1', 'K:k2', 'K:k4']))),
                 '[0,1,1,0,0]', 'changed') || ' | K3:0:t,K1:1:t,K2:2:t,K4:3:f | k4 kept k1 changed',
  'AC-B5 0053 reorder: sort_order = position − 1; body {ok, kind, itemIds}; a row whose position did not change (K4) is not updated (xmin kept)');
select is(pg_temp.aud53(501),
  pg_temp.eaud53('u70', 'center_admin', 'menu.reordered', 'center', pg_temp.id53('K'), 'K', 501,
                 jsonb_build_object('kind', 'tea_flavor', 'item_ids', to_jsonb(pg_temp.ids53(array['K:k1', 'K:k2', 'K:k3', 'K:k4'])),
                                    'labels', '["K1", "K2", "K3", "K4"]'::jsonb, 'active', '[true, true, true, false]'::jsonb),
                 jsonb_build_object('kind', 'tea_flavor', 'item_ids', to_jsonb(pg_temp.ids53(array['K:k3', 'K:k1', 'K:k2', 'K:k4'])),
                                    'labels', '["K3", "K1", "K2", "K4"]'::jsonb, 'active', '[true, true, true, false]'::jsonb)),
  'AC-B5/B11 0053 reorder: exactly one menu.reordered row (object center / center id), before and after {kind, item_ids, labels, active} in (sort_order, id) order');
select pg_temp.save53('k2', 'K', pg_temp.ord53('u70', 502, 'K', 'tea_flavor', array['K:k1', 'K:k2', 'K:k3', 'K:k4'],
                                                array['K:k3', 'K:k1', 'K:k2', 'K:k4']));
select is(pg_temp.line53('k2'), pg_temp.want53(pg_temp.err53('no_change'), '[0,0,1,0,0]', 'same'),
  'AC-B5 0053 reorder: the identical order with sort_order already 0…n−1 → no_change even with a stale expectedItemIds (checked first), stored');
select pg_temp.save53('k3', 'K', pg_temp.ordq53('u70', 503, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                 pg_temp.ids53(array['K:k3', 'K:k1', 'K:k2'])));
select pg_temp.save53('k4', 'K', pg_temp.ordq53('u70', 504, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                 pg_temp.ids53(array['K:k3', 'K:k1', 'K:k2', 'K:k4', 'K:hot'])));
select pg_temp.save53('k5', 'K', pg_temp.ordq53('u70', 505, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                 pg_temp.ids53(array['K:k3', 'K:k1', 'K:k2', 'K:k4', 'D:ginger'])));
select pg_temp.save53('k6', 'K', pg_temp.ordq53('u70', 506, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                 pg_temp.ids53(array['K:k3', 'K:k1', 'K:k2', 'UNKNOWN'])));
select pg_temp.save53('k7', 'K', pg_temp.ord53('u70', 507, 'K', 'tea_flavor', array['K:k1', 'K:k2', 'K:k3', 'K:k4'],
                                                array['K:k1', 'K:k2', 'K:k3', 'K:k4']));
select is(pg_temp.line53(x.n), pg_temp.want53(pg_temp.err53('state_changed'), '[0,0,1,0,0]', 'same'),
          format('AC-B5 0053 reorder: %s → 409 state_changed, stored, nothing written', x.d))
  from (values
    (1, 'k3', 'itemIds missing the inactive item'),
    (2, 'k4', 'itemIds holding an extra item of another kind (temperature)'),
    (3, 'k5', 'itemIds holding an item of another center'),
    (4, 'k6', 'itemIds holding a random UUID instead of K4'),
    (5, 'k7', 'same set, expectedItemIds ≠ the current order (another admin moved first)')
  ) as x(i, n, d)
 order by x.i;
-- step 0, not stored
select pg_temp.save53('k10', 'K', pg_temp.ord53('u70', 510, 'K', 'tea_flavor', array['K:k3', 'K:k1', 'K:k2', 'K:k4'],
                                                             array['K:k3', null, 'K:k2', 'K:k4']));
select pg_temp.save53('k11', 'K', pg_temp.ord53('u70', 511, 'K', 'tea_flavor', array['K:k3', 'K:k1', 'K:k2', 'K:k4'],
                                                             array['K:k3', 'K:k3', 'K:k2', 'K:k4']));
select pg_temp.save53('k12', 'K', pg_temp.ordq53('u70', 512, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                              '{}'::uuid[]));
select pg_temp.save53('k13', 'K', pg_temp.ordq53('u70', 513, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                              array(select md5('e2e-m53-many-' || n)::uuid from generate_series(1, 51) n)));
select pg_temp.save53('k14', 'K', pg_temp.ordq53('u70', 514, 'K', 'tea_flavor', pg_temp.cur53('K', 'tea_flavor'),
                                                              array[array[pg_temp.id53('K:k3'), pg_temp.id53('K:k1')],
                                                                    array[pg_temp.id53('K:k2'), pg_temp.id53('K:k4')]]));
select pg_temp.save53('k15', 'K', pg_temp.ord53('u70', 515, 'K', 'tea_flavor', array['K:k3', null, 'K:k2', 'K:k4'],
                                                             array['K:k1', 'K:k3', 'K:k2', 'K:k4']));
select pg_temp.save53('k16', 'K', pg_temp.ord53('u70', 516, 'K', 'tea_flavor', array['K:k3', 'K:k3', 'K:k2', 'K:k4'],
                                                             array['K:k1', 'K:k3', 'K:k2', 'K:k4']));
select pg_temp.save53('k17', 'K', pg_temp.ordq53('u70', 517, 'K', 'tea_flavor', null,
                                                              pg_temp.ids53(array['K:k1', 'K:k3', 'K:k2', 'K:k4'])));
select pg_temp.save53('k18', 'K', pg_temp.ordq53('u70', 518, 'K', null, pg_temp.cur53('K', 'tea_flavor'),
                                                              pg_temp.ids53(array['K:k1', 'K:k3', 'K:k2', 'K:k4'])));
select is(pg_temp.line53(x.n), pg_temp.want53(pg_temp.err53('invalid_request'), '[0,0,0,0,0]', 'same'),
          format('AC-B5 0053 reorder step 0: %s → 400 invalid_request, not stored', x.d))
  from (values
    (1, 'k10', 'itemIds with a null element'),
    (2, 'k11', 'itemIds with a duplicate'),
    (3, 'k12', 'itemIds empty'),
    (4, 'k13', '51 itemIds'),
    (5, 'k14', 'itemIds two-dimensional'),
    (6, 'k15', 'expectedItemIds with a null element'),
    (7, 'k16', 'expectedItemIds with a duplicate'),
    (8, 'k17', 'expectedItemIds null'),
    (9, 'k18', 'kind null')
  ) as x(i, n, d)
 order by x.i;
-- L: tooling gaps 0, 5, 9
select pg_temp.xsave53('l-l1', pg_temp.id53('L:l1'));
select pg_temp.save53('l1', 'L', pg_temp.ord53('u70', 521, 'L', 'tea_flavor', array['L:l2', 'L:l1', 'L:l3'], array['L:l1', 'L:l2', 'L:l3']));
select is(pg_temp.line53('l1'), pg_temp.want53(pg_temp.err53('state_changed'), '[0,0,1,0,0]', 'same'),
  'AC-B5 0053 reorder: identical order over tooling gaps (0, 5, 9) is not no_change; with a stale expectedItemIds → state_changed');
select pg_temp.save53('l2', 'L', pg_temp.ord53('u70', 522, 'L', 'tea_flavor', array['L:l1', 'L:l2', 'L:l3'], array['L:l1', 'L:l2', 'L:l3']));
select is(pg_temp.line53('l2') || ' | ' || pg_temp.rows53('L', 'tea_flavor') || ' | l1 ' || pg_temp.xcmp53('l-l1', pg_temp.id53('L:l1')),
  pg_temp.want53(jsonb_build_object('ok', true, 'kind', 'tea_flavor', 'itemIds', to_jsonb(pg_temp.ids53(array['L:l1', 'L:l2', 'L:l3']))),
                 '[0,1,1,0,0]', 'changed') || ' | L1:0:t,L2:1:t,L3:2:t | l1 kept',
  'AC-B5 0053 reorder: identical order over gaps with a fresh expectedItemIds → ok, renumbered 0…n−1 (L1 at 0 not rewritten)');
-- T: tooling tie (T1, T2 both 0): read order by id
select pg_temp.save53('t1', 'T', pg_temp.ordq53('u70', 531, 'T', 'tea_flavor', pg_temp.cur53('T', 'tea_flavor'), pg_temp.cur53('T', 'tea_flavor')));
select is(pg_temp.line53('t1') || ' | ' || (select string_agg(mi.sort_order::text, ',' order by mi.sort_order, mi.id)
                                              from public.menu_items mi where mi.center_id = pg_temp.ck('T')),
  pg_temp.want53(jsonb_build_object('ok', true, 'kind', 'tea_flavor', 'itemIds', to_jsonb(pg_temp.cur53('T', 'tea_flavor'))),
                 '[0,1,1,0,0]', 'changed') || ' | 0,1,2',
  'AC-B5 0053 reorder: a tooling tie is read in id order; a reorder with that list as itemIds and expectedItemIds succeeds and removes the tie (0, 1, 2, order kept)');

-- part B3: AC-B6 duplicates (fold = lower(x collate "C"), ASCII only, R-T5) (7 + 1 + 4) ---------------------------
select pg_temp.save53('n1', 'N', pg_temp.add53('u70', 601, 'N', 'tea_flavor', 'ginger'));
select pg_temp.save53('n2', 'N', pg_temp.add53('u70', 602, 'N', 'tea_flavor', ' GINGER '));
select pg_temp.save53('n3', 'N', pg_temp.add53('u70', 603, 'N', 'tea_flavor', 'peach'));
select pg_temp.save53('n4', 'N', pg_temp.ren53('u70', 604, 'N', 'N:lemon', 'Lemon', 'peach'));
select is(pg_temp.line53(x.n),
          pg_temp.want53(jsonb_build_object('ok', false, 'code', 'name_taken', 'itemId', pg_temp.id53(x.item)), '[0,0,1,0,0]', 'same'),
          format('AC-B6 0053: %s → 409 name_taken {itemId: %s}, stored, nothing written', x.d, x.item))
  from (values
    (1, 'n1', 'N:ginger', 'add ''ginger'' where ''Ginger'' is active'),
    (2, 'n2', 'N:ginger', 'add '' GINGER '' (trimmed, ASCII case fold)'),
    (3, 'n3', 'N:peach', 'add ''peach'' where ''Peach'' is inactive'),
    (4, 'n4', 'N:peach', 'rename Lemon → ''peach''')
  ) as x(i, n, item, d)
 order by x.i;
select pg_temp.save53('n5', 'N', pg_temp.add53('u70', 605, 'N', 'shake', 'Ginger'));
select pg_temp.save53('n6', 'N2', pg_temp.add53('u70', 606, 'N2', 'tea_flavor', 'Ginger'));
select pg_temp.save53('n7', 'N', pg_temp.ren53('u70', 607, 'N', 'N:ginger', 'Ginger', 'GINGER'));
select is(format('%s/%s | %s/%s | %s/%s', pg_temp.rv53('n5', 'ok'), pg_temp.rv53('n5', 'label'),
                 pg_temp.rv53('n6', 'ok'), pg_temp.rv53('n6', 'label'), pg_temp.rv53('n7', 'ok'), pg_temp.rv53('n7', 'label')),
  'true/Ginger | true/Ginger | true/GINGER',
  'AC-B6 0053: ''Ginger'' allowed in shake and at another center; renaming Ginger to its own label in another case is not a clash');
select pg_temp.save53('o1', 'O', pg_temp.add53('u70', 611, 'O', 'tea_flavor', 'DUP'));
select is(pg_temp.line53('o1'),
  pg_temp.want53(jsonb_build_object('ok', false, 'code', 'name_taken', 'itemId', pg_temp.id53('O:old')), '[0,0,1,0,0]', 'same'),
  'AC-B6 0053: with two tooling duplicates (''dup'', older ''Dup''), the oldest (created_at, then id) is named');
-- non-ASCII (documented limitation R-T5): 'Café' exists
select pg_temp.save53('p1', 'P', pg_temp.add53('u70', 621, 'P', 'tea_flavor', 'CAFÉ'));
select is(pg_temp.line53('p1'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.byl53('P', 'tea_flavor', 'CAFÉ'), 'kind', 'tea_flavor',
                                    'code', 'caf', 'label', 'CAFÉ', 'sortOrder', 2, 'isActive', true), '[1,1,1,0,0]', 'changed'),
  'AC-B6 0053 (R-T5): ''Café'' exists → add ''CAFÉ'' → ok, two items (É is not folded; a plain lower() under the linguistic default collation would refuse it); code ''caf''');
select pg_temp.save53('p2', 'P', pg_temp.ren53('u70', 622, 'P', 'P:tea', 'Tea', 'cafÉ'));
select pg_temp.save53('p3', 'P', pg_temp.ren53('u70', 623, 'P', 'P:tea', 'Tea', 'CAFé'));
select pg_temp.save53('p4', 'P', pg_temp.add53('u70', 624, 'P', 'tea_flavor', ' Café '));
select is(pg_temp.line53(x.n),
          pg_temp.want53(jsonb_build_object('ok', false, 'code', 'name_taken', 'itemId', x.item), '[0,0,1,0,0]', 'same'),
          format('AC-B6 0053 (R-T5): %s → name_taken', x.d))
  from (values
    (1, 'p2', pg_temp.byl53('P', 'tea_flavor', 'CAFÉ'), 'rename Tea → ''cafÉ'' (ASCII letters fold to CAFÉ''s)'),
    (2, 'p3', pg_temp.id53('P:cafe'), 'rename Tea → ''CAFé'' (ASCII letters fold to Café''s)'),
    (3, 'p4', pg_temp.id53('P:cafe'), 'add '' Café '' (exact after trim)')
  ) as x(i, n, item, d)
 order by x.i;

-- part B3: AC-B7 label rules through the functions (not stored) (9 + 1 + 2) ---------------------------------------
select pg_temp.save53('v1', 'V', pg_temp.add53('u70', 701, 'V', 'tea_flavor', ''));
select pg_temp.save53('v2', 'V', pg_temp.add53('u70', 702, 'V', 'tea_flavor', '   '));
select pg_temp.save53('v3', 'V', pg_temp.add53('u70', 703, 'V', 'tea_flavor', E'  　﻿'));
select pg_temp.save53('v4', 'V', pg_temp.add53('u70', 704, 'V', 'tea_flavor', repeat('a', 41)));
select pg_temp.save53('v5', 'V', pg_temp.add53('u70', 705, 'V', 'tea_flavor', repeat(E'\U0001F600', 41)));
select pg_temp.save53('v6', 'V', pg_temp.add53('u70', 706, 'V', 'tea_flavor', E'Min\tt'));
select pg_temp.save53('v7', 'V', pg_temp.add53('u70', 707, 'V', 'tea_flavor', E'Mi\nnt'));
select pg_temp.save53('v8', 'V', pg_temp.add53('u70', 708, 'V', 'tea_flavor', 'Call +919000000999'));
select pg_temp.save53('v9', 'V', pg_temp.add53('u70', 709, 'V', 'tea_flavor', '$2a$ x'));
select is(pg_temp.line53(x.n), pg_temp.want53(pg_temp.err53('invalid_name'), '[0,0,0,0,0]', 'same'),
          format('AC-B7 0053 add: %s → 400 invalid_name, not stored, nothing written', x.d))
  from (values
    (1, 'v1', '', '''''', 701),
    (2, 'v2', '   ', '''   ''', 702),
    (3, 'v3', E'  　﻿', 'JS-trim-set blank', 703),
    (4, 'v4', repeat('a', 41), '41 code points', 704),
    (5, 'v5', repeat(E'\U0001F600', 41), '41 × U+1F600', 705),
    (6, 'v6', E'Min\tt', 'inner tab', 706),
    (7, 'v7', E'Mi\nnt', 'inner newline', 707),
    (8, 'v8', 'Call +919000000999', 'unspaced +91 phone', 708),
    (9, 'v9', '$2a$ x', 'bcrypt prefix', 709)
  ) as x(i, n, lbl, d, k)
 order by x.i;
select pg_temp.save53('v10', 'V', pg_temp.add53('u70', 710, 'V', 'tea_flavor', null));
select is(pg_temp.line53('v10'), pg_temp.want53(pg_temp.err53('invalid_name'), '[0,0,0,0,0]', 'same'),
  'AC-B7 0053 add: null label → invalid_name, not stored');
select pg_temp.save53('v11', 'V', pg_temp.add53('u70', 711, 'V', 'tea_flavor', E' Mint　'));
select pg_temp.save53('v12', 'V', pg_temp.add53('u70', 712, 'V', 'shake', repeat(E'\U0001F600', 40)));
select is(format('%s/%s/%s | %s/%s/%s', pg_temp.rv53('v11', 'ok'), pg_temp.rv53('v11', 'label'), pg_temp.rv53('v11', 'code'),
                 pg_temp.rv53('v12', 'ok'), (pg_temp.rv53('v12', 'label') = repeat(E'\U0001F600', 40))::text, pg_temp.rv53('v12', 'code')),
  'true/Mint/mint | true/true/item',
  'AC-B7 0053 add: E'' Mint<U+3000>'' → stored ''Mint''; 40 × U+1F600 accepted unchanged (code ''item'')');

-- part B3: step 0 shapes (not stored) (11) ------------------------------------------------------------------------
create temp table t53_s0 (i int primary key, n text, d text, q text);
insert into pg_temp.t53_s0 (i, n, d, q) values
    (1,  's1',  'add, null actor',
         format('select public.admin_add_menu_item(null::uuid, %L::uuid, %L::text, %L::uuid, ''tea_flavor''::public.menu_item_kind, ''Ok'')',
                pg_temp.k53(801), pg_temp.h53(801), pg_temp.id53('V'))),
    (2,  's2',  'add, null key',
         format('select public.admin_add_menu_item(%L::uuid, null::uuid, %L::text, %L::uuid, ''tea_flavor''::public.menu_item_kind, ''Ok'')',
                pg_temp.id53('u70'), pg_temp.h53(802), pg_temp.id53('V'))),
    (3,  's3',  'add, hash not 64 hex',
         format('select public.admin_add_menu_item(%L::uuid, %L::uuid, ''XYZ''::text, %L::uuid, ''tea_flavor''::public.menu_item_kind, ''Ok'')',
                pg_temp.id53('u70'), pg_temp.k53(803), pg_temp.id53('V'))),
    (4,  's4',  'add, hash in upper-case hex',
         format('select public.admin_add_menu_item(%L::uuid, %L::uuid, %L::text, %L::uuid, ''tea_flavor''::public.menu_item_kind, ''Ok'')',
                pg_temp.id53('u70'), pg_temp.k53(804), upper(pg_temp.h53(804)), pg_temp.id53('V'))),
    (5,  's5',  'add, null center', pg_temp.add53('u70', 805, null, 'tea_flavor', 'Ok')),
    (6,  's6',  'add, null kind', pg_temp.add53('u70', 806, 'V', null, 'Ok')),
    (7,  's7',  'rename, null item', pg_temp.ren53('u70', 807, 'V', null, 'Base', 'Ok')),
    (8,  's8',  'rename, null expectedLabel', pg_temp.ren53('u70', 808, 'V', 'V:base', null, 'Ok')),
    (9,  's9',  'set_active, null item', pg_temp.act53('u70', 809, 'V', null, false)),
    (10, 's10', 'set_active, null active', pg_temp.act53('u70', 810, 'V', 'V:base', null)),
    (11, 's11', 'reorder, null center', pg_temp.ord53('u70', 811, null, 'tea_flavor', array['V:base', 'V:two'], array['V:two', 'V:base']));
select pg_temp.save53(x.n, 'V', x.q) from pg_temp.t53_s0 x order by x.i;
select is(pg_temp.line53(x.n), pg_temp.want53(pg_temp.err53('invalid_request'), '[0,0,0,0,0]', 'same'),
          format('0053 step 0: %s → 400 invalid_request, not stored', x.d))
  from pg_temp.t53_s0 x order by x.i;

-- part B3: AC-B8 cap (Q: 49 tea flavors) (3) ----------------------------------------------------------------------
select pg_temp.save53('q1', 'Q', pg_temp.add53('u70', 901, 'Q', 'tea_flavor', 'Cap 50'));
select is(pg_temp.line53('q1'),
  pg_temp.want53(jsonb_build_object('ok', true, 'itemId', pg_temp.byl53('Q', 'tea_flavor', 'Cap 50'), 'kind', 'tea_flavor',
                                    'code', 'cap-50', 'label', 'Cap 50', 'sortOrder', 49, 'isActive', true), '[1,1,1,0,0]', 'changed'),
  'AC-B8 0053: the 50th item of a kind (48 of them inactive) → ok');
select pg_temp.save53('q2', 'Q', pg_temp.add53('u70', 902, 'Q', 'tea_flavor', 'Cap 51'));
select is(pg_temp.line53('q2'),
  pg_temp.want53(jsonb_build_object('ok', false, 'code', 'menu_full', 'kind', 'tea_flavor', 'limit', 50), '[0,0,1,0,0]', 'same'),
  'AC-B8 0053: the 51st (inactive items count) → 409 {menu_full, kind, limit 50}, stored, nothing written');
select pg_temp.save53('q3', 'Q', pg_temp.add53('u70', 903, 'Q', 'shake', 'Shake 1'));
select is(format('%s/%s', pg_temp.rv53('q3', 'ok'), pg_temp.rv53('q3', 'sortOrder')), 'true/0',
  'AC-B8 0053: 50 tea flavors do not block a shake (the cap is per kind)');

-- part B3: AC-B12 idempotency (R) (5 + 12) ------------------------------------------------------------------------
select pg_temp.save53('r1', 'R', pg_temp.add53('u70', 1001, 'R', 'tea_flavor', 'Alpha'));
select pg_temp.save53('r2', 'R', pg_temp.add53('u70', 1002, 'R', 'tea_flavor', 'alpha'));
select pg_temp.save53('r3', 'R', pg_temp.ren53i('u70', 1003, 'R', pg_temp.byl53('R', 'tea_flavor', 'Alpha'), 'Alpha', 'Beta'));
select is(format('%s | %s | %s', pg_temp.rv53('r1', 'ok'), pg_temp.rv53('r2', 'code'), pg_temp.rv53('r3', 'ok')),
  'true | name_taken | true',
  'AC-B12 0053 setup: add Alpha (ok), add ''alpha'' (name_taken), rename Alpha → Beta (ok; the clash is gone)');
select is(pg_temp.replay53('r2'), 'body=stored d=[0, 0, 0, 0, 0] m=same',
  'AC-B12 0053: a stored refusal replays its stored body even after the cause is gone (name_taken after the rename); nothing written');
select pg_temp.save53('r4', 'R', pg_temp.add53('u70', 1001, 'R', 'tea_flavor', 'Alpha', 1901));
select is(pg_temp.line53('r4'), pg_temp.want53(pg_temp.err53('idempotency_conflict'), '[0,0,0,0,0]', 'same'),
  'AC-B12 0053: same key, other body (hash) → 409 idempotency_conflict, nothing written');
select pg_temp.save53('r5', 'R', pg_temp.add53('u70', 1004, 'R', 'tea_flavor', ''));
select pg_temp.save53('r6', 'R', pg_temp.add53('u70', 1004, 'R', 'tea_flavor', 'Gamma', 1904));
select is(format('%s | %s', pg_temp.line53('r5'), pg_temp.rv53('r6', 'ok')),
  pg_temp.want53(pg_temp.err53('invalid_name'), '[0,0,0,0,0]', 'same') || ' | true',
  'AC-B12 0053: a not-stored refusal (invalid_name) leaves no key: the same key with a valid label then succeeds');
select pg_temp.save53('r7', 'R', pg_temp.ren53('u70', 201, 'R', 'R:base', 'Base', 'Other', 1201));
select is(pg_temp.line53('r7'), pg_temp.want53(pg_temp.err53('idempotency_conflict'), '[0,0,0,0,0]', 'same'),
  'AC-B12 0053: a key already used by another function (rename key of G) with another body → idempotency_conflict');
select is(pg_temp.replay53(x.n), 'body=stored d=[0, 0, 0, 0, 0] m=same',
          format('AC-B12 0053: replay of %s (same key + same body) → the stored body, nothing written, no audit row', x.d))
  from (values
    (1,  'd1', 'add ok'),
    (2,  'g1', 'rename ok'),
    (3,  'g3', 'rename no_change'),
    (4,  'g4', 'rename state_changed'),
    (5,  'h1', 'deactivate ok'),
    (6,  'h3', 'reactivate ok'),
    (7,  'j1', 'last_active_item'),
    (8,  'k1', 'reorder ok'),
    (9,  'k2', 'reorder no_change'),
    (10, 'k7', 'reorder state_changed'),
    (11, 'n1', 'name_taken'),
    (12, 'q2', 'menu_full')
  ) as x(i, n, d)
 order by x.i;

-- part B3: invariants (2) -----------------------------------------------------------------------------------------
select is((select count(*)::int from (select mi.center_id, mi.kind, mi.sort_order from public.menu_items mi
                                        join pg_temp.ck_fx f on f.id = mi.center_id
                                       where f.label in ('D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'T', 'N', 'N2', 'O', 'P', 'R', 'V')
                                       group by 1, 2, 3 having count(*) > 1) g),
  0, '0053 invariant: sort_order is unique per (center, kind) after the B3 writes (tooling ties and 999 renumbered away)');
select is((select count(*)::int from public.audit_events a where a.request_id in (select pg_temp.k53(n) from generate_series(1, 2000) n)
              and (a.before ?| array['pin', 'pin_hash', 'phone', 'phone_e164', 'display_name']
                   or a.after ?| array['pin', 'pin_hash', 'phone', 'phone_e164', 'display_name'] or a.reason is not null
                   or a.action !~ '^menu\.(item_added|item_renamed|item_deactivated|item_reactivated|reordered)$'))
           || '/' || (select count(*) from public.audit_events a where a.request_id in (select pg_temp.k53(n) from generate_series(1, 2000) n)),
  '0/32',
  'AC-B11 0053: the 32 audit rows of the B3 calls are all menu.* rows with no banned key and no reason (D-23)');

select * from finish();
rollback;
