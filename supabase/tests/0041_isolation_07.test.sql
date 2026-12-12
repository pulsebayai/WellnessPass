-- 07-A isolation matrix (step A5; AC-11, AC-12, AC-8 member reads; FR-3; D-64). Spec: §Isolation matrix 07-A (personas
-- as 05 + CC center_admin@C inactive), "Extra cells", Data model → M3, M1–M3 grants summary; Test strategy §3 rows 11,
-- 12 and §5.
--   * one cell per spec cell × the 13 client personas (anon, M, MAB, M2, S, SM, CA, CB, PA, T, MC, SC, CC):
--       audit_events SELECT (granted columns; rows mapped to labels through pg_temp.iso07_audit), audit_events
--       `select request_id` and `select *` (42501 for every client persona), console_audit_events SELECT,
--       ledger_history rows of type adjustment, credit_ledger_notes of the adjustments, ledger_history.visit_status /
--       visit_credit_returned, EXECUTE public.admin_adjust_credits (42501);
--     writes: INSERT/UPDATE/DELETE/TRUNCATE on audit_events → 42501 for the 13; on console_audit_events → refused for
--       the 13 + service_role (42501, or the rewriter's 55000 / TRUNCATE's 42809, as 0030: a write to a view that is
--       not auto-updatable fails before any privilege check; 0047 pins the privileges exactly);
--   * console_audit_events.subject_name per reader (CA: A display names only; CB: B only; PA: all, profile names only
--     where visible_profile_ids allows) and center_name / center_timezone (CA: A, CB: B, PA: all, null center → null);
--   * extra cells: MAB with different names at A and B (CA reads only the A name; no B row at all); a dead session
--     (deleted auth.sessions row, D-34) of CA and of PA reads 0 rows from audit_events and console_audit_events;
--   * own coverage guard (as 0030 (a)–(e)): the required objects, every required op × persona cell, every public
--     view over audit_events is in this file (or listed as covered elsewhere), the cell counts pinned; a seed guard.
-- Fixtures: test-utils/isolation_prelude_07.psql + pg_temp.seed07() (+91 90000 030xx, in-transaction, rolled back;
-- adjustments through the real writer admin_adjust_credits; audit rows labelled per center and category).
-- Null-safe (tester A-5): every read goes through check_rows05 / q05 and every refusal through check_refused05, so a
-- missing relation is one not-ok line, never a file abort.
-- Red before A5 (M3 missing; CI db):
--   * audit_events SELECT cells of the 12 authenticated personas: 42501 (no column grant, no policy) where rows or an
--     empty set are expected (check_rows05 reports the error);
--   * every console_audit_events SELECT cell (anon included: want 42501) and its 56 write cells: 42P01
--     `relation "public.console_audit_events" does not exist`;
--   * the subject_name, center_name / center_timezone, MAB and dead-session cells: 42501 / 42P01;
--   * guard (b): console_audit_events missing.
-- Green on arrival (guards, listed in the handoff): the anon audit_events cell, the 26 request_id / `select *` cells,
-- the 52 audit_events write cells, the ledger_history / credit_ledger_notes / visit-column cells (A2–A4 objects), the 13
-- EXECUTE cells, guards (a), (c), (d), (e) and the seed guard.
begin;
create extension if not exists pgtap with schema extensions;

\ir test-utils/isolation_prelude_07.psql

-- matrix tables --------------------------------------------------------------------------------------------------
create temp table iso7_matrix (
  ord int generated always as identity,
  object text not null, op text not null, persona text not null, expected text not null,
  codes text[]);                                     -- null = a read cell (expected labels); else the refusal codes
create temp table iso7_sql (object text not null, op text not null, sql text not null, primary key (object, op));
create temp table iso7_required (object text primary key, kind text not null check (kind in ('table', 'view')),
                                 write_personas int not null);
create temp table iso7_covered_elsewhere (object text primary key, test_file text not null);
grant select on pg_temp.iso7_matrix, pg_temp.iso7_sql, pg_temp.iso7_required, pg_temp.iso7_covered_elsewhere to public;

-- audit_events: writes × the 13 client personas (service_role holds SELECT, INSERT by design: 0009 / 0047);
-- console_audit_events: writes × 13 + service_role (spec §5: "for the view, service_role")
insert into pg_temp.iso7_required (object, kind, write_personas) values
  ('audit_events',         'table', 13),
  ('console_audit_events', 'view',  14);

-- label-set helpers (0030 pattern: the seed's naming v4:/v5: visit → its debit) ------------------------------------
create function pg_temp.deb07(p text) returns text language sql immutable as $$
  select coalesce(string_agg(d, ',' order by d collate "C"), '')
    from (select case when v like 'v4:%' then 'e4:' else 'e5:' end || substr(v, 4) || ':d' as d
            from unnest(string_to_array(p, ',')) as u(v)
           where v <> '') q
$$;
create temp table iso7_set (name text primary key, labels text not null);
insert into pg_temp.iso7_set (name, labels) values
  ('vA', 'v4:M@A,v4:MAB@A,v4:M2@A,v4:SM@A,v4:T@A,v5:XA@A:d7,v5:XA@A:d6,v5:XA@A:y,v5:XA2@A:r,v5:XA2@A:now,v5:SM@A:now'),
  ('vB', 'v4:MAB@B,v5:SM@B:now,v5:XB@B:c,v5:XB@B:now'),
  ('vC', 'v4:MC@C,v5:MC@C:c,v5:MC@C:now'),
  ('auA', 'au:A:account,au:A:acct_hidden,au:A:center,au:A:credit,au:A:credit2,au:A:member,au:A:order,au:A:role,'
          'au:A:role_hidden,au:A:visit'),
  ('auB', 'au:B:center,au:B:credit,au:B:credit2,au:B:member,au:B:role,au:B:visit'),
  ('auC', 'au:C:center,au:C:credit,au:C:member,au:C:role,au:C:visit'),
  ('auN', 'au:N:center,au:N:credit,au:N:member,au:N:role,au:N:visit');
create function pg_temp.set07(p text) returns text language sql stable as $$
  select labels from pg_temp.iso7_set where name = p
$$;

-- read SQL (one uuid column; check_rows05 maps fixture ids to labels, other ids are ignored) ------------------------
insert into pg_temp.iso7_sql (object, op, sql) values
  ('audit_events',         'SELECT',            $q$ select t.fx from public.audit_events a
                                                     join pg_temp.iso07_audit t on t.audit_id = a.id $q$),
  ('audit_events',         'SELECT request_id', $q$ select request_id from public.audit_events $q$),
  ('audit_events',         'SELECT *',          $q$ select * from public.audit_events $q$),
  ('console_audit_events', 'SELECT',            $q$ select t.fx from public.console_audit_events a
                                                     join pg_temp.iso07_audit t on t.audit_id = a.id $q$),
  ('ledger_history',       'SELECT adjustment', $q$ select id from public.ledger_history where entry_type = 'adjustment' $q$),
  ('credit_ledger_notes',  'SELECT adjustment', $q$ select n.entry_id from public.credit_ledger_notes n
                                                     where n.entry_id in (select j.entry_id from pg_temp.iso07_adj j) $q$),
  ('ledger_history',       'SELECT visit_status, visit_credit_returned',
                                                $q$ select h.id from public.ledger_history h
                                                     where h.visit_status is not null
                                                       and h.visit_credit_returned is not null $q$),
  ('admin_adjust_credits', 'EXECUTE',           $q$ select public.admin_adjust_credits(null::uuid, null::uuid, null::text,
                                                     null::uuid, null::uuid, null::integer, null::text, null::uuid) $q$),
  ('audit_events', 'INSERT',   $q$ insert into public.audit_events (actor_role, action, object_type, object_id, center_id)
                                   values ('system', 'center.created', 'center', pg_temp.fx('B'), pg_temp.fx('B')) $q$),
  ('audit_events', 'UPDATE',   $q$ update public.audit_events set reason = 'E2E iso7 changed' $q$),
  ('audit_events', 'DELETE',   $q$ delete from public.audit_events $q$),
  ('audit_events', 'TRUNCATE', $q$ truncate public.audit_events $q$),
  ('console_audit_events', 'INSERT',   $q$ insert into public.console_audit_events (reason) values ('E2E iso7 x') $q$),
  ('console_audit_events', 'UPDATE',   $q$ update public.console_audit_events set reason = 'E2E iso7 changed' $q$),
  ('console_audit_events', 'DELETE',   $q$ delete from public.console_audit_events $q$),
  ('console_audit_events', 'TRUNCATE', $q$ truncate public.console_audit_events $q$);

-- read cells (spec §Isolation matrix 07-A; 13 client personas) ------------------------------------------------------
-- audit_events / console_audit_events SELECT: 42501 | 0 | 0 | 0 | 0 | 0 | rows @A | rows @B | all incl. null center
--   | 0 | 0 | 0 | 0 (CC: C inactive)
insert into pg_temp.iso7_matrix (object, op, persona, expected)
select x.object, 'SELECT', p.persona,
       case p.persona when 'anon' then '42501'
                      when 'CA' then pg_temp.set07('auA')
                      when 'CB' then pg_temp.set07('auB')
                      when 'PA' then pg_temp.set07('auA') || ',' || pg_temp.set07('auB') || ','
                                     || pg_temp.set07('auC') || ',' || pg_temp.set07('auN')
                      else '' end
  from (values (1, 'audit_events'), (2, 'console_audit_events')) as x(oi, object)
 cross join pg_temp.iso_personas_07 p
 where p.persona <> 'service_role'
 order by x.oi, p.ord;

-- ledger_history rows of type adjustment: 42501 | own | own | 0 | 0 | own | A rows | B rows | all | 0 | 0 | 0 | 0
-- credit_ledger_notes of an adjustment:   42501 | 0 | 0 | 0 | 0 | 0 | A rows | B rows | all | 0 | 0 | 0 | 0
-- ledger_history.visit_status, visit_credit_returned (rows where both are set: rows with a visit):
--   42501 | own | own | own | 0 | own | A rows | B rows | all | 0 | 0 | 0 | 0
insert into pg_temp.iso7_matrix (object, op, persona, expected)
select x.object, x.op, x.persona, x.expected
  from (values
    (1, 'ledger_history', 'SELECT adjustment', 'anon', '42501'),
    (1, 'ledger_history', 'SELECT adjustment', 'M',    'adj:M@A'),
    (1, 'ledger_history', 'SELECT adjustment', 'MAB',  'adj:MAB@B'),
    (1, 'ledger_history', 'SELECT adjustment', 'M2',   ''),
    (1, 'ledger_history', 'SELECT adjustment', 'S',    ''),
    (1, 'ledger_history', 'SELECT adjustment', 'SM',   'adj:SM@A'),
    (1, 'ledger_history', 'SELECT adjustment', 'CA',   'adj:M@A,adj:SM@A'),
    (1, 'ledger_history', 'SELECT adjustment', 'CB',   'adj:MAB@B,adj:XB@B:c'),
    (1, 'ledger_history', 'SELECT adjustment', 'PA',   'adj:M@A,adj:MAB@B,adj:SM@A,adj:XB@B:c'),
    (1, 'ledger_history', 'SELECT adjustment', 'T',    ''),
    (1, 'ledger_history', 'SELECT adjustment', 'MC',   ''),
    (1, 'ledger_history', 'SELECT adjustment', 'SC',   ''),
    (1, 'ledger_history', 'SELECT adjustment', 'CC',   ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'anon', '42501'),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'M',    ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'MAB',  ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'M2',   ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'S',    ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'SM',   ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'CA',   'adj:M@A,adj:SM@A'),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'CB',   'adj:MAB@B,adj:XB@B:c'),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'PA',   'adj:M@A,adj:MAB@B,adj:SM@A,adj:XB@B:c'),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'T',    ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'MC',   ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'SC',   ''),
    (2, 'credit_ledger_notes', 'SELECT adjustment', 'CC',   ''),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'anon', '42501'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'M',    'e4:M@A:d'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'MAB',  'e4:MAB@A:d,e4:MAB@B:d'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'M2',   'e4:M2@A:d'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'S',    ''),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'SM',   'e4:SM@A:d,e5:SM@A:now:d,e5:SM@B:now:d'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'CA',
        pg_temp.deb07(pg_temp.set07('vA')) || ',e5:XA2@A:r:refund'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'CB',
        pg_temp.deb07(pg_temp.set07('vB')) || ',adj:XB@B:c'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'PA',
        pg_temp.deb07(pg_temp.set07('vA') || ',' || pg_temp.set07('vB') || ',' || pg_temp.set07('vC'))
        || ',e5:XA2@A:r:refund,adj:XB@B:c'),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'T',    ''),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'MC',   ''),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'SC',   ''),
    (3, 'ledger_history', 'SELECT visit_status, visit_credit_returned', 'CC',   '')
  ) as x(oi, object, op, persona, expected)
  join pg_temp.iso_personas_07 p on p.persona = x.persona
 order by x.oi, p.ord;

-- column / statement refusals: request_id and select * → 42501 for the 13; EXECUTE admin_adjust_credits → 42501
insert into pg_temp.iso7_matrix (object, op, persona, expected, codes)
select x.object, x.op, p.persona, 'refused', array['42501']
  from (values (1, 'audit_events', 'SELECT request_id'), (2, 'audit_events', 'SELECT *'),
               (3, 'admin_adjust_credits', 'EXECUTE')) as x(oi, object, op)
 cross join pg_temp.iso_personas_07 p
 where p.persona <> 'service_role'
 order by x.oi, p.ord;

-- writes
insert into pg_temp.iso7_matrix (object, op, persona, expected, codes)
select r.object, o, p.persona, 'refused',
       case when r.kind = 'table' then array['42501']
            when o = 'TRUNCATE' then array['42501', '42809']
            else array['42501', '55000'] end
  from pg_temp.iso7_required r
 cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as b(o, oi)
 cross join pg_temp.iso_personas_07 p
 where p.ord <= r.write_personas
 order by r.object collate "C", oi, p.ord;

create function pg_temp.run_matrix07(p_object text) returns setof text language plpgsql as $$
declare r record;
begin
  for r in
    select m.ord, m.object, m.op, m.persona, m.expected, m.codes, s.sql
      from pg_temp.iso7_matrix m
      join pg_temp.iso7_sql s on s.object = m.object and s.op = m.op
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
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;

-- plan: every matrix row + 5 coverage guards + 1 seed guard + 3 subject_name cells + 3 center cells + 1 MAB cell
-- + 4 dead-session cells
select plan((select count(*)::int from pg_temp.iso7_matrix) + 5 + 1 + 3 + 3 + 1 + 4);

-- data (as owner)
create temp table t41_seed as select pg_temp.seed07() as r;

-- seed guard (1): the seed holds what the cells rely on, so an empty seed cannot pass a 0-row cell ------------------
select is(
  (select format('seed=%s A=%s B=%s C=%s N=%s rows=%s adj=%s notes=%s linked=%s',
                 (select r from pg_temp.t41_seed),
                 (select count(*) from pg_temp.iso07_audit where grp = 'A'),
                 (select count(*) from pg_temp.iso07_audit where grp = 'B'),
                 (select count(*) from pg_temp.iso07_audit where grp = 'C'),
                 (select count(*) from pg_temp.iso07_audit where grp = 'N'),
                 (select count(*) from public.audit_events a join pg_temp.iso07_audit t on t.audit_id = a.id
                   where a.center_id is not distinct from
                         case t.grp when 'N' then null else pg_temp.fx(t.grp) end),
                 (select count(*) from public.credit_ledger e join pg_temp.iso07_adj j on j.entry_id = e.id
                   where e.entry_type = 'adjustment'),
                 (select count(*) from public.credit_ledger_notes n join pg_temp.iso07_adj j on j.entry_id = n.entry_id),
                 (select count(*) from public.credit_ledger e
                   where e.entry_type = 'adjustment' and e.visit_id = pg_temp.fx('v5:XB@B:c')))),
  'seed=ok A=10 B=6 C=5 N=5 rows=26 adj=4 notes=4 linked=1',
  'seed guard: 26 labelled audit rows (A 10, B 6, C 5, null center 5, each at its center), 4 adjustments with notes, 1 visit-linked');

-- own coverage guard (5) -----------------------------------------------------------------------------------------
-- (a) the required list
select is(
  array(select r.object || ':' || r.kind || ':' || r.write_personas from pg_temp.iso7_required r
         order by r.object collate "C"),
  array['audit_events:table:13', 'console_audit_events:view:14'],
  'guard: required = audit_events (reads + writes × 13 client personas) + console_audit_events (reads + writes × 13 + service_role)');
-- (b) each required object exists with its kind; the table has RLS on; the view is security_invoker
select is(
  array(select r.object from pg_temp.iso7_required r
         where not exists (
           select 1 from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relname = r.object
              and ((r.kind = 'table' and c.relkind in ('r', 'p') and c.relrowsecurity)
                   or (r.kind = 'view' and c.relkind = 'v' and coalesce('security_invoker=true' = any(c.reloptions), false))))
         order by r.object collate "C"),
  '{}'::text[],
  'guard: every required object exists (audit_events with RLS on, console_audit_events with security_invoker = true); missing listed');
-- (c) every required cell is in the matrix with its SQL: SELECT × the 13 client personas; writes × write_personas
select is(
  array(select r.object || ' ' || o.op || ' ' || p.persona
          from pg_temp.iso7_required r
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) as o(op)
          join pg_temp.iso_personas_07 p on (case when o.op = 'SELECT' then p.ord <= 13 else p.ord <= r.write_personas end)
         where not exists (select 1 from pg_temp.iso7_matrix m
                            join pg_temp.iso7_sql s on s.object = m.object and s.op = m.op
                           where m.object = r.object and m.op = o.op and m.persona = p.persona)
         order by (r.object || ' ' || o.op || ' ' || p.persona) collate "C"),
  '{}'::text[],
  'guard: every required op × persona (reads: 13 client personas incl. CC; writes: 13, view + service_role) is in the matrix; missing cells listed');
-- (d) any view in public that reads audit_events is required here or covered elsewhere
select is(
  array(select distinct v.relname::text collate "C"
          from pg_rewrite rw
          join pg_class v on v.oid = rw.ev_class
          join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid
         where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm') and v.oid <> t.oid
           and t.relnamespace = 'public'::regnamespace
           and t.relname = 'audit_events'
           and v.relname not in (select object from pg_temp.iso7_required)
           and v.relname not in (select object from pg_temp.iso7_covered_elsewhere)
         order by 1),
  '{}'::text[],
  'guard: every public view over audit_events is in this matrix (or listed as covered elsewhere)');
-- (e) the matrix is not vacuous: 65 read cells (5 reads × 13), 39 refusal cells (request_id, select *, EXECUTE × 13),
-- 108 write cells (audit_events 4 × 13 + console_audit_events 4 × 14)
select is(
  (select format('reads=%s refusals=%s writes=%s',
                 count(*) filter (where codes is null),
                 count(*) filter (where codes is not null and op in ('SELECT request_id', 'SELECT *', 'EXECUTE')),
                 count(*) filter (where codes is not null and op in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')))
     from pg_temp.iso7_matrix),
  'reads=65 refusals=39 writes=108',
  'guard: 65 read cells, 39 column/EXECUTE refusal cells and 108 write cells');

-- matrix: one statement per object, so a red object still prints its lines -----------------------------------------
select * from pg_temp.run_matrix07('audit_events');           -- 13 + 26 + 52
select * from pg_temp.run_matrix07('console_audit_events');   -- 13 + 56
select * from pg_temp.run_matrix07('ledger_history');         -- 26
select * from pg_temp.run_matrix07('credit_ledger_notes');    -- 13
select * from pg_temp.run_matrix07('admin_adjust_credits');   -- 13
reset role;

-- console_audit_events.subject_name per reader (3): '<label>=<subject_name>' over the labelled rows the reader sees ---
create function pg_temp.r41(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function pg_temp.names41(p_persona text) returns text language sql as $$
  select pg_temp.r41(p_persona,
    $q$ select string_agg(t.label || '=' || coalesce(a.subject_name, '<null>'), ';' order by t.label collate "C")
          from public.console_audit_events a join pg_temp.iso07_audit t on t.audit_id = a.id $q$)
$$;
create function pg_temp.want41(p_pairs text[]) returns text language sql immutable as $$
  select string_agg(x, ';' order by split_part(x, '=', 1) collate "C") from unnest(p_pairs) as u(x)
$$;
create temp table t41_names (k text primary key, pairs text[] not null);
insert into pg_temp.t41_names (k, pairs) values
  ('A', array['au:A:account=E2E Iso5 Desk SM', 'au:A:acct_hidden=<null>', 'au:A:center=<null>',
              'au:A:credit=E2E Iso3 Member', 'au:A:credit2=E2E Iso5 Desk SM', 'au:A:member=E2E Iso3 Member AB',
              'au:A:order=E2E Iso5 Desk XA2', 'au:A:role=E2E Iso3 Staff Member', 'au:A:role_hidden=<null>',
              'au:A:visit=E2E Iso5 Desk XA2']),
  ('A_PA', array['au:A:account=E2E Iso5 Desk SM', 'au:A:acct_hidden=<null>', 'au:A:center=<null>',
                 'au:A:credit=E2E Iso3 Member', 'au:A:credit2=E2E Iso5 Desk SM', 'au:A:member=E2E Iso3 Member AB',
                 'au:A:order=E2E Iso5 Desk XA2', 'au:A:role=E2E Iso3 Staff Member',
                 'au:A:role_hidden=E2E Iso5 Staff C', 'au:A:visit=E2E Iso5 Desk XA2']),
  ('B', array['au:B:center=<null>', 'au:B:credit=E2E Iso3 AB at B', 'au:B:credit2=E2E Iso5 Desk XB',
              'au:B:member=E2E Iso3 AB at B', 'au:B:role=E2E Iso3 Admin B', 'au:B:visit=E2E Iso5 Desk XB']),
  ('C', array['au:C:center=<null>', 'au:C:credit=E2E Iso3 Member C', 'au:C:member=E2E Iso3 Member C',
              'au:C:role=E2E Iso5 Staff C', 'au:C:visit=E2E Iso3 Member C']),
  ('N', array['au:N:center=<null>', 'au:N:credit=E2E Iso3 Member', 'au:N:member=E2E Iso3 Member Two',
              'au:N:role=E2E Iso3 Platform', 'au:N:visit=E2E Iso5 Desk SM']);
grant select on pg_temp.t41_names to public;

select is(pg_temp.names41('CA'), pg_temp.want41((select pairs from pg_temp.t41_names where k = 'A')),
  'AC-12 CA console_audit_events.subject_name: A display names only (membership name for membership/ledger/visit/order/account rows; profile name only for SM, whose role at A makes it visible; XB and SC@C hidden → null)');
select is(pg_temp.names41('CB'), pg_temp.want41((select pairs from pg_temp.t41_names where k = 'B')),
  'AC-12 CB console_audit_events.subject_name: B display names only (MAB''s B name, XB''s B name, CB''s own profile on its role row)');
select is(pg_temp.names41('PA'),
  pg_temp.want41((select pairs from pg_temp.t41_names where k = 'A_PA') || (select pairs from pg_temp.t41_names where k = 'B')
                 || (select pairs from pg_temp.t41_names where k = 'C') || (select pairs from pg_temp.t41_names where k = 'N')),
  'AC-12 PA console_audit_events.subject_name: all display names (SC@C''s profile visible to PA; XB, a member without a role, still null)');

-- center_name / center_timezone per reader (3): expected from the owner's centers rows ------------------------------
create function pg_temp.ctr41_sql() returns text language sql immutable as $$
  select $q$ select string_agg(t.label || '=' || coalesce(a.center_name, '<null>') || '/' || coalesce(a.center_timezone, '<null>'),
                               ';' order by t.label collate "C")
               from public.console_audit_events a join pg_temp.iso07_audit t on t.audit_id = a.id $q$
$$;
create function pg_temp.ctrwant41(p_grps text[]) returns text language sql stable as $$
  select string_agg(t.label || '=' || coalesce(c.name, '<null>') || '/' || coalesce(c.timezone, '<null>'),
                    ';' order by t.label collate "C")
    from pg_temp.iso07_audit t
    left join public.centers c on c.id = (case when t.grp = 'N' then null else pg_temp.fx(t.grp) end)
   where t.grp = any (p_grps)
$$;
select is(pg_temp.r41('CA', pg_temp.ctr41_sql()), pg_temp.ctrwant41(array['A']),
  'AC-13 CA console_audit_events.center_name / center_timezone: A''s name and timezone on every A row, no other center');
select is(pg_temp.r41('CB', pg_temp.ctr41_sql()), pg_temp.ctrwant41(array['B']),
  'AC-13 CB console_audit_events.center_name / center_timezone: B''s on every B row, no other center');
select is(pg_temp.r41('PA', pg_temp.ctr41_sql()), pg_temp.ctrwant41(array['A', 'B', 'C', 'N']),
  'AC-13 PA console_audit_events.center_name / center_timezone: every center (C inactive included); null-center rows → null');

-- MAB with different names at A and B (1) ---------------------------------------------------------------------------
select is(pg_temp.r41('CA', format(
    $q$ select format('a_row=%%s b_name_rows=%%s b_rows=%%s',
                      coalesce(max(a.subject_name) filter (where t.label = 'au:A:member'), '<none>'),
                      count(*) filter (where a.subject_name = 'E2E Iso3 AB at B'),
                      count(*) filter (where a.center_id = %L))
          from public.console_audit_events a left join pg_temp.iso07_audit t on t.audit_id = a.id $q$, pg_temp.fx('B'))),
  'a_row=E2E Iso3 Member AB b_name_rows=0 b_rows=0',
  'extra: MAB (different names at A and B) as CA@A: the A row shows the A name; the B name appears nowhere; no B row is visible');

-- dead session (4): a deleted auth.sessions row reads 0 rows (D-34 via my_center_ids / is_platform_admin) -----------
select is(pg_temp.r41('dead:' || x.p, format(
    $q$ select count(*)::text from public.%I a join pg_temp.iso07_audit t on t.audit_id = a.id $q$, x.rel)),
  '0',
  format('extra: %s with a dead session reads 0 rows from %s', x.p, x.rel))
  from (values (1, 'CA', 'audit_events'), (2, 'CA', 'console_audit_events'),
               (3, 'PA', 'audit_events'), (4, 'PA', 'console_audit_events')) as x(i, p, rel)
 order by x.i;

select * from finish();
rollback;
