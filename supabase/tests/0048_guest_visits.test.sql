-- 07-B step B2 (07-M4 guest visits, D-65): the DB shape backstop for guest visits, as the migration owner.
-- AC-B8 (shape, FKs, order user match, deferred guest completeness, kind immutable), AC-B6 DB part (no ledger row
-- may name a guest visit), T-B11 (the commit-time ledger clause is checked as prosrc text only) and the M4 catalog.
-- Spec: spec-07b.md "Data model changes" → M4 (exact constraint names and messages), Test strategy §1/§3 and
-- "Plan-choice pins"; plan-07b.md B2 "Tests first (tester, 15 Dec)".
-- One case per clause; each case makes every other constraint pass, so the named constraint or message is the only
-- one that can fire (CHECKs are evaluated by name, BEFORE triggers before CHECK before FK):
--   * visits_kind_shape cases give valid token/status/end_reason/scan values, so no other visits CHECK can fail; the
--     constraint name is asserted. The 04 membership FK is MATCH SIMPLE (skipped when a key column is null).
--   * the member variant of "unknown center" fails both visits_membership_fk and visits_center_fk → SQLSTATE only.
--   * an order on an unknown visit fails both order FKs → SQLSTATE only.
--   * "two teas": orders_one_per_kind (unique visit_id, kind) would refuse the second tea first (23505), so that one
--     case drops the constraint inside its rolled-back case (as 0025 disables a trigger) to reach visits_complete.
--   * ledger rows naming a guest visit: credit_ledger_before_insert (balance, voids, one live OB) passes by
--     construction (M@A 15 credits; the voids name real prelude entries; the opening balance goes to MAB@A, whose OB
--     is voided), then credit_ledger_reserved_types (22023), the shape CHECK (23514), and with the reserved-types
--     trigger disabled in the case, the FK (23503 credit_ledger_visit_fk).
--   * deferred checks are forced with `set constraints all immediate` (H-4) inside the case (pg_temp.imm48, which
--     defers them again when they pass).
-- Every case runs in pg_temp.try48: a subtransaction that is always rolled back (rows, pending deferred events,
-- constraint mode, a dropped constraint or disabled trigger), returning 'ok', '<sqlstate> <message>' or
-- 'setup failed: <sqlstate> <message>'. Nothing raises out of a case, and every reference to an M4 object (column
-- `kind`, type visit_kind, the constraints) is inside dynamic SQL or behind to_regtype/to_regprocedure/catalog
-- lookups, so before M4 each case is its own not-ok line and the file never aborts. No EXPLAIN.
-- Fixtures: test-utils/isolation_prelude_04.psql (centers A, B active; personas M, MAB, S …, +91 90000 030xx;
-- memberships and wallets of the 03 prelude; in-transaction, rolled back; seed04() is NOT called). This file adds
-- menu items e2e-t48-* at A and B (top level, owner) and labels only; every visit, order, audit and ledger row is
-- created inside a case and rolled back. Guests have no account: no persona or wallet is written for a guest.
-- Red before M4 (CI db): every guest insert names visits.kind → 42703 `column "kind" of relation "visits" does not
-- exist` (as 'setup failed: …' when the visit is in the setup), the member cases that name kind likewise, the
-- `update … set kind` case 42703; the catalog lines find no type / column / constraints, the nullability line sees
-- NOT NULL, the T-B11 prosrc line finds no guest branch. Green on arrival (listed, not red evidence): unknown
-- visit_id → 23503; the member message verbatim; possibly the trigger-function ACL line (05 already revokes
-- service_role on two of the three; visits_check_complete's service_role EXECUTE depends on default privileges).
begin;
create extension if not exists pgtap with schema extensions;
select plan(34);

\ir test-utils/isolation_prelude_04.psql

-- labels for this file's rows (menus at top level; visits / orders inside cases; the *:unknown ids are never inserted)
insert into pg_temp.iso_fx (label, id) values
  ('mi48:A:tea',   '00000000-0000-4000-8000-0000000a4801'),
  ('mi48:A:hot',   '00000000-0000-4000-8000-0000000a4802'),
  ('mi48:A:shake', '00000000-0000-4000-8000-0000000a4803'),
  ('mi48:B:tea',   '00000000-0000-4000-8000-0000000a4811'),
  ('mi48:B:hot',   '00000000-0000-4000-8000-0000000a4812'),
  ('mi48:B:shake', '00000000-0000-4000-8000-0000000a4813'),
  ('g48:1',        '00000000-0000-4000-8000-0000000b4801'),
  ('v48:1',        '00000000-0000-4000-8000-0000000b4811'),
  ('o48:tea',      '00000000-0000-4000-8000-0000000b4821'),
  ('o48:tea2',     '00000000-0000-4000-8000-0000000b4822'),
  ('o48:shake',    '00000000-0000-4000-8000-0000000b4823'),
  ('c48:unknown',  '00000000-0000-4000-8000-0000000c48ff'),
  ('v48:unknown',  '00000000-0000-4000-8000-0000000b48ff');

insert into public.menu_items (id, center_id, kind, code, label, sort_order) values
  (pg_temp.fx('mi48:A:tea'),   pg_temp.fx('A'), 'tea_flavor',      'e2e-t48-ginger',  'E2E T48 Ginger',  1),
  (pg_temp.fx('mi48:A:hot'),   pg_temp.fx('A'), 'tea_temperature', 'e2e-t48-hot',     'E2E T48 Hot',     1),
  (pg_temp.fx('mi48:A:shake'), pg_temp.fx('A'), 'shake',           'e2e-t48-vanilla', 'E2E T48 Vanilla', 1),
  (pg_temp.fx('mi48:B:tea'),   pg_temp.fx('B'), 'tea_flavor',      'e2e-t48-ginger',  'E2E T48 Ginger',  1),
  (pg_temp.fx('mi48:B:hot'),   pg_temp.fx('B'), 'tea_temperature', 'e2e-t48-hot',     'E2E T48 Hot',     1),
  (pg_temp.fx('mi48:B:shake'), pg_temp.fx('B'), 'shake',           'e2e-t48-vanilla', 'E2E T48 Vanilla', 1);

-- helpers ------------------------------------------------------------------------------------------------------
-- try48(setup[], probe): every setup statement, then the probe, all as the owner, in a subtransaction that is
-- always rolled back. Returns 'ok' (probe succeeded), '<sqlstate> <message>' (probe failed) or
-- 'setup failed: <sqlstate> <message>'. Never raises (null-safe red: one not-ok line per case).
create function pg_temp.try48(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception when others then
      v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
      raise exception 'try48 rollback' using errcode = 'WP048';
    end;
    begin
      execute p_probe;
      v := 'ok';
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'try48 rollback' using errcode = 'WP048';
  exception when sqlstate 'WP048' then
    null;
  end;
  return v;
end $$;

-- visit insert naming `kind` explicitly. p_m = membership label 'X@C' or null; p_u = user label or null;
-- p_center = center label. Active, service day 2026-12-15, no end_reason (all other visits CHECKs hold).
create function pg_temp.vk48(p_visit text, p_kind text, p_center text, p_token int,
                             p_m text default null, p_u text default null) returns text language sql stable as $$
  select format('insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, '
                'request_id) values (%L, %L, %L, %L, %L, ''2026-12-15'', %s, ''active'', gen_random_uuid())',
                pg_temp.fx(p_visit), p_kind,
                case when p_m is null then null else pg_temp.fx('m:' || p_m) end,
                case when p_u is null then null else pg_temp.fx(p_u) end,
                pg_temp.fx(p_center), p_token)
$$;
-- guest visit at a center: kind guest, no membership, no user
create function pg_temp.g48(p_visit text, p_center text default 'A', p_token int default 1) returns text
language sql stable as $$ select pg_temp.vk48(p_visit, 'guest', p_center, p_token) $$;
-- member visit WITHOUT naming kind (the 04 insert text; kind comes from the default after M4)
create function pg_temp.mv48(p_visit text, p_m text, p_token int default 2) returns text language sql stable as $$
  select format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, status, '
                'request_id) values (%L, %L, %L, %L, ''2026-12-15'', %s, ''active'', gen_random_uuid())',
                pg_temp.fx(p_visit), pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)),
                pg_temp.fx(split_part(p_m, '@', 2)), p_token)
$$;

-- tea (queued) / shake (locked) order on a visit; items of p_center; p_u = user label or null (guest)
create function pg_temp.tea48(p_order text, p_visit text, p_u text default null, p_center text default 'A')
returns text language sql stable as $$
  select format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
                'temperature_id, temperature_code, temperature_label, surprise) '
                'values (%L, %L, %L, %L, ''tea'', ''queued'', %L, ''e2e-t48-ginger'', ''E2E T48 Ginger'', %L, '
                '''e2e-t48-hot'', ''E2E T48 Hot'', false)',
                pg_temp.fx(p_order), pg_temp.fx(p_visit), case when p_u is null then null else pg_temp.fx(p_u) end,
                pg_temp.fx(p_center), pg_temp.fx('mi48:' || p_center || ':tea'), pg_temp.fx('mi48:' || p_center || ':hot'))
$$;
create function pg_temp.shake48(p_order text, p_visit text, p_u text default null, p_center text default 'A')
returns text language sql stable as $$
  select format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label) '
                'values (%L, %L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t48-vanilla'', ''E2E T48 Vanilla'')',
                pg_temp.fx(p_order), pg_temp.fx(p_visit), case when p_u is null then null else pg_temp.fx(p_u) end,
                pg_temp.fx(p_center), pg_temp.fx('mi48:' || p_center || ':shake'))
$$;

-- audit row naming a visit (object_type visit), actor S (staff at A), codes and token only (D-23)
create function pg_temp.au48(p_visit text, p_action text) returns text language sql stable as $$
  select format('insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, after) '
                'values (%L, ''staff'', %L, ''visit'', %L, %L, %L::jsonb)',
                pg_temp.fx('S'), p_action, pg_temp.fx(p_visit), pg_temp.fx('A'), '{"kind": "guest", "token_no": 1}')
$$;

-- ledger row for membership 'X@C' naming visit p_visit (optional subscription / voided entry / order_ref labels)
create function pg_temp.le48(p_m text, p_type text, p_qty int, p_visit text, p_sub text default null,
                             p_voids text default null, p_ref text default null) returns text language sql stable as $$
  select format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, '
                'subscription_id, voids_entry_id, order_ref, visit_id) values (%L, %L, %L, %L, %s, %L, %L, %L, %L)',
                pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx(split_part(p_m, '@', 2)),
                p_type, p_qty,
                case when p_sub is null then null else pg_temp.fx(p_sub) end,
                case when p_voids is null then null else pg_temp.fx(p_voids) end,
                p_ref, pg_temp.fx(p_visit))
$$;

-- probe that forces the deferred checks (H-4) and, when they pass, defers them again: a subtransaction that commits
-- drops its saved SET CONSTRAINTS state, so try48's final rollback alone would leave `all immediate` for the rest of
-- the file (0024/0036 pattern). A failing check aborts the block, which restores the mode itself.
create function pg_temp.imm48() returns text language sql immutable as $$
  select 'do $imm48$ begin set constraints all immediate; set constraints all deferred; end $imm48$'
$$;

-- '<sqlstate>' of a try48 result (first word; 'setup' for a failed setup)
create function pg_temp.st48(p text) returns text language sql immutable as $$ select split_part(p, ' ', 1) $$;

create temp table t48_msg (k text primary key, v text not null);
insert into pg_temp.t48_msg (k, v) values
  ('shape',     '23514 new row for relation "visits" violates check constraint "visits_kind_shape"'),
  ('center_fk', '23503 insert or update on table "visits" violates foreign key constraint "visits_center_fk"'),
  ('user',      '23514 orders: user does not match the visit'),
  ('ovc_fk',    '23503 insert or update on table "orders" violates foreign key constraint "orders_visit_center_fk"'),
  ('guest',     '23514 visits: a guest visit needs one tea, one shake, no ledger row and its audit row'),
  ('member',    '23514 visits: a visit needs one tea, one shake and one debit'),
  ('ident',     '42501 visits: only status, ended_at and end_reason may change'),
  ('reserved',  '22023 credit_ledger: entry type reserved'),
  ('cl_shape',  '23514 new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"'),
  ('cl_fk',     '23503 insert or update on table "credit_ledger" violates foreign key constraint "credit_ledger_visit_fk"');
create function pg_temp.m48(p_k text) returns text language sql stable as $$
  select v from pg_temp.t48_msg where k = p_k
$$;

-- AC-B8 visits_kind_shape (4) -------------------------------------------------------------------------------------
select is(pg_temp.try48(null, pg_temp.vk48('g48:1', 'guest', 'A', 1, 'M@A', null)),
  pg_temp.m48('shape'), 'AC-B8 0048: guest + membership → 23514 visits_kind_shape');
select is(pg_temp.try48(null, pg_temp.vk48('g48:1', 'guest', 'A', 1, null, 'M')),
  pg_temp.m48('shape'), 'AC-B8 0048: guest + user → 23514 visits_kind_shape');
select is(pg_temp.try48(null, pg_temp.vk48('v48:1', 'member', 'A', 2, null, null)),
  pg_temp.m48('shape'), 'AC-B8 0048: member without membership → 23514 visits_kind_shape');
select is(pg_temp.try48(null, pg_temp.vk48('v48:1', 'member', 'A', 2, 'M@A', null)),
  pg_temp.m48('shape'), 'AC-B8 0048: member with membership and null user → 23514 visits_kind_shape');

-- AC-B8 visits_center_fk (2) --------------------------------------------------------------------------------------
select is(pg_temp.try48(null, pg_temp.vk48('g48:1', 'guest', 'c48:unknown', 1)),
  pg_temp.m48('center_fk'), 'AC-B8 0048: guest at an unknown center → 23503 visits_center_fk');
-- member variant: visits_membership_fk fails too, so only the SQLSTATE is pinned
select is(pg_temp.st48(pg_temp.try48(null, pg_temp.vk48('v48:1', 'member', 'c48:unknown', 2, 'M@A', 'M'))),
  '23503', 'AC-B8 0048: member at an unknown center → 23503 (SQLSTATE only)');

-- AC-B8 orders: user match (orders_before_insert), FKs (5) --------------------------------------------------------
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.tea48('o48:tea', 'g48:1', 'M')),
  pg_temp.m48('user'), 'AC-B8 0048: order with a user on a guest visit → 23514 orders: user does not match the visit');
select is(pg_temp.try48(array[pg_temp.vk48('v48:1', 'member', 'A', 2, 'M@A', 'M')], pg_temp.tea48('o48:tea', 'v48:1', 'MAB')),
  pg_temp.m48('user'), 'AC-B8 0048: member order with another user → 23514 orders: user does not match the visit');
select is(pg_temp.try48(array[pg_temp.vk48('v48:1', 'member', 'A', 2, 'M@A', 'M')], pg_temp.tea48('o48:tea', 'v48:1', null)),
  pg_temp.m48('user'), 'AC-B8 0048: member order with a null user → 23514 orders: user does not match the visit');
-- both order FKs fail: SQLSTATE only (green on arrival: orders_visit_fk already refuses it)
select is(pg_temp.st48(pg_temp.try48(null, pg_temp.tea48('o48:tea', 'v48:unknown', 'M'))),
  '23503', 'AC-B8 0048: order with an unknown visit_id → 23503');
-- guest visit at A, order at B with B's items and no user: only orders_visit_center_fk can fail
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.tea48('o48:tea', 'g48:1', null, 'B')),
  pg_temp.m48('ovc_fk'), 'AC-B8 0048: order center_id ≠ its visit''s → 23503 orders_visit_center_fk');

-- AC-B8 deferred visits_complete, guest branch (6) and member message (1) ------------------------------------------
select is(pg_temp.try48(array[pg_temp.g48('g48:1'), pg_temp.shake48('o48:shake', 'g48:1'),
                              pg_temp.au48('g48:1', 'visit.guest_created')],
                        pg_temp.imm48()),
  pg_temp.m48('guest'), 'AC-B8 0048: guest without tea → 23514 guest message (visits_complete)');
select is(pg_temp.try48(array[pg_temp.g48('g48:1'), pg_temp.tea48('o48:tea', 'g48:1'),
                              pg_temp.au48('g48:1', 'visit.guest_created')],
                        pg_temp.imm48()),
  pg_temp.m48('guest'), 'AC-B8 0048: guest without shake → 23514 guest message (visits_complete)');
-- orders_one_per_kind would refuse the second tea (23505) before the commit check: dropped inside this case only
select is(pg_temp.try48(array['alter table public.orders drop constraint orders_one_per_kind',
                              pg_temp.g48('g48:1'), pg_temp.tea48('o48:tea', 'g48:1'), pg_temp.tea48('o48:tea2', 'g48:1'),
                              pg_temp.shake48('o48:shake', 'g48:1'), pg_temp.au48('g48:1', 'visit.guest_created')],
                        pg_temp.imm48()),
  pg_temp.m48('guest'), 'AC-B8 0048: guest with two teas → 23514 guest message (visits_complete)');
select is(pg_temp.try48(array[pg_temp.g48('g48:1'), pg_temp.tea48('o48:tea', 'g48:1'), pg_temp.shake48('o48:shake', 'g48:1')],
                        pg_temp.imm48()),
  pg_temp.m48('guest'), 'AC-B8 0048: guest without its visit.guest_created row → 23514 guest message (visits_complete)');
select is(pg_temp.try48(array[pg_temp.g48('g48:1'), pg_temp.tea48('o48:tea', 'g48:1'), pg_temp.shake48('o48:shake', 'g48:1'),
                              pg_temp.au48('g48:1', 'visit.checked_in')],
                        pg_temp.imm48()),
  pg_temp.m48('guest'), 'AC-B8 0048: guest with another action''s audit row only → 23514 guest message (visits_complete)');
select is(pg_temp.try48(array[pg_temp.g48('g48:1'), pg_temp.tea48('o48:tea', 'g48:1'), pg_temp.shake48('o48:shake', 'g48:1'),
                              pg_temp.au48('g48:1', 'visit.guest_created')],
                        pg_temp.imm48()),
  'ok', 'AC-B8 0048: complete guest visit commits (one tea, one shake, no ledger row, its visit.guest_created row)');
-- green on arrival: the 04 member rule and message, verbatim (member visit built with the 04 insert text)
select is(pg_temp.try48(array[pg_temp.mv48('v48:1', 'M@A'), pg_temp.tea48('o48:tea', 'v48:1', 'M'),
                              pg_temp.shake48('o48:shake', 'v48:1', 'M')],
                        pg_temp.imm48()),
  pg_temp.m48('member'), 'AC-B8 0048: member message verbatim (member visit without its debit → 23514)');

-- AC-B8 kind is immutable (1) ---------------------------------------------------------------------------------------
select is(pg_temp.try48(array[pg_temp.mv48('v48:1', 'M@A')],
                        format('update public.visits set kind = ''guest'' where id = %L', pg_temp.fx('v48:1'))),
  pg_temp.m48('ident'), 'AC-B8 0048: update visits set kind → 42501');

-- AC-B6 DB part: ledger rows naming a guest visit (8) ---------------------------------------------------------------
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('M@A', 'debit', -1, 'g48:1')),
  pg_temp.m48('reserved'), 'AC-B6 0048: debit naming a guest visit → 22023');
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('M@A', 'refund', 1, 'g48:1')),
  pg_temp.m48('reserved'), 'AC-B6 0048: refund naming a guest visit → 22023');
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('M@A', 'adjustment', 1, 'g48:1')),
  pg_temp.m48('reserved'), 'AC-B6 0048: adjustment naming a guest visit → 22023');
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('M@A', 'grant', 1, 'g48:1', 's:M@A', null, 'E2E-T48-0001')),
  pg_temp.m48('cl_shape'), 'AC-B6 0048: grant naming a guest visit → 23514 credit_ledger_shape');
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('M@A', 'grant_void', -5, 'g48:1', 's:M@A', 'e:M@A:g')),
  pg_temp.m48('cl_shape'), 'AC-B6 0048: grant_void naming a guest visit → 23514 credit_ledger_shape');
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('MAB@A', 'opening_balance', 1, 'g48:1')),
  pg_temp.m48('cl_shape'), 'AC-B6 0048: opening_balance naming a guest visit → 23514 credit_ledger_shape');
select is(pg_temp.try48(array[pg_temp.g48('g48:1')], pg_temp.le48('M@A', 'opening_balance_void', -10, 'g48:1', null, 'e:M@A:ob')),
  pg_temp.m48('cl_shape'), 'AC-B6 0048: opening_balance_void naming a guest visit → 23514 credit_ledger_shape');
select is(pg_temp.try48(array[pg_temp.g48('g48:1'),
                              'alter table public.credit_ledger disable trigger credit_ledger_reserved_types'],
                        pg_temp.le48('M@A', 'debit', -1, 'g48:1')),
  pg_temp.m48('cl_fk'), 'AC-B6 0048: reserved-types trigger disabled → 23503 credit_ledger_visit_fk');

-- T-B11: the commit-time ledger clause of the guest branch, as prosrc text (1) ---------------------------------------
select ok(coalesce((select p.prosrc ~ ('new\.kind\s*=\s*''guest''.*'
                                       'exists\s*\(\s*select\s+1\s+from\s+public\.credit_ledger\s+e\s+where\s+e\.visit_id\s*=\s*new\.id\s*\).*'
                                       '''visits: a guest visit needs one tea, one shake, no ledger row and its audit row''')
                      from pg_proc p where p.oid = to_regprocedure('private.visits_check_complete()')), false),
  'T-B11 0048: visits_check_complete prosrc holds the guest ledger clause');

-- M4 catalog (6) ------------------------------------------------------------------------------------------------------
select is(array(select e.enumlabel::text from pg_enum e
                 where e.enumtypid = to_regtype('public.visit_kind') order by e.enumsortorder),
  array['member', 'guest']::text[], 'M4 0048: enum visit_kind = {member, guest} (in this order)');
select is((select format('%s|not_null=%s|default=%s',
                         regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', ''), a.attnotnull::text,
                         regexp_replace(pg_get_expr(d.adbin, d.adrelid), '::public\.', '::'))
             from pg_attribute a
             left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where a.attrelid = 'public.visits'::regclass and a.attname = 'kind' and not a.attisdropped),
  'visit_kind|not_null=true|default=''member''::visit_kind', 'M4 0048: visits.kind visit_kind default ''member'' not null');
select is((select string_agg(format('%s.%s:%s', c.relname::text, a.attname::text,
                                    case when a.attnotnull then 'not null' else 'nullable' end),
                             ',' order by c.relname::text collate "C", a.attname::text collate "C")
             from pg_attribute a join pg_class c on c.oid = a.attrelid
            where not a.attisdropped
              and ((a.attrelid = 'public.visits'::regclass and a.attname in ('membership_id', 'user_id'))
                   or (a.attrelid = 'public.orders'::regclass and a.attname = 'user_id'))),
  'orders.user_id:nullable,visits.membership_id:nullable,visits.user_id:nullable',
  'M4 0048: visits.membership_id, visits.user_id, orders.user_id nullable');
-- definitions compared without whitespace, parentheses and the public. prefix (deparse layout is not the contract)
select is((select string_agg(format('%s.%s:%s:%s:%s',
                                    regexp_replace(k.conrelid::regclass::text, '^public\.', ''), k.conname::text,
                                    k.contype::text,
                                    case when k.contype = 'f' then k.confdeltype::text else '-' end,
                                    lower(regexp_replace(regexp_replace(pg_get_constraintdef(k.oid), 'public\.', '', 'g'),
                                                         '[[:space:]()]', '', 'g'))),
                             ' ; ' order by k.conname::text collate "C")
             from pg_constraint k
            where k.connamespace = 'public'::regnamespace
              and k.conname in ('visits_kind_shape', 'visits_center_fk', 'visits_center_ident', 'orders_visit_center_fk')),
  'orders.orders_visit_center_fk:f:r:foreignkeyvisit_id,center_idreferencesvisitsid,center_idondeleterestrict'
  || ' ; visits.visits_center_fk:f:r:foreignkeycenter_idreferencescentersidondeleterestrict'
  || ' ; visits.visits_center_ident:u:-:uniqueid,center_id'
  || ' ; visits.visits_kind_shape:c:-:checkkind=''member''::visit_kind=membership_idisnotnullandmembership_idisnull=user_idisnull',
  'M4 0048: four constraints (visits_kind_shape, visits_center_fk, visits_center_ident, orders_visit_center_fk) with their definitions, FKs ON DELETE RESTRICT');
select ok(coalesce(to_regtype('public.visit_kind') is not null
                   and has_type_privilege('authenticated', to_regtype('public.visit_kind'), 'USAGE')
                   and has_type_privilege('service_role', to_regtype('public.visit_kind'), 'USAGE'), false),
  'M4 0048: visit_kind USAGE for authenticated and service_role');

-- the three restated trigger functions: per function, the roles among PUBLIC/anon/authenticated/service_role that
-- hold EXECUTE ('none' expected; 'missing' when the function does not exist)
create function pg_temp.exec48(p_sig text) returns text language plpgsql stable as $$
declare v_oid oid := to_regprocedure(p_sig); v text;
begin
  if v_oid is null then
    return p_sig || ':missing';
  end if;
  select string_agg(r, ',' order by ri) into v
    from unnest(array['PUBLIC', 'anon', 'authenticated', 'service_role']) with ordinality as u(r, ri)
   where case r
           when 'PUBLIC' then exists (select 1 from pg_proc p
                                       cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                      where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE')
           else has_function_privilege(r, v_oid, 'EXECUTE')
         end;
  return p_sig || ':' || coalesce(v, 'none');
end $$;
select is(pg_temp.exec48('private.visits_before_update()') || ' | ' || pg_temp.exec48('private.orders_before_insert()')
          || ' | ' || pg_temp.exec48('private.visits_check_complete()'),
  'private.visits_before_update():none | private.orders_before_insert():none | private.visits_check_complete():none',
  'M4 0048: three trigger functions: no EXECUTE for PUBLIC/anon/authenticated/service_role');

select * from finish();
rollback;
