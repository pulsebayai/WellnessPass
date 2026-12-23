-- 04 step A3 (M1 part 1): menu_items, visits, orders table rules as the migration owner. AC-6 (backstop shape),
-- AC-8 (token unique), AC-11 (never deleted), FR-2, CHK-01. Spec: Data model → M1 types and tables, M1 triggers;
-- Test strategy §1 rows 6, 8, 11 and §4 ("Canceled order", "Shake locked until tea completed").
-- Grants are 0023/0028's subject; this file proves constraints, row triggers and FKs (as owner, which bypasses RLS
-- and holds every privilege), plus DELETE/TRUNCATE for anon, authenticated and service_role (AC-11).
-- H-4 (I-3): every visit is created inside pg_temp.try24, i.e. in a subtransaction that is always rolled back at the
-- end of its case, so no visit (and, from A4, no pending deferred `visits_complete` event) outlives its case.
-- Menu rows are created at top level (they queue no deferred event) with codes e2e-t24-*, so they cannot collide
-- with the menus A5 adds to the prelude.
-- A4 (appended at the end): the deferred constraint trigger visits_complete (AC-6 backstop, I-3, H-4). Each case
-- builds its own visit inside the throws_ok / lives_ok string (a DO block, run by pgTAP in a subtransaction), so
-- it is the only pending visits_complete event when the block forces `set constraints … immediate`; a failing
-- block is rolled back (its rows, its pending event and the constraint mode with it); the passing block sets the
-- constraint back to deferred as its last statement.
-- Fixtures: test-utils/isolation_prelude_04.psql (personas M, MAB; centers A, B; +91 90000 030xx, in-transaction,
-- rolled back; H-1). Labels only, no phone in any menu row except the deliberately refused one (a +91 90000 test
-- number). Tests never touch fixture wallets.
-- Red before A3: the first case aborts the file with 42P01 `relation "public.visits" does not exist` (try24 re-raises
-- a missing relation/type/function from its setup: structural red).
-- Red before A4 (the A4 part only; the A3 part stays green): catalog check finds no visits_complete trigger; the
-- blocks that insert a debit fail 42703 `column "visit_id" of relation "credit_ledger" does not exist`; the block
-- without a debit fails 42704 `constraint "visits_complete" does not exist`. The deferral guard is green before A4.
-- 05 contract change #6 (05 step A4, owner-approved): the completed/cancelled visit inserts (v24 and the two
-- visits_end_time cases) name the matching end_reason, so the same constraint still fires under 05 M1 (otherwise
-- visits_end_reason, alphabetically first, would); the status UPDATE case walks the orders first and names
-- end_reason = 'served'. Red before 05 M1: those 4 cases return 42703 `column "end_reason" of relation "visits"
-- does not exist` (not ok; the file runs to the end).
begin;
create extension if not exists pgtap with schema extensions;
select plan(118);

\ir test-utils/isolation_prelude_04.psql

-- labels for this file's rows (menu items at A and B, visits and orders created inside cases) ------------------
insert into pg_temp.iso_fx (label, id) values
  ('mi:A:tea',    '00000000-0000-4000-8000-0000000a2401'),
  ('mi:A:tea2',   '00000000-0000-4000-8000-0000000a2402'),
  ('mi:A:hot',    '00000000-0000-4000-8000-0000000a2403'),
  ('mi:A:shake',  '00000000-0000-4000-8000-0000000a2404'),
  ('mi:B:tea',    '00000000-0000-4000-8000-0000000a2411'),
  ('mi:B:hot',    '00000000-0000-4000-8000-0000000a2413'),
  ('mi:B:shake',  '00000000-0000-4000-8000-0000000a2414'),
  ('v24:1',       '00000000-0000-4000-8000-0000000b2401'),
  ('v24:2',       '00000000-0000-4000-8000-0000000b2402'),
  ('o24:tea',     '00000000-0000-4000-8000-0000000b2411'),
  ('o24:shake',   '00000000-0000-4000-8000-0000000b2412'),
  ('o24:x',       '00000000-0000-4000-8000-0000000b2413');

-- helpers ------------------------------------------------------------------------------------------------------
-- try24(persona, setup[], probe): runs every setup statement as owner, then the probe as the persona ('owner',
-- 'anon', 'service_role' or a prelude persona). Returns the probe's first column as text for a SELECT ('<null>'
-- when null), 'ok' for any other statement that succeeds, or '<sqlstate> <message>' when the probe fails.
-- Everything (setup, probe, sessions) is rolled back before it returns (H-4). A setup failure is returned as
-- 'setup failed: …'; a missing relation/type/function in the setup is re-raised (structural red, aborts the file).
create function pg_temp.try24(p_persona text, p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception
      when undefined_table or undefined_function or undefined_object or undefined_column then raise;
      when others then
        v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
        raise exception 'try24 rollback' using errcode = 'WP024';
    end;
    perform pg_temp.as04(p_persona);
    begin
      if p_probe ~* '^\s*select\M' then
        execute p_probe into v;
        v := coalesce(v, '<null>');
      else
        execute p_probe;
        v := 'ok';
      end if;
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    perform set_config('role', 'none', true);
    raise exception 'try24 rollback' using errcode = 'WP024';
  exception when sqlstate 'WP024' then
    null;
  end;
  return v;
end $$;

-- code24(result, sqlstate, description): ok when the result starts with that SQLSTATE (spec gives no message);
-- p_code may list alternatives separated by '|' where the spec leaves the refusing object open
create function pg_temp.code24(p_result text, p_code text, p_desc text) returns text language plpgsql as $$
begin
  if left(coalesce(p_result, ''), 5) = any(string_to_array(p_code, '|')) then
    return ok(true, p_desc);
  end if;
  return ok(false, p_desc) || E'\n' || diag(format('    want %s, got: %s', p_code, coalesce(p_result, '<null>')));
end $$;

-- visit insert: membership label 'X@C' (prelude m:X@C, user X, center C); status 'active' → ended_at null, else now()
-- 05 contract change #6 (A4): a non-active visit also names its matching end_reason (completed → served,
-- cancelled → staff_cancelled), so 05 M1's visits_end_reason CHECK holds and the case still tests what it named;
-- an active visit names no end_reason (the insert text is unchanged for it).
create function pg_temp.v24(p_visit text, p_m text, p_token int, p_status text default 'active',
                            p_day text default '2026-12-06') returns text language sql stable as $$
  select format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, status, ended_at%s, request_id) '
                'values (%L, %L, %L, %L, %L, %s, %L, %s%s, gen_random_uuid())',
                case when p_status = 'active' then '' else ', end_reason' end,
                pg_temp.fx(p_visit), pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)),
                pg_temp.fx(split_part(p_m, '@', 2)), p_day, p_token, p_status,
                case when p_status = 'active' then 'null' else 'now()' end,
                case p_status when 'active' then '' when 'completed' then ', ''served''' else ', ''staff_cancelled''' end)
$$;

-- tea order (valid shape unless the arguments say otherwise)
create function pg_temp.tea24(p_order text, p_visit text, p_m text, p_state text default 'queued',
                              p_item text default 'mi:A:tea', p_temp text default 'mi:A:hot',
                              p_surprise boolean default false, p_extra text default '') returns text language sql stable as $$
  select format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
                'temperature_id, temperature_code, temperature_label, surprise%s) '
                'values (%L, %L, %L, %L, ''tea'', %L, %L, ''e2e-t24-ginger'', ''E2E T24 Ginger'', %L, ''e2e-t24-hot'', ''E2E T24 Hot'', %L%s)',
                case when p_extra = '' then '' else ', queued_at, state_changed_at, created_at' end,
                pg_temp.fx(p_order), pg_temp.fx(p_visit), pg_temp.fx(split_part(p_m, '@', 1)),
                pg_temp.fx(split_part(p_m, '@', 2)), p_state, pg_temp.fx(p_item), pg_temp.fx(p_temp), p_surprise,
                case when p_extra = '' then '' else ', ' || p_extra end)
$$;

-- shake order (valid shape unless the arguments say otherwise)
create function pg_temp.shake24(p_order text, p_visit text, p_m text, p_state text default 'locked',
                                p_item text default 'mi:A:shake', p_extra text default '') returns text language sql stable as $$
  select format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label%s) '
                'values (%L, %L, %L, %L, ''shake'', %L, %L, ''e2e-t24-vanilla'', ''E2E T24 Vanilla''%s)',
                case when p_extra = '' then '' else ', queued_at, state_changed_at, created_at' end,
                pg_temp.fx(p_order), pg_temp.fx(p_visit), pg_temp.fx(split_part(p_m, '@', 1)),
                pg_temp.fx(split_part(p_m, '@', 2)), p_state, pg_temp.fx(p_item),
                case when p_extra = '' then '' else ', ' || p_extra end)
$$;

-- visits (9): visits_one_active (CHK-01), visits_token_per_day (AC-8), visits_end_time ------------------------
-- first M1 reference of the file: before A3 it aborts here with 42P01 on public.visits
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.v24('v24:2', 'M@A', 2)),
  '23505 duplicate key value violates unique constraint "visits_one_active"',
  'visits_one_active: a second active visit for one membership → 23505');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.v24('v24:2', 'M@A', 2, 'completed')),
  'ok', 'visits_one_active is partial: a completed visit next to the active one is accepted');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.v24('v24:2', 'MAB@A', 2)),
  'ok', 'visits_one_active is per membership: another member''s active visit at the same center is accepted');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 7)], pg_temp.v24('v24:2', 'MAB@A', 7)),
  '23505 duplicate key value violates unique constraint "visits_token_per_day"',
  'visits_token_per_day: the same token twice at one center on one service day → 23505');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 7)], pg_temp.v24('v24:2', 'MAB@A', 7, 'active', '2026-12-07')),
  'ok', 'visits_token_per_day: the same token on the next service day is accepted');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 7)], pg_temp.v24('v24:2', 'MAB@B', 7)),
  'ok', 'visits_token_per_day: the same token at another center on the same day is accepted');
select is(
  pg_temp.try24('owner', null,
    format('insert into public.visits (membership_id, user_id, center_id, service_day, token_no, status, ended_at, request_id) '
           'values (%L, %L, %L, ''2026-12-06'', 1, ''active'', now(), gen_random_uuid())',
           pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'))),
  '23514 new row for relation "visits" violates check constraint "visits_end_time"',
  'visits_end_time: an active visit with ended_at → 23514');
select is(
  pg_temp.try24('owner', null,
    format('insert into public.visits (membership_id, user_id, center_id, service_day, token_no, status, ended_at, end_reason, request_id) '
           'values (%L, %L, %L, ''2026-12-06'', 1, ''completed'', null, ''served'', gen_random_uuid())',
           pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'))),
  '23514 new row for relation "visits" violates check constraint "visits_end_time"',
  'visits_end_time: a completed visit without ended_at → 23514');
select is(
  pg_temp.try24('owner', null,
    format('insert into public.visits (membership_id, user_id, center_id, service_day, token_no, status, ended_at, end_reason, request_id) '
           'values (%L, %L, %L, ''2026-12-06'', 1, ''cancelled'', null, ''staff_cancelled'', gen_random_uuid())',
           pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'))),
  '23514 new row for relation "visits" violates check constraint "visits_end_time"',
  'visits_end_time: a cancelled visit without ended_at → 23514');

-- menu fixtures (top level, owner) -----------------------------------------------------------------------------
insert into public.menu_items (id, center_id, kind, code, label, sort_order) values
  (pg_temp.fx('mi:A:tea'),   pg_temp.fx('A'), 'tea_flavor',      'e2e-t24-ginger',  'E2E T24 Ginger',  1),
  (pg_temp.fx('mi:A:tea2'),  pg_temp.fx('A'), 'tea_flavor',      'e2e-t24-lemon',   'E2E T24 Lemon',   2),
  (pg_temp.fx('mi:A:hot'),   pg_temp.fx('A'), 'tea_temperature', 'e2e-t24-hot',     'E2E T24 Hot',     1),
  (pg_temp.fx('mi:A:shake'), pg_temp.fx('A'), 'shake',           'e2e-t24-vanilla', 'E2E T24 Vanilla', 1),
  (pg_temp.fx('mi:B:tea'),   pg_temp.fx('B'), 'tea_flavor',      'e2e-t24-ginger',  'E2E T24 Ginger',  1),
  (pg_temp.fx('mi:B:hot'),   pg_temp.fx('B'), 'tea_temperature', 'e2e-t24-hot',     'E2E T24 Hot',     1),
  (pg_temp.fx('mi:B:shake'), pg_temp.fx('B'), 'shake',           'e2e-t24-vanilla', 'E2E T24 Vanilla', 1);

-- menu_items code/label checks (14): spec M1 CHECKs; the label check refuses an E.164 phone and a bcrypt prefix --
select throws_ok(
  format('insert into public.menu_items (center_id, kind, code, label) values (%L, ''shake'', %L, %L)', pg_temp.fx('A'), c, l),
  '23514', null, d)
  from (values
    (1,  'e2e-t24-l1', '+919000002401',                      'menu_items label holding an E.164 phone (+91 90000 test number) → 23514'),
    (2,  'e2e-t24-l2', 'E2E +919000002402 shake',            'menu_items label with an embedded E.164 phone → 23514'),
    (3,  'e2e-t24-l3', '$2a$08$e2et24e2et24e2et24e2e',       'menu_items label with a bcrypt $2a$ prefix → 23514'),
    (4,  'e2e-t24-l4', 'E2E $2b$08$e2et24',                  'menu_items label with an embedded bcrypt $2b$ prefix → 23514'),
    (5,  'e2e-t24-l5', ' E2E Padded',                        'menu_items label not trimmed → 23514'),
    (6,  'e2e-t24-l6', E'E2E\tTab',                          'menu_items label with a control character → 23514'),
    (7,  'e2e-t24-l7', '',                                   'menu_items empty label → 23514'),
    (8,  'e2e-t24-l8', repeat('x', 41),                      'menu_items label of 41 characters → 23514'),
    (9,  'E2E-Upper',  'E2E T24 Upper',                      'menu_items code with upper case → 23514'),
    (10, 'e2e--t24',   'E2E T24 Double',                     'menu_items code with an empty segment (--) → 23514'),
    (11, repeat('a', 41), 'E2E T24 Long',                    'menu_items code of 41 characters → 23514'),
    (12, '',           'E2E T24 Empty',                      'menu_items empty code → 23514')
  ) as x(i, c, l, d)
 order by i;
select throws_ok(
  format('insert into public.menu_items (center_id, kind, code, label, sort_order) values (%L, ''shake'', ''e2e-t24-s1'', ''E2E T24 S1'', 1000)', pg_temp.fx('A')),
  '23514', null, 'menu_items sort_order 1000 → 23514');
select lives_ok(
  format('insert into public.menu_items (center_id, kind, code, label, sort_order) values (%L, ''shake'', %L, %L, 999)',
         pg_temp.fx('A'), repeat('a', 40), 'E2E ' || repeat('x', 36)),
  'control: code of 40, label of 40 characters and sort_order 999 are accepted');

-- menu_items unique (center_id, kind, code) (3) ----------------------------------------------------------------
select throws_ok(
  format('insert into public.menu_items (center_id, kind, code, label) values (%L, ''tea_flavor'', ''e2e-t24-ginger'', ''E2E T24 Ginger Again'')', pg_temp.fx('A')),
  '23505', 'duplicate key value violates unique constraint "menu_items_code_per_center"',
  'menu_items_code_per_center: the same (center, kind, code) twice → 23505');
select lives_ok(
  format('insert into public.menu_items (center_id, kind, code, label) values (%L, ''shake'', ''e2e-t24-ginger'', ''E2E T24 Ginger Shake'')', pg_temp.fx('A')),
  'menu_items_code_per_center: the same code under another kind at the same center is accepted');
select lives_ok(
  format('insert into public.menu_items (center_id, kind, code, label) values (%L, ''tea_flavor'', ''e2e-t24-lemon'', ''E2E T24 Lemon'')', pg_temp.fx('B')),
  'menu_items_code_per_center: the same kind and code at another center is accepted');

-- orders (25) --------------------------------------------------------------------------------------------------
-- control (1): one tea queued + one shake locked on a visit is accepted
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A')],
                pg_temp.shake24('o24:shake', 'v24:1', 'M@A')),
  'ok', 'control: tea queued (flavor + temperature) and shake locked on one visit are accepted');

-- orders_shape per kind (5): the valid row with one field changed
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)],
    format('insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label) '
           'values (%L, %L, %L, ''tea'', ''queued'', %L, ''e2e-t24-ginger'', ''E2E T24 Ginger'')',
           pg_temp.fx('v24:1'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('mi:A:tea'))),
  '23514', 'orders_shape: tea without a temperature → 23514');
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)],
    format('insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, temperature_id, temperature_code) '
           'values (%L, %L, %L, ''tea'', ''queued'', %L, ''e2e-t24-ginger'', ''E2E T24 Ginger'', %L, ''e2e-t24-hot'')',
           pg_temp.fx('v24:1'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('mi:A:tea'), pg_temp.fx('mi:A:hot'))),
  '23514', 'orders_shape: tea with a temperature id but no temperature label → 23514');
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)],
    format('insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, temperature_id, temperature_code, temperature_label) '
           'values (%L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t24-vanilla'', ''E2E T24 Vanilla'', %L, ''e2e-t24-hot'', ''E2E T24 Hot'')',
           pg_temp.fx('v24:1'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('mi:A:shake'), pg_temp.fx('mi:A:hot'))),
  '23514', 'orders_shape: shake with a temperature → 23514');
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)],
    format('insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise) '
           'values (%L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t24-vanilla'', ''E2E T24 Vanilla'', true)',
           pg_temp.fx('v24:1'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('mi:A:shake'))),
  '23514', 'orders_shape: shake marked surprise → 23514');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)],
    pg_temp.tea24('o24:tea', 'v24:1', 'M@A', 'queued', 'mi:A:tea', 'mi:A:hot', true)),
  'ok', 'orders_shape: tea marked surprise (resolved flavor stored) is accepted');

-- orders_before_insert item kind (4): spec message 'orders: item kind'
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.tea24('o24:tea', 'v24:1', 'M@A', 'queued', 'mi:A:shake')),
  '23514 orders: item kind', 'orders_before_insert: tea whose item is a shake → 23514 orders: item kind');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.tea24('o24:tea', 'v24:1', 'M@A', 'queued', 'mi:A:hot')),
  '23514 orders: item kind', 'orders_before_insert: tea whose item is a temperature → 23514 orders: item kind');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.tea24('o24:tea', 'v24:1', 'M@A', 'queued', 'mi:A:tea', 'mi:A:tea2')),
  '23514 orders: item kind', 'orders_before_insert: tea whose temperature is a tea flavor → 23514 orders: item kind');
select is(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.shake24('o24:shake', 'v24:1', 'M@A', 'locked', 'mi:A:tea')),
  '23514 orders: item kind', 'orders_before_insert: shake whose item is a tea flavor → 23514 orders: item kind');

-- another center's item (1): refused by the composite FK (item_id, center_id) → 23503, or by orders_before_insert
-- if it looks the item up within the order's center → 23514 (the spec leaves the order of the two checks open)
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.tea24('o24:tea', 'v24:1', 'M@A', 'queued', 'mi:B:tea', 'mi:A:hot')),
  '23503|23514', 'orders: a tea at A whose flavor belongs to B is refused (23503 orders_item_fk or 23514 item kind)');

-- initial state (12; 11 E-2 adds 'ready' to both lists, green on arrival): 04 writes only tea queued / shake locked (§4 "Canceled order": out of scope, 05)
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.tea24('o24:tea', 'v24:1', 'M@A', st)),
  '23514', format('orders_before_insert: tea inserted as %s (not queued) → 23514', st))
  from unnest(array['locked', 'preparing', 'ready', 'served', 'completed', 'cancelled']) with ordinality as x(st, i)
 order by i;
select pg_temp.code24(
  pg_temp.try24('owner', array[pg_temp.v24('v24:1', 'M@A', 1)], pg_temp.shake24('o24:shake', 'v24:1', 'M@A', st)),
  '23514', format('orders_before_insert: shake inserted as %s (not locked) → 23514', st))
  from unnest(array['queued', 'preparing', 'ready', 'served', 'completed', 'cancelled']) with ordinality as x(st, i)
 order by i;

-- queued_at tea only; created_at = state_changed_at = now() set by the trigger (2): explicit values are overwritten
select is(
  pg_temp.try24('owner',
    array[pg_temp.v24('v24:1', 'M@A', 1),
          pg_temp.tea24('o24:tea', 'v24:1', 'M@A', 'queued', 'mi:A:tea', 'mi:A:hot', false,
                        'null, ''2000-01-01T00:00:00Z'', ''2000-01-01T00:00:00Z''')],
    format('select (queued_at = now() and state_changed_at = now() and created_at = now())::text from public.orders where id = %L',
           pg_temp.fx('o24:tea'))),
  'true', 'orders_before_insert: tea queued_at, state_changed_at and created_at = now() (null / older values overwritten)');
select is(
  pg_temp.try24('owner',
    array[pg_temp.v24('v24:1', 'M@A', 1),
          pg_temp.shake24('o24:shake', 'v24:1', 'M@A', 'locked', 'mi:A:shake',
                          '''2000-01-01T00:00:00Z'', ''2000-01-01T00:00:00Z'', ''2000-01-01T00:00:00Z''')],
    format('select (queued_at is null and state_changed_at = now() and created_at = now())::text from public.orders where id = %L',
           pg_temp.fx('o24:shake'))),
  'true', 'orders_before_insert: shake queued_at = null (a given value is cleared), state_changed_at and created_at = now()');

-- 3rd order on one visit (2): orders_one_per_kind
select is(
  pg_temp.try24('owner',
    array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A'), pg_temp.shake24('o24:shake', 'v24:1', 'M@A')],
    pg_temp.tea24('o24:x', 'v24:1', 'M@A', 'queued', 'mi:A:tea2')),
  '23505 duplicate key value violates unique constraint "orders_one_per_kind"',
  'orders_one_per_kind: a 3rd order (second tea) on one visit → 23505');
select is(
  pg_temp.try24('owner',
    array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A'), pg_temp.shake24('o24:shake', 'v24:1', 'M@A')],
    pg_temp.shake24('o24:x', 'v24:1', 'M@A')),
  '23505 duplicate key value violates unique constraint "orders_one_per_kind"',
  'orders_one_per_kind: a 3rd order (second shake) on one visit → 23505');

-- AC-11: DELETE and TRUNCATE → 42501 for anon, authenticated, service_role and owner (25) ----------------------
-- every case starts from one visit + tea + shake (menu rows at top level), so row triggers have rows to fire on
create temp table t24_full (setup text[] not null);
insert into pg_temp.t24_full
values (array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A'), pg_temp.shake24('o24:shake', 'v24:1', 'M@A')]);
select is(
  pg_temp.try24('owner', (select setup from pg_temp.t24_full),
    format('select (select count(*) from public.visits where id = %L) || ''/'' || (select count(*) from public.orders where visit_id = %L)'
           || ' || ''/'' || (select count(*) from public.menu_items where center_id = %L)',
           pg_temp.fx('v24:1'), pg_temp.fx('v24:1'), pg_temp.fx('A'))),
  '1/2/6', 'AC-11 precondition: the case setup holds 1 visit, 2 orders and 6 menu items at A (so DELETE has rows)');

create function pg_temp.del24(p_table text, p_op text) returns text language sql stable as $$
  select case p_op
    when 'DELETE' then case p_table
      when 'visits'     then format('delete from public.visits where id = %L', pg_temp.fx('v24:1'))
      when 'orders'     then format('delete from public.orders where visit_id = %L', pg_temp.fx('v24:1'))
      when 'menu_items' then format('delete from public.menu_items where center_id = %L', pg_temp.fx('A')) end
    when 'TRUNCATE' then format('truncate public.%I cascade', p_table) end
$$;

-- TRUNCATE on visits runs without the visit-insert setup: an inserted visit queues the deferred visits_complete
-- event (A4), and Postgres refuses TRUNCATE on a table with pending trigger events (55006) before any BEFORE
-- TRUNCATE trigger runs. The statement trigger needs no rows; the precondition above still proves DELETE has rows.
select is(
  pg_temp.try24(r, case when t = 'visits' and o = 'TRUNCATE' then '{}'::text[] else (select setup from pg_temp.t24_full) end,
                pg_temp.del24(t, o)),
  case when r = 'owner' then format('42501 %s is append-only', t) else format('42501 permission denied for table %s', t) end,
  format('AC-11: %s %s on %s → 42501 (%s)', r, o, t, case when r = 'owner' then 'append-only trigger' else 'no grant' end))
  from unnest(array['visits', 'orders', 'menu_items']) with ordinality as a(t, ti)
 cross join unnest(array['DELETE', 'TRUNCATE']) with ordinality as b(o, oi)
 cross join unnest(array['anon', 'M', 'service_role', 'owner']) with ordinality as c(r, ri)
 order by ti, oi, ri;

-- identity UPDATE → 42501 (27): menu_items (id, center_id, kind, code, created_at), visits (all but status,
-- ended_at), orders (all but state, state_changed_at, queued_at); messages are not in the spec, so SQLSTATE only
select throws_ok(
  format('update public.menu_items set %s where id = %L', s, pg_temp.fx('mi:A:shake')),
  '42501', null, format('menu_items_before_update: owner UPDATE of %s → 42501', c))
  from (values
    (1, 'id',         'id = gen_random_uuid()'),
    (2, 'center_id',  format('center_id = %L', pg_temp.fx('B'))),
    (3, 'kind',       'kind = ''tea_flavor'''),
    (4, 'code',       'code = ''e2e-t24-renamed'''),
    (5, 'created_at', 'created_at = created_at - interval ''1 second''')
  ) as x(i, c, s)
 order by i;

select pg_temp.code24(
  pg_temp.try24('owner', (select setup from pg_temp.t24_full),
    format('update public.visits set %s where id = %L', s, pg_temp.fx('v24:1'))),
  '42501', format('visits_before_update: owner UPDATE of %s → 42501', c))
  from (values
    (1, 'id',                'id = gen_random_uuid()'),
    (2, 'membership_id',     format('membership_id = %L', pg_temp.fx('m:MAB@A'))),
    (3, 'user_id',           format('user_id = %L', pg_temp.fx('MAB'))),
    (4, 'center_id',         format('center_id = %L', pg_temp.fx('B'))),
    (5, 'service_day',       'service_day = service_day + 1'),
    (6, 'token_no',          'token_no = token_no + 1'),
    (7, 'accepted_at',       'accepted_at = accepted_at - interval ''1 second'''),
    (8, 'scan_to_submit_ms', 'scan_to_submit_ms = 1234'),
    (9, 'request_id',        'request_id = gen_random_uuid()')
  ) as x(i, c, s)
 order by i;

select pg_temp.code24(
  pg_temp.try24('owner', (select setup from pg_temp.t24_full),
    format('update public.orders set %s where id = %L', s, pg_temp.fx('o24:tea'))),
  '42501', format('orders_before_update: owner UPDATE of %s → 42501', c))
  from (values
    (1,  'id',                'id = gen_random_uuid()'),
    (2,  'visit_id',          'visit_id = gen_random_uuid()'),
    (3,  'user_id',           format('user_id = %L', pg_temp.fx('MAB'))),
    (4,  'center_id',         format('center_id = %L', pg_temp.fx('B'))),
    (5,  'kind',              'kind = ''shake'''),
    (6,  'item_id',           format('item_id = %L', pg_temp.fx('mi:A:tea2'))),
    (7,  'item_code',         'item_code = ''e2e-t24-lemon'''),
    (8,  'item_label',        'item_label = ''E2E T24 Lemon'''),
    (9,  'temperature_id',    'temperature_id = gen_random_uuid()'),
    (10, 'temperature_code',  'temperature_code = ''e2e-t24-cold'''),
    (11, 'temperature_label', 'temperature_label = ''E2E T24 Cold'''),
    (12, 'surprise',          'surprise = not surprise'),
    (13, 'created_at',        'created_at = created_at - interval ''1 second''')
  ) as x(i, c, s)
 order by i;

-- allowed columns update as owner (5) ---------------------------------------------------------------------------
select lives_ok(
  format('update public.menu_items set label = ''E2E T24 Lemon Renamed'', sort_order = 5, is_active = false, '
         'updated_at = ''2000-01-01T00:00:00Z'' where id = %L', pg_temp.fx('mi:A:tea2')),
  'menu_items_before_update: owner UPDATE of label, sort_order and is_active is accepted');
select is(
  (select label || '|' || sort_order || '|' || is_active || '|' || (updated_at = now()) from public.menu_items where id = pg_temp.fx('mi:A:tea2')),
  'E2E T24 Lemon Renamed|5|false|true',
  'menu_items_before_update: the update is stored and updated_at = now() (an explicit older value is overwritten)');
-- 05 contract change #6 (A4): the orders are walked first (tea → completed, shake unlocked → served) and the
-- UPDATE names end_reason = 'served', so the visit it completes is a valid 05 visit; the property (the row
-- trigger accepts an UPDATE of the free columns) is unchanged
select is(
  pg_temp.try24('owner',
    (select setup from pg_temp.t24_full)
    || array(select format('update public.orders set state = %L%s where id = %L', s,
                           case when s = 'queued' then ', queued_at = now()'
                                when s = 'preparing' then ', owner_id = gen_random_uuid()' else '' end, pg_temp.fx(o))
               -- 11 A5 (E-2): the start names an owner (orders: owner required); preparing → ready → served
               from (values (1, 'o24:tea', 'preparing'), (2, 'o24:tea', 'ready'), (3, 'o24:tea', 'served'),
                            (4, 'o24:tea', 'completed'), (5, 'o24:shake', 'queued'), (6, 'o24:shake', 'preparing'),
                            (7, 'o24:shake', 'ready'), (8, 'o24:shake', 'served'))
                    as w(i, o, s)
              order by i),
    format('update public.visits set status = ''completed'', ended_at = now(), end_reason = ''served'' where id = %L', pg_temp.fx('v24:1'))),
  'ok', 'visits_before_update: owner UPDATE of status, ended_at and end_reason is accepted (orders walked to tea completed, shake served)');
select is(
  pg_temp.try24('owner', (select setup from pg_temp.t24_full),
    format('update public.orders set state = ''preparing'', state_changed_at = now(), queued_at = now(), owner_id = %L where id = %L',
           md5('e2e-t24-owner')::uuid, pg_temp.fx('o24:tea'))),
  'ok', 'orders_before_update: owner UPDATE of a tea''s state, state_changed_at, queued_at and owner_id (11 E-2: the start names its owner) is accepted');
select is(
  pg_temp.try24('owner', (select setup from pg_temp.t24_full),
    format('update public.orders set state = ''queued'', state_changed_at = now(), queued_at = now() where id = %L', pg_temp.fx('o24:shake'))),
  'ok', 'orders_before_update: owner UPDATE of a shake''s state, state_changed_at and queued_at (unlock shape) is accepted');

-- FKs into / out of the three tables are ON DELETE RESTRICT (2) ---------------------------------------------------
select is_empty($$
  select format('%s → %s (%s): confdeltype %s', c.conrelid::regclass, c.confrelid::regclass, c.conname, c.confdeltype)
    from pg_constraint c
   where c.contype = 'f'
     and (c.conrelid in ('public.menu_items'::regclass, 'public.visits'::regclass, 'public.orders'::regclass)
          or c.confrelid in ('public.menu_items'::regclass, 'public.visits'::regclass, 'public.orders'::regclass))
     and c.confdeltype <> 'r'
$$, 'AC-11: every FK into or out of menu_items, visits and orders is ON DELETE RESTRICT (confdeltype = r)');
select ok(
  array(select format('%s→%s', c.conrelid::regclass, c.confrelid::regclass) from pg_constraint c where c.contype = 'f')
  @> array['menu_items→centers', 'visits→center_memberships', 'orders→visits', 'orders→menu_items'],
  'AC-11 catalog check is not vacuous: it sees menu_items→centers, visits→center_memberships, orders→visits, orders→menu_items');

-- A4: deferred constraint trigger visits_complete (AC-6 DB backstop, AC-2; I-3, H-4) (6) -------------------------
-- debit −1 for visit p_visit on membership p_m ('X@C'); the A4 trigger accepts it only for a visit of this
-- transaction (accepted_at = now()), so it is always built in the same block as its visit
create function pg_temp.d24(p_visit text, p_m text) returns text language sql stable as $$
  select format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id) '
                'values (%L, %L, %L, ''debit'', -1, %L)',
                pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx(split_part(p_m, '@', 2)),
                pg_temp.fx(p_visit))
$$;
-- one DO block: the given statements in order (each built by the helpers above)
create function pg_temp.do24(p_stmts text[]) returns text language sql stable as $$
  select format('do $do24$ begin %s; end $do24$', array_to_string(p_stmts, '; '))
$$;

select is(
  (select format('%s|deferrable=%s|initially_deferred=%s|tgtype=%s|constraint=%s|enabled=%s',
                 t.tgfoid::regproc, t.tgdeferrable, t.tginitdeferred, t.tgtype, t.tgconstraint <> 0, t.tgenabled)
     from pg_trigger t
    where t.tgrelid = 'public.visits'::regclass and t.tgname = 'visits_complete'),
  'private.visits_check_complete|deferrable=t|initially_deferred=t|tgtype=5|constraint=t|enabled=O',
  'visits_complete: constraint trigger AFTER INSERT FOR EACH ROW, DEFERRABLE INITIALLY DEFERRED, runs private.visits_check_complete()');

-- guard (green before A4 as well): an incomplete visit raises nothing at statement end (the check is deferred);
-- the block then raises its own WP241, so the visit and its pending event are rolled back with it (H-4)
select throws_ok(
  format('do $do24$ begin %s; raise exception ''visit inserted, nothing raised'' using errcode = ''WP241''; end $do24$',
         pg_temp.v24('v24:1', 'M@A', 1)),
  'WP241', 'visit inserted, nothing raised',
  'visits_complete is deferred: a visit without orders or debit raises nothing when inserted (guard)');

select throws_ok(
  pg_temp.do24(array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.shake24('o24:shake', 'v24:1', 'M@A'),
                     pg_temp.d24('v24:1', 'M@A'), 'set constraints public.visits_complete immediate']),
  '23514', 'visits: a visit needs one tea, one shake and one debit',
  'AC-6 backstop: visit + shake + debit, no tea → set constraints visits_complete immediate → 23514');
select throws_ok(
  pg_temp.do24(array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A'),
                     pg_temp.d24('v24:1', 'M@A'), 'set constraints public.visits_complete immediate']),
  '23514', 'visits: a visit needs one tea, one shake and one debit',
  'AC-6 backstop: visit + tea + debit, no shake (tea-only order) → set constraints visits_complete immediate → 23514');
select throws_ok(
  pg_temp.do24(array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A'),
                     pg_temp.shake24('o24:shake', 'v24:1', 'M@A'), 'set constraints public.visits_complete immediate']),
  '23514', 'visits: a visit needs one tea, one shake and one debit',
  'AC-6 backstop: visit + tea + shake, no debit → set constraints visits_complete immediate → 23514');
-- last case of the file: the complete visit stays in the (rolled-back) test transaction, its event already fired
select lives_ok(
  pg_temp.do24(array[pg_temp.v24('v24:1', 'M@A', 1), pg_temp.tea24('o24:tea', 'v24:1', 'M@A'),
                     pg_temp.shake24('o24:shake', 'v24:1', 'M@A'), pg_temp.d24('v24:1', 'M@A'),
                     'set constraints public.visits_complete immediate',
                     'set constraints public.visits_complete deferred']),
  'AC-6 backstop: visit + tea + shake + −1 debit → set constraints visits_complete immediate passes (then deferred again)');

select * from finish();
rollback;
