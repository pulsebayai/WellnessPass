-- 05 isolation matrix (AC-17, AC-18, AC-20; D-56). Spec: §Isolation matrix (12 personas: the 04 eleven + SC staff@C
-- inactive; writes + service_role), Data model → "M1 RLS policies", "M1 helpers", "M1 views", grants summary;
-- Test strategy §1 rows 17, 18, 20 and §6. Built up across steps (P-9: each part covers the objects of its step):
--   part 1 (A6, this part): one read cell per spec cell × 12 personas for visits, orders, menu_items (SELECT),
--     my_visits (+4 cols), staff_queue, staff_unserved_visits and ledger_history.visit_token_no; the "member_name"
--     cells (S, SM, CA: A names; CB: B names); the extra cells (queue_member_name / visit_refunded as S on a B
--     membership, as T, as a dead session (deleted auth.sessions row, D-34), as SC, as a member, as PA, as anon;
--     SM's own B member visit never in SM's staff_queue); INSERT/UPDATE/DELETE/TRUNCATE on the three views
--     (my_visits, staff_queue, staff_unserved_visits) refused for the 12 personas + service_role; own coverage guard
--     (every public view over visits/orders/menu_items is in this matrix) + a seed guard.
--   part 2 (A7; AC-19b, D-59; spec §Isolation matrix platform_settings rows, Test strategy §6): platform_settings
--     SELECT of the 3 granted value columns × 12 personas (anon 42501; M, MAB, M2, T, MC, SC 0 rows; S, SM, CA, CB,
--     PA exactly 1 row holding the defaults 2000/2000/60 — the read selects only the 3 value columns, whose grant is
--     pinned exactly by 0037 part 4); `select id` / `updated_by` / `updated_at` → 42501 for the 12 client personas
--     (no column grant); INSERT/UPDATE/DELETE/TRUNCATE → 42501 for the 12 + service_role; 2 extra cells (dead
--     session of S and of PA → 0 rows, D-34); platform_settings joins the required list (guards (a)–(c), (e)).
--   part 3 (A8; spec §Isolation matrix "EXECUTE queue_*, member_complete_tea …: no for every client persona"):
--     EXECUTE public.queue_advance_order(uuid, uuid, text, uuid, public.order_state) and
--     public.member_complete_tea(uuid, uuid, text, uuid) → 42501 for each of the 12 client personas (24 cells, a
--     call with null arguments, so a granted call would write nothing either), + 1 guard: both functions exist
--     (to_regprocedure; a missing function is one not-ok line, never an abort). Kept out of iso5_matrix so guards
--     (c)/(e) keep their part 1–2 meaning.
--   part 4 (A9; same spec row, "EXECUTE queue_*, … private.close_*: no for every client persona"): EXECUTE
--     public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean), public.queue_refund_visit(uuid, uuid, text,
--     uuid, text) and private.close_visit(uuid, public.visit_end_reason) → 42501 for each of the 12 client personas
--     (36 cells, null arguments, so a granted call would write nothing either; private: anon and authenticated also
--     lack USAGE on the schema, 42501 either way), + 1 guard: the three exist (to_regprocedure). Kept out of
--     iso5_matrix (guards (c)/(e) unchanged).
--   part 5 (A10; same spec row, "EXECUTE … private.day_close_visit: no for every client persona"): EXECUTE
--     private.day_close_visit(uuid, text) → 42501 for each of the 12 client personas (12 cells, null arguments; anon
--     and authenticated also lack USAGE on schema private, 42501 either way), + 1 guard: the function exists
--     (to_regprocedure). Kept out of iso5_matrix (guards (c)/(e) unchanged).
--   part 6 (A11; same spec row, "EXECUTE … tv_board: no for every client persona"; AC-19: service_role only in 05,
--     06 picks its access path): EXECUTE public.tv_board(text) → 42501 for each of the 11 authenticated client
--     personas (11 cells, called with the slug of the active center A, which has today's orders, so a granted call
--     would return rows), + 1 guard: the function exists (to_regprocedure). Kept out of iso5_matrix (guards (c)/(e)
--     unchanged). From 06-M1 (06 existing-test change #3, owner 11 Dec decision 3; D-60; 06 AC-16): the anon cell
--     is "anon tv_board(A) = the owner's rows" (row-array equality), + 1 owner guard: tv_board(A) and tv_board(B)
--     are each ≥ 1 row and disjoint as (token_no, kind, state) rows, + 4 AC-16 cells: anon tv_board(B) = owner's B
--     rows, anon tv_board(B) holds none of A's (token_no, kind, state) rows, and the same two for A vs B. Rows, not
--     token numbers: seed05 gives A and B the same token numbers today (A: tea 1 preparing, shake 2 queued; B: tea 1
--     and tea 2 queued). A failed anon call is not ok, never "no overlap".
--   part 7 (05 T10 fix T1b, issue #82; t10-fix.md §6 "No cross-center leak"): a direct call of the D-24 helper
--     private.queue_visit_extras(false) (today) and (true) (cancelled, last 7 service days) returns only the caller's
--     staff-center visits: S, SM, CA → exactly A's (todayA / unservedA), CB → exactly B's (todayB / unservedB);
--     PA (no center role), T (PIN change pending), SC (staff only at inactive C), dead:S (deleted session, D-34) and
--     M (member only) → 0 rows; anon → 42501 (no EXECUTE, no USAGE on private); + 1 guard: the function exists.
-- Table writes (INSERT/UPDATE/DELETE/TRUNCATE on visits, orders, menu_items) stay in 0023 (unchanged cells).
-- View writes: a write to a view that is not auto-updatable fails in the rewriter before any privilege check
-- (55000 "cannot insert into view"; TRUNCATE of a view: 42809 "is not a table"; checked on PG 16), so a view write cell is ok on
-- 42501 or that structural refusal (a diag line names the SQLSTATE seen); that no client role holds INSERT/UPDATE/
-- DELETE/TRUNCATE on the views is pinned exactly by 0037 (table_privs_are).
-- Fixtures: test-utils/isolation_prelude_05.psql + pg_temp.seed05() (see that file: today/stale/cancelled visits at
-- A, B, C, one refunded visit, SC, the extra members XA/XA2/XB and SM's B membership; +91 90000 030xx,
-- in-transaction, rolled back; H-1). Tests never touch fixture wallets.
-- No case aborts the file (tester A-5): every read goes through check_rows05 / q05 and every refusal through
-- check_refused05, which turn a missing relation or function into one not-ok line.
-- Red before A6 (A5 built; CI db):
--   * guard (b): staff_queue, staff_unserved_visits missing;
--   * the S/SM/CA/CB/PA cells of visits, orders, menu_items: 0 rows (04 policies: member-only), e.g.
--     'S visits SELECT = {…all@A…}' has {} — and SM's cells have only SM's own rows;
--   * every staff_queue / staff_unserved_visits cell (anon included) and their 52 write cells: 42P01
--     `relation "public.staff_queue" does not exist`;
--   * ledger_history CA/CB/PA cells: visit_token_no null (the #null twins) instead of the tokens;
--   * the extra cells calling the helpers: 42883 `function private.queue_member_name(uuid) does not exist`
--     (… visit_refunded …); the member_name cells and SM's staff_queue cell: 42P01;
--   guards that hold before A6 too: the member cells (M, MAB, M2, T, MC, SC), my_visits cells and my_visits writes,
--   guards (a), (c), (d), (e), the seed guard, and the anon helper cell (anon has no USAGE on private: 42501 either way).
-- Red before A7 (part 2; A6 built; CI db): guard (b) `{platform_settings}` missing; all 12 + 36 + 52 platform_settings
--   matrix cells and the 2 dead-session cells: 42P01 `relation "public.platform_settings" does not exist` (the
--   0-row cells too: check_rows05 / q05 report the error, never an empty set). Part 1 lines stay green.
-- Red before A8 (part 3; A7 built; CI db): the existence guard (to_regprocedure null) and the 24 EXECUTE cells:
--   42883 `function public.queue_advance_order(uuid, uuid, text, uuid, order_state) does not exist` /
--   `function public.member_complete_tea(uuid, uuid, text, uuid) does not exist` (check_refused05 wants 42501 and
--   names the SQLSTATE seen). Parts 1–2 stay green.
-- Red before A9 (part 4; A8 built; CI db): the part 4 guard (the three functions missing) and its 36 EXECUTE cells:
--   42883 `function public.queue_cancel_visit(…) does not exist` / `… queue_refund_visit(…) …` / `function
--   private.close_visit(uuid, visit_end_reason) does not exist` (check_refused05 wants 42501). Parts 1–3 stay green.
-- Red before A10 (part 5; A9 built; CI db): the part 5 guard (day_close_visit missing) and 11 of its 12 EXECUTE
--   cells (M … SC): 42883 `function private.day_close_visit(uuid, text) does not exist` (check_refused05 wants 42501);
--   the anon cell is green before A10 too (anon has no USAGE on schema private: 42501). Parts 1–4 stay green.
-- Red before A11 (part 6; A10 built; CI db): the part 6 guard (tv_board missing) and all 12 EXECUTE cells (anon
--   included: anon has USAGE on schema public): 42883 `function public.tv_board(text) does not exist`
--   (check_refused05 wants 42501 and names the SQLSTATE seen). Parts 1–5 stay green.
-- Red before 06-M1 (part 6 anon cells; 06 step 2; CI db): the anon cell and the 4 AC-16 cells: anon gets
--   `42501 permission denied for function tv_board` instead of rows. The 11 authenticated cells, the existence guard
--   and the 06 owner guard stay green.
-- Red before T2 (part 7, 05-M4 missing; CI db): the guard (to_regprocedure null) and the 18 authenticated cells:
--   42883 `function private.queue_visit_extras(boolean) does not exist` (check_rows05 / q05 report it). The 2 anon
--   cells are green before T2 too (anon has no USAGE on schema private: 42501 either way). Parts 1–6 stay green.
begin;
create extension if not exists pgtap with schema extensions;

\ir test-utils/isolation_prelude_05.psql

-- matrix tables --------------------------------------------------------------------------------------------------
create temp table iso5_matrix (
  ord int generated always as identity,
  object text not null, op text not null, persona text not null, expected text not null,
  codes text[]);                                     -- null = a read cell (expected labels); else the refusal codes
create temp table iso5_sql (object text not null, op text not null, sql text not null, primary key (object, op));
-- objects this file must cover; writes = the object also needs INSERT/UPDATE/DELETE/TRUNCATE × 13 here
create temp table iso5_required (object text primary key, kind text not null check (kind in ('table', 'view')),
                                 writes boolean not null);
-- views over visits/orders/menu_items that another file covers (none in part 1)
create temp table iso5_covered_elsewhere (object text primary key, test_file text not null);
grant select on pg_temp.iso5_matrix, pg_temp.iso5_sql, pg_temp.iso5_required, pg_temp.iso5_covered_elsewhere to public;
-- 07 §9 #9 (ruled by the owner 12 Dec 11:32): console_audit_events (07-M3) reads visits/orders through its left joins,
-- so guard (d) sees it; its matrix and its own coverage guard are in 0041
insert into pg_temp.iso5_covered_elsewhere (object, test_file) values
  ('console_audit_events', '0041_isolation_07.test.sql');

insert into pg_temp.iso5_required (object, kind, writes) values
  ('visits',                'table', false),   -- writes: 0023
  ('orders',                'table', false),   -- writes: 0023
  ('menu_items',            'table', false),   -- writes: 0023
  ('my_visits',             'view',  true),
  ('staff_queue',           'view',  true),
  ('staff_unserved_visits', 'view',  true),
  ('ledger_history',        'view',  false),   -- 03 view: its 03 cells and writes stay in 0020; token cell here
  ('platform_settings',     'table', true);    -- part 2 (A7): reads, column refusals and writes all here

-- label-set helpers (pure label arithmetic on the seed's naming: v4:/v5: visit → its two orders / its debit)
create function pg_temp.ord05(p text) returns text language sql immutable as $$
  select coalesce(string_agg(o, ',' order by o collate "C"), '')
    from (select case when v like 'v4:%' then 'o4:' else 'o5:' end || substr(v, 4) || s as o
            from unnest(string_to_array(p, ',')) as u(v)
           cross join (values (':tea'), (':shake')) as x(s)
           where v <> '') q
$$;
create function pg_temp.deb05(p text) returns text language sql immutable as $$
  select coalesce(string_agg(d, ',' order by d collate "C"), '')
    from (select case when v like 'v4:%' then 'e4:' else 'e5:' end || substr(v, 4) || ':d' as d
            from unnest(string_to_array(p, ',')) as u(v)
           where v <> '') q
$$;
-- visit sets (seed04 + seed05)
create temp table iso5_set (name text primary key, labels text not null);
insert into pg_temp.iso5_set (name, labels) values
  ('A',  'v4:M@A,v4:MAB@A,v4:M2@A,v4:SM@A,v4:T@A,v5:XA@A:d7,v5:XA@A:d6,v5:XA@A:y,v5:XA2@A:r,v5:XA2@A:now,v5:SM@A:now'),
  ('B',  'v4:MAB@B,v5:SM@B:now,v5:XB@B:c,v5:XB@B:now'),
  ('C',  'v4:MC@C,v5:MC@C:c,v5:MC@C:now'),
  -- staff_queue: today's visits of the center, any status (stale v5:XA@A:y and every older visit absent)
  ('todayA', 'v5:XA2@A:r,v5:XA2@A:now,v5:SM@A:now'),
  ('todayB', 'v5:SM@B:now,v5:XB@B:now'),
  -- staff_unserved_visits: cancelled, service day d−6 … d (v5:XA@A:d7 and the day_closed v4:SM@A of 2026-12-01 out)
  ('unservedA', 'v5:XA@A:d6,v5:XA2@A:r'),
  ('unservedB', 'v5:XB@B:c');
create function pg_temp.set05(p text) returns text language sql stable as $$
  select labels from pg_temp.iso5_set where name = p
$$;

-- read SQL (one uuid column; check_rows05 maps fixture ids to labels, other ids are ignored) ----------------------
insert into pg_temp.iso5_sql (object, op, sql) values
  ('visits',                'SELECT', $q$ select id from public.visits $q$),
  ('orders',                'SELECT', $q$ select id from public.orders $q$),
  ('menu_items',            'SELECT', $q$ select id from public.menu_items $q$),
  ('my_visits',             'SELECT', $q$ select visit_id from public.my_visits $q$),
  ('staff_queue',           'SELECT', $q$ select visit_id from public.staff_queue $q$),
  ('staff_unserved_visits', 'SELECT', $q$ select visit_id from public.staff_unserved_visits $q$),
  -- ledger_history.visit_token_no: label e*:…:d (or the refund) when the token is that visit's token, its #null
  -- twin when the row is visible with a null token, nothing for a wrong token; '' = no such row at all
  ('ledger_history',        'SELECT', $q$ select case when h.visit_token_no is null then t.null_id
                                                      when h.visit_token_no = t.token_no then h.id end
                                             from public.ledger_history h
                                             join pg_temp.iso05_tokens t on t.entry_id = h.id $q$);

-- read cells (spec §Isolation matrix; 12 personas) -----------------------------------------------------------------
-- SM is staff@A + member@A and (prelude_05) member@B: SM's member cells include its own B visit / B menu.
insert into pg_temp.iso5_matrix (object, op, persona, expected)
select x.object, 'SELECT', x.persona, x.expected
  from (values
    -- visits SELECT: 42501 | own@A | own@A,B | own | all@A | all@A (+ own@B) | all@A | all@B | all | 0 | 0 | 0
    (1, 'visits', 'anon', '42501'),
    (1, 'visits', 'M',    'v4:M@A'),
    (1, 'visits', 'MAB',  'v4:MAB@A,v4:MAB@B'),
    (1, 'visits', 'M2',   'v4:M2@A'),
    (1, 'visits', 'S',    pg_temp.set05('A')),
    (1, 'visits', 'SM',   pg_temp.set05('A') || ',v5:SM@B:now'),
    (1, 'visits', 'CA',   pg_temp.set05('A')),
    (1, 'visits', 'CB',   pg_temp.set05('B')),
    (1, 'visits', 'PA',   pg_temp.set05('A') || ',' || pg_temp.set05('B') || ',' || pg_temp.set05('C')),
    (1, 'visits', 'T',    ''),
    (1, 'visits', 'MC',   ''),
    (1, 'visits', 'SC',   ''),
    -- orders SELECT: the two orders of each visit in the visits cell
    (2, 'orders', 'anon', '42501'),
    (2, 'orders', 'M',    pg_temp.ord05('v4:M@A')),
    (2, 'orders', 'MAB',  pg_temp.ord05('v4:MAB@A,v4:MAB@B')),
    (2, 'orders', 'M2',   pg_temp.ord05('v4:M2@A')),
    (2, 'orders', 'S',    pg_temp.ord05(pg_temp.set05('A'))),
    (2, 'orders', 'SM',   pg_temp.ord05(pg_temp.set05('A') || ',v5:SM@B:now')),
    (2, 'orders', 'CA',   pg_temp.ord05(pg_temp.set05('A'))),
    (2, 'orders', 'CB',   pg_temp.ord05(pg_temp.set05('B'))),
    (2, 'orders', 'PA',   pg_temp.ord05(pg_temp.set05('A') || ',' || pg_temp.set05('B') || ',' || pg_temp.set05('C'))),
    (2, 'orders', 'T',    ''),
    (2, 'orders', 'MC',   ''),
    (2, 'orders', 'SC',   ''),
    -- menu_items SELECT: 42501 | active@A | active@A,B | active@A | all@A | all@A (+ active@B) | all@A | all@B | all | 0 | 0 | 0
    (3, 'menu_items', 'anon', '42501'),
    (3, 'menu_items', 'M',    'mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'MAB',  'mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2,mi4:B:hot,mi4:B:shake,mi4:B:tea'),
    (3, 'menu_items', 'M2',   'mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'S',    'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'SM',   'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2,mi4:B:hot,mi4:B:shake,mi4:B:tea'),
    (3, 'menu_items', 'CA',   'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'CB',   'mi4:B:hot,mi4:B:off,mi4:B:shake,mi4:B:tea'),
    (3, 'menu_items', 'PA',   'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2,mi4:B:hot,mi4:B:off,mi4:B:shake,mi4:B:tea,mi4:C:hot,mi4:C:shake,mi4:C:tea'),
    (3, 'menu_items', 'T',    ''),
    (3, 'menu_items', 'MC',   ''),
    (3, 'menu_items', 'SC',   ''),
    -- my_visits (+4 cols) SELECT: 42501 | own@A | own@A,B | own | 0 | own (A, + B) | 0 | 0 | 0 | 0 | 0 | 0
    (4, 'my_visits', 'anon', '42501'),
    (4, 'my_visits', 'M',    'v4:M@A'),
    (4, 'my_visits', 'MAB',  'v4:MAB@A,v4:MAB@B'),
    (4, 'my_visits', 'M2',   'v4:M2@A'),
    (4, 'my_visits', 'S',    ''),
    (4, 'my_visits', 'SM',   'v4:SM@A,v5:SM@A:now,v5:SM@B:now'),
    (4, 'my_visits', 'CA',   ''),
    (4, 'my_visits', 'CB',   ''),
    (4, 'my_visits', 'PA',   ''),
    (4, 'my_visits', 'T',    ''),
    (4, 'my_visits', 'MC',   ''),
    (4, 'my_visits', 'SC',   ''),
    -- staff_queue SELECT: 42501 | 0 | 0 | 0 | today@A | today@A | today@A | today@B | 0 | 0 | 0 | 0
    (5, 'staff_queue', 'anon', '42501'),
    (5, 'staff_queue', 'M',    ''),
    (5, 'staff_queue', 'MAB',  ''),
    (5, 'staff_queue', 'M2',   ''),
    (5, 'staff_queue', 'S',    pg_temp.set05('todayA')),
    (5, 'staff_queue', 'SM',   pg_temp.set05('todayA')),
    (5, 'staff_queue', 'CA',   pg_temp.set05('todayA')),
    (5, 'staff_queue', 'CB',   pg_temp.set05('todayB')),
    (5, 'staff_queue', 'PA',   ''),
    (5, 'staff_queue', 'T',    ''),
    (5, 'staff_queue', 'MC',   ''),
    (5, 'staff_queue', 'SC',   ''),
    -- staff_unserved_visits SELECT: 42501 | 0 | 0 | 0 | cancelled 7 d@A | same | same | @B | 0 | 0 | 0 | 0
    (6, 'staff_unserved_visits', 'anon', '42501'),
    (6, 'staff_unserved_visits', 'M',    ''),
    (6, 'staff_unserved_visits', 'MAB',  ''),
    (6, 'staff_unserved_visits', 'M2',   ''),
    (6, 'staff_unserved_visits', 'S',    pg_temp.set05('unservedA')),
    (6, 'staff_unserved_visits', 'SM',   pg_temp.set05('unservedA')),
    (6, 'staff_unserved_visits', 'CA',   pg_temp.set05('unservedA')),
    (6, 'staff_unserved_visits', 'CB',   pg_temp.set05('unservedB')),
    (6, 'staff_unserved_visits', 'PA',   ''),
    (6, 'staff_unserved_visits', 'T',    ''),
    (6, 'staff_unserved_visits', 'MC',   ''),
    (6, 'staff_unserved_visits', 'SC',   ''),
    -- ledger_history.visit_token_no: 42501 | own | own | own | 0 rows | own | A rows filled | B rows filled | filled | 0 | 0 | 0
    (7, 'ledger_history', 'anon', '42501'),
    (7, 'ledger_history', 'M',    'e4:M@A:d'),
    (7, 'ledger_history', 'MAB',  'e4:MAB@A:d,e4:MAB@B:d'),
    (7, 'ledger_history', 'M2',   'e4:M2@A:d'),
    (7, 'ledger_history', 'S',    ''),
    (7, 'ledger_history', 'SM',   'e4:SM@A:d,e5:SM@A:now:d,e5:SM@B:now:d'),
    (7, 'ledger_history', 'CA',   pg_temp.deb05(pg_temp.set05('A')) || ',e5:XA2@A:r:refund'),
    (7, 'ledger_history', 'CB',   pg_temp.deb05(pg_temp.set05('B'))),
    (7, 'ledger_history', 'PA',   pg_temp.deb05(pg_temp.set05('A') || ',' || pg_temp.set05('B') || ',' || pg_temp.set05('C'))
                                  || ',e5:XA2@A:r:refund'),
    (7, 'ledger_history', 'T',    ''),
    (7, 'ledger_history', 'MC',   ''),
    (7, 'ledger_history', 'SC',   '')
  ) as x(oi, object, persona, expected)
  join pg_temp.iso_personas_05 p on p.persona = x.persona
 order by x.oi, p.ord;

-- view writes: "INSERT/UPDATE/DELETE/TRUNCATE any 04/05 table or view" for the three views × 13 (incl. service_role)
insert into pg_temp.iso5_sql (object, op, sql)
select v, o, case o
         when 'INSERT'   then format('insert into public.%I (visit_id) values (gen_random_uuid())', v)
         when 'UPDATE'   then format('update public.%I set token_no = 1', v)
         when 'DELETE'   then format('delete from public.%I', v)
         when 'TRUNCATE' then format('truncate public.%I', v) end
  from unnest(array['my_visits', 'staff_queue', 'staff_unserved_visits']) as a(v)
 cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as b(o);
insert into pg_temp.iso5_matrix (object, op, persona, expected, codes)
select v, o, p.persona, 'refused',
       case when o = 'TRUNCATE' then array['42501', '42809'] else array['42501', '55000'] end
  from unnest(array['my_visits', 'staff_queue', 'staff_unserved_visits']) with ordinality as a(v, vi)
 cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as b(o, oi)
 cross join pg_temp.iso_personas_05 p
 order by vi, oi, p.ord;

-- part 2 (A7): platform_settings ---------------------------------------------------------------------------------
-- The read maps the single row to a label: 'ps:defaults' when it holds exactly 2000/2000/60 (no test changes the row
-- before this file runs; 0039 and the console-admin cases restore it), else 'ps:other' (shows up as a mismatch).
-- It selects only the 3 granted value columns, so the cell proves the row is visible through them.
insert into pg_temp.iso_fx (label, id) values
  ('ps:defaults', '00000000-0000-4000-8000-000000059001'),
  ('ps:other',    '00000000-0000-4000-8000-000000059002');
insert into pg_temp.iso5_sql (object, op, sql) values
  ('platform_settings', 'SELECT', $q$ select case when staff_poll_interval_ms = 2000 and tv_poll_interval_ms = 2000
                                                   and tv_served_linger_s = 60
                                              then '00000000-0000-4000-8000-000000059001'::uuid
                                              else '00000000-0000-4000-8000-000000059002'::uuid end
                                        from public.platform_settings $q$),
  ('platform_settings', 'SELECT id',         $q$ select id from public.platform_settings $q$),
  ('platform_settings', 'SELECT updated_by', $q$ select updated_by from public.platform_settings $q$),
  ('platform_settings', 'SELECT updated_at', $q$ select updated_at from public.platform_settings $q$),
  ('platform_settings', 'INSERT',   $q$ insert into public.platform_settings default values $q$),
  ('platform_settings', 'UPDATE',   $q$ update public.platform_settings set staff_poll_interval_ms = 1000 $q$),
  ('platform_settings', 'DELETE',   $q$ delete from public.platform_settings $q$),
  ('platform_settings', 'TRUNCATE', $q$ truncate public.platform_settings $q$);
-- reads: 42501 | 0 | 0 | 0 | 1 row | 1 row | 1 row | 1 row | 1 row | 0 | 0 | 0 (spec §Isolation matrix)
insert into pg_temp.iso5_matrix (object, op, persona, expected)
select 'platform_settings', 'SELECT', p.persona,
       case when p.persona = 'anon' then '42501'
            when p.persona in ('S', 'SM', 'CA', 'CB', 'PA') then 'ps:defaults'
            else '' end
  from pg_temp.iso_personas_05 p
 where p.persona <> 'service_role'
 order by p.ord;
-- id / updated_by / updated_at: no column grant → 42501 for every client persona (12)
insert into pg_temp.iso5_matrix (object, op, persona, expected, codes)
select 'platform_settings', 'SELECT ' || c, p.persona, 'refused', array['42501']
  from unnest(array['id', 'updated_by', 'updated_at']) with ordinality as a(c, ci)
 cross join pg_temp.iso_personas_05 p
 where p.persona <> 'service_role'
 order by ci, p.ord;
-- writes: 42501 for the 12 + service_role (no write grant for any client role or service_role; D-59)
insert into pg_temp.iso5_matrix (object, op, persona, expected, codes)
select 'platform_settings', o, p.persona, 'refused', array['42501']
  from unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as b(o, oi)
 cross join pg_temp.iso_personas_05 p
 order by oi, p.ord;

-- runner: one TAP line per matrix row of an object (as05 switches persona; every check is null-safe)
create function pg_temp.run_matrix05(p_object text) returns setof text language plpgsql as $$
declare r record;
begin
  for r in
    select m.ord, m.object, m.op, m.persona, m.expected, m.codes, s.sql
      from pg_temp.iso5_matrix m
      join pg_temp.iso5_sql s on s.object = m.object and s.op = m.op
     where m.object = p_object
     order by m.ord
  loop
    perform pg_temp.as05(r.persona);
    if r.codes is not null then
      return next pg_temp.check_refused05(r.sql, r.codes,
                    format('%s %s %s → refused (%s)', r.persona, r.object, r.op, array_to_string(r.codes, ' / ')));
    elsif r.expected = '42501' then
      return next pg_temp.check_refused05(r.sql, array['42501'], format('%s %s %s → 42501', r.persona, r.object, r.op));
    else
      return next pg_temp.check_rows05(r.sql, string_to_array(r.expected, ','),
                                       format('%s %s %s = {%s}', r.persona, r.object, r.op, r.expected));
    end if;
    perform set_config('role', 'none', true);
  end loop;
end $$;

-- plan: every matrix row + 5 guards + 1 seed guard + 4 member_name cells + 17 extra cells + 2 platform_settings
-- dead-session cells (part 2) + 1 guard and 24 EXECUTE cells (part 3) + 1 guard and 36 EXECUTE cells (part 4)
-- + 1 guard and 12 EXECUTE cells (part 5) + 1 guard and 11 authenticated EXECUTE cells + the anon cell + 1 owner
-- guard + 4 AC-16 cells (part 6; 06 change #3: 13 → 18)
select plan((select count(*)::int from pg_temp.iso5_matrix) + 29 + 25 + 37 + 13 + 18 + 21);

-- data (as owner; H-4: seed05 forces every deferred check once and defers again)
select pg_temp.seed05();

-- own coverage guard (5) -----------------------------------------------------------------------------------------
-- (a) the required list
select is(
  array(select r.object || ':' || r.kind || case when r.writes then '+writes' else '' end
          from pg_temp.iso5_required r order by r.object collate "C"),
  array['ledger_history:view', 'menu_items:table', 'my_visits:view+writes', 'orders:table',
        'platform_settings:table+writes', 'staff_queue:view+writes', 'staff_unserved_visits:view+writes',
        'visits:table'],
  'guard: required = visits, orders, menu_items (reads) + my_visits, staff_queue, staff_unserved_visits (reads + writes) + ledger_history (token cell) + platform_settings (reads + writes, part 2)');
-- (b) each required object exists in public with its kind; tables have RLS on; views are security_invoker
select is(
  array(select r.object from pg_temp.iso5_required r
         where not exists (
           select 1 from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relname = r.object
              and ((r.kind = 'table' and c.relkind in ('r', 'p') and c.relrowsecurity)
                   or (r.kind = 'view' and c.relkind = 'v' and coalesce('security_invoker=true' = any(c.reloptions), false))))
         order by r.object collate "C"),
  '{}'::text[],
  'guard: every required object exists (tables with RLS on, views with security_invoker = true); missing listed');
-- (c) every required cell is in the matrix with its SQL: SELECT × the 12 read personas; writes × 13
select is(
  array(select r.object || ' ' || o.op || ' ' || p.persona
          from pg_temp.iso5_required r
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) as o(op)
          join pg_temp.iso_personas_05 p on (o.op <> 'SELECT' or p.persona <> 'service_role')
         where (o.op = 'SELECT' or r.writes)
           and not exists (select 1 from pg_temp.iso5_matrix m
                            join pg_temp.iso5_sql s on s.object = m.object and s.op = m.op
                           where m.object = r.object and m.op = o.op and m.persona = p.persona)
         order by (r.object || ' ' || o.op || ' ' || p.persona) collate "C"),
  '{}'::text[],
  'guard: every required op × persona (reads: 12 personas incl. SC; view writes: + service_role) is in the matrix; missing cells listed');
-- (d) any view in public that reads visits, orders or menu_items is required here or covered elsewhere
select is(
  array(select distinct v.relname::text collate "C"
          from pg_rewrite rw
          join pg_class v on v.oid = rw.ev_class
          join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid
         where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm') and v.oid <> t.oid
           and t.relnamespace = 'public'::regnamespace
           and t.relname in ('menu_items', 'visits', 'orders')
           and v.relname not in (select object from pg_temp.iso5_required)
           and v.relname not in (select object from pg_temp.iso5_covered_elsewhere)
         order by 1),
  '{}'::text[],
  'guard: every public view over visits, orders or menu_items is in this matrix (or listed as covered elsewhere)');
-- (e) the matrix is not vacuous: 96 read cells (8 objects × 12), 208 write cells (3 views × 4 × 13 + platform_settings
-- 4 × 13) and 36 column-refusal cells (platform_settings id / updated_by / updated_at × 12)
select is(
  (select format('reads=%s writes=%s cols=%s',
                 count(*) filter (where codes is null),
                 count(*) filter (where codes is not null and expected = 'refused' and op not like 'SELECT %'),
                 count(*) filter (where codes is not null and expected = 'refused' and op like 'SELECT %'))
     from pg_temp.iso5_matrix),
  'reads=96 writes=208 cols=36',
  'guard: 96 read cells, 208 write cells (views + platform_settings) and 36 platform_settings column-refusal cells');

-- seed guard (1): as owner, the seed holds what the cells rely on, so an empty seed cannot pass a 0-row cell
select is(
  (select format('v5_visits=%s active=%s cancelled=%s v5_orders=%s v5_debits=%s refunds=%s v4_closed=%s sc_role=%s',
                 (select count(*) from public.visits where id in (select id from pg_temp.iso_fx where label like 'v5:%')),
                 (select count(*) from public.visits where status = 'active'
                     and id in (select id from pg_temp.iso_fx where label like 'v5:%')),
                 (select count(*) from public.visits where status = 'cancelled'
                     and id in (select id from pg_temp.iso_fx where label like 'v5:%')),
                 (select count(*) from public.orders where id in (select id from pg_temp.iso_fx where label like 'o5:%')),
                 (select count(*) from public.credit_ledger where entry_type = 'debit'
                     and id in (select id from pg_temp.iso_fx where label like 'e5:%:d')),
                 (select count(*) from public.credit_ledger where entry_type = 'refund'
                     and id = pg_temp.fx('e5:XA2@A:r:refund')),
                 (select count(*) from public.visits where status = 'cancelled' and end_reason = 'day_closed'
                     and id in (pg_temp.fx('v4:SM@A'), pg_temp.fx('v4:MC@C'))),
                 (select count(*) from public.role_assignments where id = pg_temp.fx('ra:SC@C') and revoked_at is null))),
  'v5_visits=11 active=6 cancelled=5 v5_orders=22 v5_debits=11 refunds=1 v4_closed=2 sc_role=1',
  'seed guard: 11 seed05 visits (6 active, 5 cancelled), 22 orders, 11 debits, 1 refund, 2 closed seed04 visits, SC staff@C');

-- matrix (96 reads + 208 writes + 36 column refusals): one statement per object, so a red object still prints its lines
select * from pg_temp.run_matrix05('visits');                 -- 12
select * from pg_temp.run_matrix05('orders');                 -- 12
select * from pg_temp.run_matrix05('menu_items');             -- 12
select * from pg_temp.run_matrix05('my_visits');              -- 12 + 52
select * from pg_temp.run_matrix05('staff_queue');            -- 12 + 52
select * from pg_temp.run_matrix05('staff_unserved_visits');  -- 12 + 52
select * from pg_temp.run_matrix05('ledger_history');         -- 12
select * from pg_temp.run_matrix05('platform_settings');      -- 12 + 36 + 52 (part 2)
reset role;

-- staff_queue.member_name (4): A names for S, SM, CA; B names for CB (per-center membership display names) -------
create function pg_temp.names05() returns text language sql as $$
  select pg_temp.q05($q$ select array_to_string(array(
                           select x.s from (
                             select pg_temp.lbl(visit_id) || '=' || coalesce(member_name, '<null>') as s from public.staff_queue
                           ) x order by x.s collate "C"), ';') $q$)
$$;
select pg_temp.as05('S');
select is(pg_temp.names05(),
  'v5:SM@A:now=E2E Iso5 Desk SM;v5:XA2@A:now=E2E Iso5 Desk XA2;v5:XA2@A:r=E2E Iso5 Desk XA2',
  'S staff_queue.member_name = the A membership names');
reset role;
select pg_temp.as05('SM');
select is(pg_temp.names05(),
  'v5:SM@A:now=E2E Iso5 Desk SM;v5:XA2@A:now=E2E Iso5 Desk XA2;v5:XA2@A:r=E2E Iso5 Desk XA2',
  'SM staff_queue.member_name = the A membership names');
reset role;
select pg_temp.as05('CA');
select is(pg_temp.names05(),
  'v5:SM@A:now=E2E Iso5 Desk SM;v5:XA2@A:now=E2E Iso5 Desk XA2;v5:XA2@A:r=E2E Iso5 Desk XA2',
  'CA staff_queue.member_name = the A membership names');
reset role;
select pg_temp.as05('CB');
select is(pg_temp.names05(),
  'v5:SM@B:now=E2E Iso5 Desk SM at B;v5:XB@B:now=E2E Iso5 Desk XB',
  'CB staff_queue.member_name = the B membership names');
reset role;

-- extra cells (17) -----------------------------------------------------------------------------------------------
create function pg_temp.name05(p_m text) returns text language sql as $$
  select pg_temp.q05(format('select private.queue_member_name(%L::uuid)', pg_temp.fx(p_m)))
$$;
create function pg_temp.refunded05(p_v text) returns text language sql as $$
  select pg_temp.q05(format('select private.visit_refunded(%L::uuid)::text', pg_temp.fx(p_v)))
$$;

select pg_temp.as05('S');
select is(pg_temp.name05('m:XA2@A'), 'E2E Iso5 Desk XA2',
  'extra: S queue_member_name(<membership at A>) = its display name (control)');
select is(pg_temp.name05('m:XB@B'), '<null>',
  'extra: S queue_member_name(<membership at B>) → null');
select is(pg_temp.refunded05('v5:XA2@A:r'), 'true',
  'extra: S visit_refunded(<refunded visit at A>) = true (control)');
select is(pg_temp.refunded05('v5:XA2@A:now'), 'false',
  'extra: S visit_refunded(<unrefunded visit at A>) = false');
reset role;

select pg_temp.as05('CB');
select is(pg_temp.refunded05('v5:XA2@A:r'), 'false',
  'extra: CB visit_refunded(<refunded visit at A>) = false (not CB''s center)');
select is(pg_temp.name05('m:XA2@A'), '<null>',
  'extra: CB queue_member_name(<membership at A>) → null');
reset role;

select pg_temp.as05('M');
select is(pg_temp.name05('m:M@A'), '<null>',
  'extra: M (member, no staff role) queue_member_name(own membership) → null');
reset role;

select pg_temp.as05('PA');
select is(pg_temp.name05('m:XA2@A'), '<null>',
  'extra: PA (no center role) queue_member_name(<membership at A>) → null (D-56: names only for own staff centers)');
reset role;

select pg_temp.as05('T');
select is(pg_temp.name05('m:XA2@A'), '<null>',
  'extra: T (PIN change pending) queue_member_name → null');
select is(pg_temp.refunded05('v5:XA2@A:r'), 'false',
  'extra: T (PIN change pending) visit_refunded → false');
reset role;

-- a dead session of S (the auth.sessions row named by the claims was deleted; D-34)
select pg_temp.as05('dead:S');
select is(pg_temp.name05('m:XA2@A'), '<null>',
  'extra: S with a dead session: queue_member_name → null');
select is(pg_temp.refunded05('v5:XA2@A:r'), 'false',
  'extra: S with a dead session: visit_refunded → false');
select is(pg_temp.q05($q$ select count(*)::text from public.staff_queue $q$), '0',
  'extra: S with a dead session: staff_queue → 0 rows');
reset role;

select pg_temp.as05('SC');
select is(pg_temp.name05('m:MC@C'), '<null>',
  'extra: SC (staff only at inactive C) queue_member_name(<membership at C>) → null');
select is(pg_temp.refunded05('v5:XA2@A:r'), 'false',
  'extra: SC visit_refunded(<refunded visit at A>) → false');
reset role;

-- SM is staff@A and member@B: SM's own B member visit is never in SM's staff_queue (and no B row at all)
select pg_temp.as05('SM');
select is(
  pg_temp.q05(format($q$ select format('own_b=%%s b_rows=%%s rows=%%s',
                                       count(*) filter (where visit_id = %L), count(*) filter (where center_id = %L),
                                       count(*))
                           from public.staff_queue $q$, pg_temp.fx('v5:SM@B:now'), pg_temp.fx('B'))),
  'own_b=0 b_rows=0 rows=3',
  'extra: SM''s own member visit at B is not in SM''s staff_queue (no B row; the 3 A rows of today)');
reset role;

-- anon: no EXECUTE on the helpers (no USAGE on private either)
select pg_temp.as05('anon');
select pg_temp.check_refused05(format('select private.queue_member_name(%L::uuid)', pg_temp.fx('m:XA2@A')),
  array['42501'], 'extra: anon queue_member_name → 42501');
reset role;

-- part 2 (A7): platform_settings with a dead session (the auth.sessions row named by the claims was deleted; D-34):
-- 0 rows for a staff and for a platform admin (the policy reads the D-24 helpers, which require a live session)
select pg_temp.as05('dead:S');
select is(pg_temp.q05($q$ select count(staff_poll_interval_ms)::text from public.platform_settings $q$), '0',
  'platform_settings: S with a dead session → 0 rows');
reset role;
select pg_temp.as05('dead:PA');
select is(pg_temp.q05($q$ select count(staff_poll_interval_ms)::text from public.platform_settings $q$), '0',
  'platform_settings: PA with a dead session → 0 rows');
reset role;

-- part 3 (A8): EXECUTE on the A8 queue functions → 42501 for every client persona -------------------------------
create temp table iso5_exec (ord int primary key, fn text not null, sql text not null);
grant select on pg_temp.iso5_exec to public;
insert into pg_temp.iso5_exec (ord, fn, sql) values
  (1, 'public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)',
   $q$ select public.queue_advance_order(null::uuid, null::uuid, null::text, null::uuid, null::public.order_state) $q$),
  (2, 'public.member_complete_tea(uuid, uuid, text, uuid)',
   $q$ select public.member_complete_tea(null::uuid, null::uuid, null::text, null::uuid) $q$);

-- guard (1): both exist, so the 42501 cells below are not vacuous
select is(
  array(select e.fn from pg_temp.iso5_exec e where to_regprocedure(e.fn) is null order by e.ord),
  '{}'::text[],
  'part 3 guard: public.queue_advance_order and public.member_complete_tea exist; missing listed');

-- 24 cells: 2 functions × the 12 client personas (anon … SC), each a call as that persona
create function pg_temp.run_exec05() returns setof text language plpgsql as $$
declare r record;
begin
  for r in
    select e.ord, e.fn, e.sql, p.ord as pord, p.persona
      from pg_temp.iso5_exec e
     cross join pg_temp.iso_personas_05 p
     where p.persona <> 'service_role'
     order by e.ord, p.ord
  loop
    perform pg_temp.as05(r.persona);
    return next pg_temp.check_refused05(r.sql, array['42501'], format('%s EXECUTE %s → 42501', r.persona, r.fn));
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;
select * from pg_temp.run_exec05();
reset role;

-- part 4 (A9): EXECUTE on the A9 cancel / refund functions and private.close_visit → 42501 for every client persona -
insert into pg_temp.iso5_exec (ord, fn, sql) values
  (3, 'public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)',
   $q$ select public.queue_cancel_visit(null::uuid, null::uuid, null::text, null::uuid, null::text, null::boolean) $q$),
  (4, 'public.queue_refund_visit(uuid, uuid, text, uuid, text)',
   $q$ select public.queue_refund_visit(null::uuid, null::uuid, null::text, null::uuid, null::text) $q$),
  (5, 'private.close_visit(uuid, public.visit_end_reason)',
   $q$ select private.close_visit(null::uuid, null::public.visit_end_reason) $q$);

-- guard (1): the three exist, so the 42501 cells below are not vacuous
select is(
  array(select e.fn from pg_temp.iso5_exec e where e.ord between 3 and 5 and to_regprocedure(e.fn) is null
         order by e.ord),
  '{}'::text[],
  'part 4 guard: public.queue_cancel_visit, public.queue_refund_visit and private.close_visit exist; missing listed');

-- 36 cells: 3 functions × the 12 client personas (anon … SC), each a call as that persona
create function pg_temp.run_exec05_a9() returns setof text language plpgsql as $$
declare r record;
begin
  for r in
    select e.ord, e.fn, e.sql, p.ord as pord, p.persona
      from pg_temp.iso5_exec e
     cross join pg_temp.iso_personas_05 p
     where p.persona <> 'service_role' and e.ord between 3 and 5
     order by e.ord, p.ord
  loop
    perform pg_temp.as05(r.persona);
    return next pg_temp.check_refused05(r.sql, array['42501'], format('%s EXECUTE %s → 42501', r.persona, r.fn));
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;
select * from pg_temp.run_exec05_a9();
reset role;

-- part 5 (A10): EXECUTE on private.day_close_visit → 42501 for every client persona ------------------------------
insert into pg_temp.iso5_exec (ord, fn, sql) values
  (6, 'private.day_close_visit(uuid, text)',
   $q$ select private.day_close_visit(null::uuid, null::text) $q$);

-- guard (1): it exists, so the 42501 cells below are not vacuous
select is(
  array(select e.fn from pg_temp.iso5_exec e where e.ord = 6 and to_regprocedure(e.fn) is null order by e.ord),
  '{}'::text[],
  'part 5 guard: private.day_close_visit exists; missing listed');

-- 12 cells: the 12 client personas (anon … SC), each a call as that persona
create function pg_temp.run_exec05_a10() returns setof text language plpgsql as $$
declare r record;
begin
  for r in
    select e.ord, e.fn, e.sql, p.ord as pord, p.persona
      from pg_temp.iso5_exec e
     cross join pg_temp.iso_personas_05 p
     where p.persona <> 'service_role' and e.ord = 6
     order by e.ord, p.ord
  loop
    perform pg_temp.as05(r.persona);
    return next pg_temp.check_refused05(r.sql, array['42501'], format('%s EXECUTE %s → 42501', r.persona, r.fn));
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;
select * from pg_temp.run_exec05_a10();
reset role;

-- part 6 (A11): EXECUTE on public.tv_board → 42501 for every client persona (service_role only in 05; AC-19) -------
insert into pg_temp.iso5_exec (ord, fn, sql) values
  (7, 'public.tv_board(text)',
   $q$ select count(*) from public.tv_board('e2e-iso3-a'::text) $q$);

-- guard (1): it exists, so the 42501 cells below are not vacuous
select is(
  array(select e.fn from pg_temp.iso5_exec e where e.ord = 7 and to_regprocedure(e.fn) is null order by e.ord),
  '{}'::text[],
  'part 6 guard: public.tv_board(text) exists; missing listed');

-- 11 cells: the 11 authenticated client personas (M … SC), each a call as that persona (06 change #3: the anon cell
-- moved below, where anon reads the owner's rows)
create function pg_temp.run_exec05_a11() returns setof text language plpgsql as $$
declare r record;
begin
  for r in
    select e.ord, e.fn, e.sql, p.ord as pord, p.persona
      from pg_temp.iso5_exec e
     cross join pg_temp.iso_personas_05 p
     where p.persona not in ('service_role', 'anon') and e.ord = 7
     order by e.ord, p.ord
  loop
    perform pg_temp.as05(r.persona);
    return next pg_temp.check_refused05(r.sql, array['42501'], format('%s EXECUTE %s → 42501', r.persona, r.fn));
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;
select * from pg_temp.run_exec05_a11();
reset role;

-- 06 (change #3 + AC-16): anon reads exactly the owner's board, per center, and never the other center's rows
-- q06: pg_temp.q05(sql) as a persona ('owner' or 'anon'), then back to the owner
create function pg_temp.q06(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- every row of a board (all columns + ordinality) in result order, as one text value; '{}' for 0 rows
create function pg_temp.board06_sql(p_slug text) returns text language sql immutable as $$
  select format($q$ select coalesce(array_agg(row(t.*)::text order by t.ordinality)::text, '{}')
                      from public.tv_board(%L::text) with ordinality as t $q$, p_slug)
$$;
-- the board of a slug as its (token_no, kind, state) rows, sorted, as a text[] literal; '{}' for 0 rows
create function pg_temp.tks06_sql(p_slug text) returns text language sql immutable as $$
  select format($q$ select coalesce(array_agg(r.k order by r.k collate "C")::text, '{}')
                      from (select format('%%s:%%s:%%s', t.token_no, t.kind, t.state) as k
                              from public.tv_board(%L::text) as t) r $q$, p_slug)
$$;
-- "anon's board of p_slug holds none of the owner's rows of p_other": not ok when the anon call fails
create function pg_temp.none_of06(p_slug text, p_other text, p_desc text) returns text language plpgsql as $$
declare v_anon text; v_other text;
begin
  v_anon := pg_temp.q06('anon', pg_temp.tks06_sql(p_slug));
  v_other := pg_temp.q06('owner', pg_temp.tks06_sql(p_other));
  if v_anon not like '{%' or v_other not like '{%' then
    return ok(false, p_desc) || E'\n' || diag(format('    call failed: anon %s; owner %s', v_anon, v_other));
  end if;
  return is(array(select x from unnest(v_anon::text[]) x where x = any (v_other::text[]) order by x collate "C"),
            '{}'::text[], p_desc);
end $$;

-- the anon cell (1)
select is(pg_temp.q06('anon', pg_temp.board06_sql('e2e-iso3-a')), pg_temp.q06('owner', pg_temp.board06_sql('e2e-iso3-a')),
  'anon EXECUTE public.tv_board(text) = owner rows (06)');
-- owner guard (1): A and B each have rows today and no (token_no, kind, state) row in common
select is(
  pg_temp.q06('owner', format(
    $q$ select format('a_ge1=%%s b_ge1=%%s disjoint=%%s', (cardinality(a) >= 1)::text, (cardinality(b) >= 1)::text,
                   (not (a && b))::text)
          from (select (%s)::text[] as a, (%s)::text[] as b) x $q$,
    pg_temp.tks06_sql('e2e-iso3-a'), pg_temp.tks06_sql('e2e-iso3-b'))),
  'a_ge1=true b_ge1=true disjoint=true',
  'part 6 guard (06): owner tv_board(A) and tv_board(B) each ≥ 1 row and disjoint as (token_no, kind, state)');
-- AC-16 (4): A vs B both ways
select is(pg_temp.q06('anon', pg_temp.board06_sql('e2e-iso3-b')), pg_temp.q06('owner', pg_temp.board06_sql('e2e-iso3-b')),
  'AC-16 anon tv_board(B) = owner result for B');
select pg_temp.none_of06('e2e-iso3-b', 'e2e-iso3-a', 'AC-16 anon tv_board(B) holds none of A''s (token_no, kind, state) rows');
select is(pg_temp.q06('anon', pg_temp.board06_sql('e2e-iso3-a')), pg_temp.q06('owner', pg_temp.board06_sql('e2e-iso3-a')),
  'AC-16 anon tv_board(A) = owner result for A');
select pg_temp.none_of06('e2e-iso3-a', 'e2e-iso3-b', 'AC-16 anon tv_board(A) holds none of B''s (token_no, kind, state) rows');

-- part 7 (05 T10 fix, #82): direct calls of private.queue_visit_extras answer only for the caller's staff centers --
-- guard (1): it exists, so the cells below are not vacuous
select ok(to_regprocedure('private.queue_visit_extras(boolean)') is not null,
  'part 7 guard: private.queue_visit_extras(boolean) exists');

-- 20 cells: (false) and (true) per persona
create function pg_temp.run_extras05() returns setof text language plpgsql as $$
declare r record; a text; v_set text; v_want text[];
begin
  for r in
    select x.ord, x.persona, x.want_false, x.want_true
      from (values (1, 'S',      'todayA', 'unservedA'), (2, 'SM',     'todayA', 'unservedA'),
                   (3, 'CA',     'todayA', 'unservedA'), (4, 'CB',     'todayB', 'unservedB'),
                   (5, 'PA',     null,     null),        (6, 'T',      null,     null),
                   (7, 'SC',     null,     null),        (8, 'dead:S', null,     null),
                   (9, 'M',      null,     null),        (10, 'anon',  'refused', 'refused'))
           as x(ord, persona, want_false, want_true)
     order by x.ord
  loop
    foreach a in array array['false', 'true'] loop
      -- the expected labels are read as owner, before the switch (pg_temp.iso5_set is not granted to client roles)
      perform set_config('role', 'none', true);
      perform set_config('request.jwt.claims', '', true);
      v_set := case a when 'false' then r.want_false else r.want_true end;
      v_want := case when v_set in ('refused') or v_set is null then null
                     else string_to_array(pg_temp.set05(v_set), ',') end;
      perform pg_temp.as05(r.persona);
      if r.want_false = 'refused' then
        return next pg_temp.check_refused05(format('select count(*) from private.queue_visit_extras(%s)', a),
                                            array['42501'], format('%s private.queue_visit_extras(%s) → 42501', r.persona, a));
      elsif r.want_false is null then
        return next is(pg_temp.q05(format('select count(*)::text from private.queue_visit_extras(%s)', a)), '0',
                       format('%s private.queue_visit_extras(%s) → 0 rows', r.persona, a));
      else
        return next pg_temp.check_rows05(format('select visit_id from private.queue_visit_extras(%s)', a), v_want,
                                         format('%s private.queue_visit_extras(%s) = {%s} only', r.persona, a, v_set));
      end if;
      perform set_config('role', 'none', true);
      perform set_config('request.jwt.claims', '', true);
    end loop;
  end loop;
end $$;
select * from pg_temp.run_extras05();
reset role;

select * from finish();
rollback;
