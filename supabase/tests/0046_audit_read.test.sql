-- 07-A audit read (step A5; AC-12, AC-13 SQL half; FR-3; D-64). Spec: Data model → M3 (view console_audit_events,
-- the two per-center keyset indexes), API → "Audit read" (the older/newer two-read forms, scope rules), NFR T17 (the
-- q1, q2, q3a, q3b shapes); Test strategy §3 rows 12–13.
--   * view shape: columns_are (exact list, no phone or profile-id column);
--   * category per action: every action the current definer functions write (0042 (3) list + credit.adjusted) maps
--     to credit | member | role (role.* + account.*) | visit (visit.* + order.*) | center (center.* + platform.*);
--   * names (AC-12 as amended): actor_name only where 02 RLS lets the reader see the profile; subject_membership_id
--     and token_no per object type; no phone_e164 of the fixtures in any row_to_json of the view as CA or PA;
--   * scopes: CA reads center_id = A (B → 0 rows under RLS); PA reads A and the Platform scope (center_id is null);
--   * paging: 120 rows at a throwaway center P with ties at the cursor, paged 50 at a time with the API's two-read
--     older form (ties: occurred_at = ts and id < cid; older: occurred_at < ts) and back with the newer form (ties:
--     occurred_at = ts and id > cid; newer: occurred_at > ts; merged ascending, 51 kept, reversed): no overlap, no gap;
--   * date bounds (gte / lt) and the category filter;
--   * index use (Risk 5, T-2) as the owner after ANALYZE with enable_seqscan off: q1 and q3b on
--     audit_events_center_keyset, q2 on audit_events_center_category (the view's category expression matches the index
--     expression), q3a's Index Cond bounds (center_id, occurred_at, id);
--   * catalog: the indexes on audit_events are exactly the 02 ones + the two per-center ones (no all-centers indexes,
--     A-4 (a)), with the spec definitions.
-- Fixtures: test-utils/isolation_prelude_07.psql + pg_temp.seed07() (labelled audit rows at A, B, C, null; adjustments
-- via admin_adjust_credits), plus, as owner: center K (e2e-iso7-k, one audit row per action) and center P (e2e-iso7-p,
-- 120 credit.granted rows: 30 at T0 + 1…30 min, 50 tied at T0, 40 tied at T0 − 1 day; T0 = 2026-11-01 10:00 UTC).
-- +91 90000 030xx only, in-transaction, rolled back. Null-safe: every read of the view goes through q05 / check_rows05
-- or an exception block, so a missing view is one not-ok line per case, never a file abort.
-- Red before A5 (M3 missing; CI db): every line that reads console_audit_events (42P01), columns_are (missing
-- columns), the three index lines (indexes missing / not used) and the index set. Green on arrival: the seed guard, the
-- action-list guard, the owner phone control.
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

\ir test-utils/isolation_prelude_07.psql

create temp table t46_seed as select pg_temp.seed07() as r;

-- extra data (owner): centers K and P, one row per action at K, 120 paging rows at P ------------------------------
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c7046', 'e2e-iso7-k', 'E2E Iso7 K', true),
  ('00000000-0000-4000-8000-0000000c7047', 'e2e-iso7-p', 'E2E Iso7 P', true);
insert into pg_temp.iso_fx (label, id) values
  ('K', '00000000-0000-4000-8000-0000000c7046'),
  ('P', '00000000-0000-4000-8000-0000000c7047');

-- owner 13 Dec 10:58 (spec §9 #19, data only): 3,000 filler rows at an unrelated owner-created center F, inserted before
-- the K, P and Q rows so they take lower ids; a backward scan of audit_events_pkey for `id < cursor` must then filter
-- them, so the per-center keyset index wins clearly for q3a (t23–t25) instead of tying with the pkey on small data
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c7049', 'e2e-iso7-f', 'E2E Iso7 F', true);
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, occurred_at)
select null, 'system', 'center.created', 'center', '00000000-0000-4000-8000-0000000c7049',
       '00000000-0000-4000-8000-0000000c7049', 'E2E iso7 filler', timestamptz '2026-09-01 10:00:00+00'
  from generate_series(1, 3000);

create temp table t46_actions (action text primary key, category text not null);
insert into pg_temp.t46_actions (action, category) values
  ('account.created', 'role'), ('account.pin_changed', 'role'), ('account.pin_reset', 'role'),
  ('center.created', 'center'), ('center.deactivated', 'center'), ('center.reactivated', 'center'),
  ('credit.adjusted', 'credit'), ('credit.granted', 'credit'), ('credit.opening_balance', 'credit'),
  ('credit.refunded', 'credit'), ('credit.voided', 'credit'),
  ('member.attached', 'member'), ('member.created', 'member'), ('member.paused', 'member'),
  ('member.renamed', 'member'), ('member.resumed', 'member'),
  ('order.advanced', 'visit'), ('platform.settings_changed', 'center'),
  ('role.assigned', 'role'), ('role.removed', 'role'),
  ('visit.cancelled', 'visit'), ('visit.checked_in', 'visit'), ('visit.day_closed', 'visit'),
  ('visit.guest_created', 'visit'),
  -- 08-B spec §9 #4 (R-B3A): the five menu.* actions (M 1701), category menu by the view's ELSE branch
  ('menu.item_added', 'menu'), ('menu.item_deactivated', 'menu'), ('menu.item_reactivated', 'menu'), ('menu.item_renamed', 'menu'), ('menu.reordered', 'menu'),
  -- 12 spec §11 #7 (owner-approved 22 Dec): the four platform-admin actions (12-M1), category role (role.* / account.*)
  ('role.platform_admin_added', 'role'), ('account.platform_admin_created', 'role'), ('role.platform_admin_removed', 'role'), ('account.platform_admin_pin_reset', 'role'),
  -- 11 A6 (Q-P1): queue_take_over_order writes order.taken_over, category visit (the view's order.* branch)
  ('order.taken_over', 'visit');
grant select on pg_temp.t46_actions to public;

insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason)
select pg_temp.fx('PA'), 'platform_admin', a.action, 'center', pg_temp.fx('K'), pg_temp.fx('K'), 'E2E iso7 category'
  from pg_temp.t46_actions a order by a.action;

-- P: inserted oldest group first, so ids grow with occurred_at inside each tie group too
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, occurred_at)
select pg_temp.fx('PA'), 'platform_admin', 'credit.granted', 'ledger_entry', gen_random_uuid(), pg_temp.fx('P'),
       'E2E iso7 paging', ts
  from (select timestamptz '2026-11-01 10:00:00+00' - interval '1 day' as ts, g from generate_series(1, 40) g
        union all
        select timestamptz '2026-11-01 10:00:00+00', 100 + g from generate_series(1, 50) g
        union all
        select timestamptz '2026-11-01 10:00:00+00' + make_interval(mins => g), 200 + g from generate_series(1, 30) g) x
 order by x.ts, x.g;

-- Q (owner 19:23 A5 fix, T-2 at any data size): 150 rows tied at one timestamp T0q = 2026-10-01 10:00 UTC, for the
-- q3a bounded-read lines (the cursor sits at the 25th, so 125 tied rows lie below it)
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c7048', 'e2e-iso7-q', 'E2E Iso7 Q', true);
insert into pg_temp.iso_fx (label, id) values ('Q', '00000000-0000-4000-8000-0000000c7048');
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, occurred_at)
select pg_temp.fx('PA'), 'platform_admin', 'credit.granted', 'ledger_entry', gen_random_uuid(), pg_temp.fx('Q'),
       'E2E iso7 ties', timestamptz '2026-10-01 10:00:00+00'
  from generate_series(1, 150);

-- the full order at P (owner), for the paging checks
create temp table t46_full as
select row_number() over (order by occurred_at desc, id desc) as n, id, occurred_at
  from public.audit_events where center_id = pg_temp.fx('P');
grant select on pg_temp.t46_full to public;

-- seed guard (1) ---------------------------------------------------------------------------------------------------
select is(
  (select format('seed=%s labelled=%s k=%s p=%s p_ties_t0=%s p_ties_t0m1d=%s',
                 (select r from pg_temp.t46_seed),
                 (select count(*) from pg_temp.iso07_audit),
                 (select count(*) from public.audit_events where center_id = pg_temp.fx('K')),
                 (select count(*) from pg_temp.t46_full),
                 (select count(*) from pg_temp.t46_full where occurred_at = timestamptz '2026-11-01 10:00:00+00'),
                 (select count(*) from pg_temp.t46_full
                   where occurred_at = timestamptz '2026-11-01 10:00:00+00' - interval '1 day'))),
  'seed=ok labelled=26 k=34 p=120 p_ties_t0=50 p_ties_t0m1d=40',
  'seed guard: seed07 ok (26 labelled rows), 34 action rows at K (12: + 4 platform-admin actions; 11 A6 U-7: + order.taken_over), 120 paging rows at P with two tie groups (50, 40)');

-- view shape (1) ---------------------------------------------------------------------------------------------------
select columns_are('public', 'console_audit_events',
  array['id', 'occurred_at', 'center_id', 'category', 'action', 'actor_id', 'actor_role', 'actor_name',
        'object_type', 'object_id', 'reason', 'before', 'after', 'subject_membership_id', 'subject_name', 'token_no',
        'center_name', 'center_timezone', 'visit_kind'],
  'AC-12 console_audit_events columns are exactly the spec M3 list (no phone, no profile id, no request_id)');

-- helpers ------------------------------------------------------------------------------------------------------------
create function pg_temp.r46(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- '<label>=<expr>' over the labelled rows of the given groups the persona reads
create function pg_temp.lab46(p_persona text, p_expr text, p_grps text[]) returns text language sql as $$
  select pg_temp.r46(p_persona, format(
    $q$ select string_agg(t.label || '=' || coalesce((%s)::text, '<null>'), ';' order by t.label collate "C")
          from public.console_audit_events a join pg_temp.iso07_audit t on t.audit_id = a.id
         where t.grp = any (%L::text[]) $q$, p_expr, p_grps))
$$;
create function pg_temp.want46(p_pairs text[]) returns text language sql immutable as $$
  select string_agg(x, ';' order by split_part(x, '=', 1) collate "C") from unnest(p_pairs) as u(x)
$$;

-- category per action (2) ------------------------------------------------------------------------------------------
select is(pg_temp.r46('PA', format(
    $q$ select string_agg(action || '=' || category, ',' order by action collate "C")
          from public.console_audit_events where center_id = %L $q$, pg_temp.fx('K'))),
  (select string_agg(action || '=' || category, ',' order by action collate "C") from pg_temp.t46_actions),
  'AC-13 category per action: credit.* → credit, member.* → member, role.* and account.* → role, visit.* and order.* → visit, center.* and platform.* → center, menu.* → menu (08-B)');
select is(
  array(select distinct m[1] from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         cross join lateral regexp_matches(p.prosrc,
                 'insert\s+into\s+public\.audit_events\s*\([^)]*\)\s*(values\s*\([^;]*|select[^;]*)', 'gi') s
         cross join lateral regexp_matches(s[1], '''([a-z_]+\.[a-z_]+)''', 'g') m
         where n.nspname in ('public', 'private')
         order by 1),
  array(select action from pg_temp.t46_actions order by action collate "C"),
  'guard: the category case list = every audit action the current functions write (0042 (3) scan + credit.adjusted)');

-- names (5): actor_name, token_no, subject_membership_id (AC-12) -------------------------------------------------
select is(pg_temp.lab46('CA', 'a.actor_name', array['A']),
  pg_temp.want46(array['au:A:account=E2E Iso3 Admin A', 'au:A:acct_hidden=<null>', 'au:A:center=<null>',
                       'au:A:credit=E2E Iso3 Admin A', 'au:A:credit2=E2E Iso3 Admin A', 'au:A:member=E2E Iso3 Admin A',
                       'au:A:order=E2E Iso3 Staff A', 'au:A:role=E2E Iso3 Admin A', 'au:A:role_hidden=<null>',
                       'au:A:visit=<null>']),
  'AC-12 actor_name as CA: own and A staff profiles only; PA (no role at A), the member XA2 and system → null');
select is(pg_temp.lab46('PA', 'a.actor_name', array['A', 'N']),
  pg_temp.want46(array['au:A:account=E2E Iso3 Admin A', 'au:A:acct_hidden=E2E Iso3 Platform', 'au:A:center=<null>',
                       'au:A:credit=E2E Iso3 Admin A', 'au:A:credit2=E2E Iso3 Admin A', 'au:A:member=E2E Iso3 Admin A',
                       'au:A:order=E2E Iso3 Staff A', 'au:A:role=E2E Iso3 Admin A', 'au:A:role_hidden=E2E Iso3 Platform',
                       'au:A:visit=<null>', 'au:N:center=E2E Iso3 Platform', 'au:N:credit=E2E Iso3 Platform',
                       'au:N:member=E2E Iso3 Platform', 'au:N:role=E2E Iso3 Platform', 'au:N:visit=<null>']),
  'AC-12 actor_name as PA: every profile with a role (incl. own); a member without a role (XA2) and system → null');
select is(pg_temp.lab46('CA', 'a.token_no', array['A']),
  pg_temp.want46(array['au:A:account=<null>', 'au:A:acct_hidden=<null>', 'au:A:center=<null>', 'au:A:credit=<null>',
                       'au:A:credit2=<null>', 'au:A:member=<null>', 'au:A:order=1', 'au:A:role=<null>',
                       'au:A:role_hidden=<null>', 'au:A:visit=1']),
  'AC-12 token_no as CA: the visit row and the order row carry the visit''s token (1); a plain adjustment and the other rows → null');
select is(pg_temp.lab46('CB', 'a.token_no', array['B']),
  pg_temp.want46(array['au:B:center=<null>', 'au:B:credit=<null>', 'au:B:credit2=4', 'au:B:member=<null>',
                       'au:B:role=<null>', 'au:B:visit=1']),
  'AC-12 token_no as CB: the visit-linked adjustment carries its visit''s token (4), the visit row its own (1)');
select is(pg_temp.lab46('CA', 'case when a.subject_membership_id is null then null else pg_temp.lbl(a.subject_membership_id) end', array['A']),
  pg_temp.want46(array['au:A:account=m:SM@A', 'au:A:acct_hidden=<null>', 'au:A:center=<null>', 'au:A:credit=m:M@A',
                       'au:A:credit2=m:SM@A', 'au:A:member=m:MAB@A', 'au:A:order=m:XA2@A', 'au:A:role=<null>',
                       'au:A:role_hidden=<null>', 'au:A:visit=m:XA2@A']),
  'AC-12 subject_membership_id as CA: the A membership behind membership, ledger, visit, order and account rows; null for role and center rows');

-- privacy (3): no fixture phone in any row of the view ---------------------------------------------------------------
create temp table t46_phones as
select distinct x.p from (
  select p.phone_e164 as p from public.profiles p where p.id in (select id from pg_temp.iso_fx)
  union all
  select m.phone_e164 from public.center_memberships m where m.id in (select id from pg_temp.iso_fx)) y
 cross join lateral (values (y.p), (ltrim(y.p, '+'))) as x(p);
grant select on pg_temp.t46_phones to public;
select ok((select count(*) from pg_temp.t46_phones) >= 30,
  'privacy control (owner): ≥ 30 fixture phone strings (+91… and 91… forms of every fixture profile and membership)');
select matches(pg_temp.r46(x.p,
    $q$ select format('rows=%s with_phone=%s', count(*),
                      count(*) filter (where exists (select 1 from pg_temp.t46_phones f
                                                      where strpos(row_to_json(a)::text, f.p) > 0)))
          from public.console_audit_events a $q$),
  '^rows=[1-9][0-9]* with_phone=0$',
  format('AC-12 privacy: as %s, no fixture phone (either form) in any row_to_json of console_audit_events (rows > 0)', x.p))
  from (values (1, 'CA'), (2, 'PA')) as x(i, p) order by x.i;

-- scopes (4) -------------------------------------------------------------------------------------------------------
create function pg_temp.scope46(p_persona text, p_filter text, p_want text, p_desc text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.check_rows05(format('select t.fx from public.console_audit_events a join pg_temp.iso07_audit t on t.audit_id = a.id where %s', p_filter),
                            string_to_array(p_want, ','), p_desc);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
select pg_temp.scope46('CA', format('a.center_id = %L', pg_temp.fx('A')),
  'au:A:account,au:A:acct_hidden,au:A:center,au:A:credit,au:A:credit2,au:A:member,au:A:order,au:A:role,au:A:role_hidden,au:A:visit',
  'AC-13 scope: CA with center_id = A reads exactly A''s labelled rows');
select pg_temp.scope46('CA', format('a.center_id = %L', pg_temp.fx('B')), '',
  'AC-13 scope: CA with center_id = B reads 0 rows (RLS, whatever the console asks)');
select pg_temp.scope46('PA', format('a.center_id = %L', pg_temp.fx('A')),
  'au:A:account,au:A:acct_hidden,au:A:center,au:A:credit,au:A:credit2,au:A:member,au:A:order,au:A:role,au:A:role_hidden,au:A:visit',
  'AC-13 scope: PA with center_id = A (active center) reads exactly A''s labelled rows');
select pg_temp.scope46('PA', 'a.center_id is null',
  'au:N:center,au:N:credit,au:N:member,au:N:role,au:N:visit',
  'AC-13 scope: PA Platform scope (center_id is null) reads exactly the null-center rows');

-- paging (2): the API's two-read forms as PA at P --------------------------------------------------------------------
-- one older (p_dir 'older') or newer ('newer') page from a cursor, or the first page (p_ts null): up to 51 ids in
-- display order (newest first)
create function pg_temp.page46(p_dir text, p_ts timestamptz, p_id bigint) returns bigint[] language plpgsql as $$
declare v_c uuid := pg_temp.fx('P'); a bigint[]; b bigint[];
begin
  if p_ts is null then
    execute 'select coalesce(array_agg(id order by occurred_at desc, id desc), ''{}'') from (select id, occurred_at
               from public.console_audit_events where center_id = $1 order by occurred_at desc, id desc limit 51) q'
      into a using v_c;
    return a;
  elsif p_dir = 'older' then
    execute 'select coalesce(array_agg(id order by id desc), ''{}'') from (select id from public.console_audit_events
               where center_id = $1 and occurred_at = $2 and id < $3 order by id desc limit 51) q'
      into a using v_c, p_ts, p_id;
    execute 'select coalesce(array_agg(id order by occurred_at desc, id desc), ''{}'') from (select id, occurred_at
               from public.console_audit_events where center_id = $1 and occurred_at < $2
              order by occurred_at desc, id desc limit 51) q'
      into b using v_c, p_ts;
    return (a || b)[1:51];
  else
    execute 'select coalesce(array_agg(id order by id asc), ''{}'') from (select id from public.console_audit_events
               where center_id = $1 and occurred_at = $2 and id > $3 order by id asc limit 51) q'
      into a using v_c, p_ts, p_id;
    execute 'select coalesce(array_agg(id order by occurred_at asc, id asc), ''{}'') from (select id, occurred_at
               from public.console_audit_events where center_id = $1 and occurred_at > $2
              order by occurred_at asc, id asc limit 51) q'
      into b using v_c, p_ts;
    return array(select x from unnest((a || b)[1:51]) with ordinality as u(x, i) order by i desc);
  end if;
end $$;
create function pg_temp.ts46(p_id bigint) returns timestamptz language sql stable as $$
  select occurred_at from pg_temp.t46_full where id = p_id
$$;
create temp table t46_pages (n int primary key, ids bigint[] not null, more boolean not null);
grant select, insert on pg_temp.t46_pages to public;
create function pg_temp.older46() returns text language plpgsql as $$
declare r bigint[]; i int := 1; v_all bigint[] := '{}'; v_sizes text := '';
begin
  perform pg_temp.as05('PA');
  begin
    r := pg_temp.page46('first', null, null);
    loop
      insert into pg_temp.t46_pages (n, ids, more) values (i, r[1:50], cardinality(r) = 51);
      v_all := v_all || r[1:50];
      v_sizes := v_sizes || case when i > 1 then ',' else '' end || least(cardinality(r), 50);
      exit when cardinality(r) < 51 or i >= 5;
      r := pg_temp.page46('older', pg_temp.ts46(r[50]), r[50]);
      i := i + 1;
    end loop;
  exception when others then
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    return sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return format('sizes=%s same_as_full_order=%s distinct=%s', v_sizes,
                v_all = array(select id from pg_temp.t46_full order by n),
                (select count(distinct x) from unnest(v_all) x));
end $$;
select is(pg_temp.older46(), 'sizes=50,50,20 same_as_full_order=t distinct=120',
  'AC-13 paging (older): 120 rows at P with ties at both cursors → pages of 50, 50, 20 via the two-read older form; together exactly the full newest-first order, no overlap, no gap');
create function pg_temp.newer46() returns text language plpgsql as $$
declare p2 bigint[]; p3 bigint[]; p1 bigint[]; r2 bigint[]; r1 bigint[];
begin
  select ids into p1 from pg_temp.t46_pages where n = 1;
  select ids into p2 from pg_temp.t46_pages where n = 2;
  select ids into p3 from pg_temp.t46_pages where n = 3;
  if p3 is null then return 'no older pages recorded'; end if;
  perform pg_temp.as05('PA');
  begin
    r2 := pg_temp.page46('newer', pg_temp.ts46(p3[1]), p3[1]);
    r1 := pg_temp.page46('newer', pg_temp.ts46(p2[1]), p2[1]);
  exception when others then
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    return sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  -- newer read keeps the 51 nearest rows; shown = the 50 nearest to the cursor (the last 50 in display order)
  return format('back_to_p2=%s more_before_p2=%s back_to_p1=%s more_before_p1=%s',
                r2[cardinality(r2) - 49:cardinality(r2)] = p2, cardinality(r2) = 51,
                r1[greatest(cardinality(r1) - 49, 1):cardinality(r1)] = p1, cardinality(r1) = 51);
end $$;
select is(pg_temp.newer46(), 'back_to_p2=t more_before_p2=t back_to_p1=t more_before_p1=f',
  'AC-13 paging (newer): from page 3''s first row the two-read newer form returns page 2 (and "newer rows exist"); from page 2''s first row, page 1 (no newer rows)');

-- date bounds and category filter (2), as PA at P -------------------------------------------------------------------
select is(pg_temp.r46('PA', format(
    $q$ select format('w1=%%s w2=%%s w3=%%s w4=%%s',
                      count(*) filter (where occurred_at >= %1$L::timestamptz and occurred_at < %1$L::timestamptz + interval '10 minutes'),
                      count(*) filter (where occurred_at >= %1$L::timestamptz + interval '30 minutes'),
                      count(*) filter (where occurred_at >= %1$L::timestamptz - interval '1 day' and occurred_at < %1$L::timestamptz),
                      count(*) filter (where occurred_at < %1$L::timestamptz - interval '1 day'))
          from public.console_audit_events where center_id = %2$L $q$, '2026-11-01 10:00:00+00', pg_temp.fx('P'))),
  'w1=59 w2=1 w3=40 w4=0',
  'AC-13 date bounds at P: occurred_at >= from (inclusive) and < to (exclusive): [T0, T0+10 min) = 50 ties + 9; >= T0+30 min = 1; [T0−1 d, T0) = 40; before = 0');
select is(pg_temp.r46('PA', format(
    $q$ select format('credit=%%s role=%%s', count(*) filter (where category = 'credit'), count(*) filter (where category = 'role'))
          from public.console_audit_events where center_id = %L $q$, pg_temp.fx('P'))),
  'credit=120 role=0',
  'AC-13 category filter at P: credit = all 120, role = 0');

-- index use (4): the T17 shapes as the owner, after ANALYZE, enable_seqscan off ------------------------------------
-- owner 13 Dec 00:47 (spec §9 #17): every table the view joins is analysed here, so the plans do not depend on
-- autovacuum timing on the fresh stack
analyze public.audit_events, public.centers, public.profiles, public.credit_ledger, public.orders, public.visits,
        public.center_memberships, public.role_assignments;
create function pg_temp.explain46(p_sql text) returns text language plpgsql as $$
declare l text; v text := '';
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    perform set_config('enable_seqscan', 'off', true);
    -- owner 13 Dec 00:47 (§9 #17): no bitmap scan, hash/merge join or sort, so the order and the bounded read must come
    -- from an ordered per-center index scan (one stable plan on small CI data)
    perform set_config('enable_bitmapscan', 'off', true);
    perform set_config('enable_hashjoin', 'off', true);
    perform set_config('enable_mergejoin', 'off', true);
    perform set_config('enable_sort', 'off', true);
    for l in execute 'explain (costs off) ' || p_sql loop
      v := v || l || E'\n';
    end loop;
    perform set_config('enable_seqscan', 'on', true);
    perform set_config('enable_bitmapscan', 'on', true);
    perform set_config('enable_hashjoin', 'on', true);
    perform set_config('enable_mergejoin', 'on', true);
    perform set_config('enable_sort', 'on', true);
  exception when others then
    perform set_config('enable_seqscan', 'on', true);
    perform set_config('enable_bitmapscan', 'on', true);
    perform set_config('enable_hashjoin', 'on', true);
    perform set_config('enable_mergejoin', 'on', true);
    perform set_config('enable_sort', 'on', true);
    v := sqlstate || ' ' || sqlerrm;
  end;
  return v;
end $$;
create temp table t46_cursor as
select id, occurred_at from pg_temp.t46_full where occurred_at = timestamptz '2026-11-01 10:00:00+00' order by id desc
offset 24 limit 1;
create function pg_temp.q46(p_where text, p_order text) returns text language sql stable as $$
  select format('select id, occurred_at, center_name, center_timezone, category, action, actor_role, actor_name, object_type, '
                'reason, before, after, subject_membership_id, subject_name, token_no from public.console_audit_events '
                'where center_id = %L%s order by %s limit 51', pg_temp.fx('P'), p_where, p_order)
$$;
select matches(pg_temp.explain46(pg_temp.q46('', 'occurred_at desc, id desc')),
  '(Index Scan( Backward)? using|Index Only Scan( Backward)? using|Bitmap Index Scan on) audit_events_center_keyset',
  'AC-13 / T17 q1 (first page at a center): index scan on audit_events_center_keyset');
select matches(pg_temp.explain46(pg_temp.q46(' and category = ''role'' and occurred_at >= now() - interval ''30 days''',
                                             'occurred_at desc, id desc')),
  '(Index Scan( Backward)? using|Index Only Scan( Backward)? using|Bitmap Index Scan on) audit_events_center_category',
  'AC-13 / T17 q2 (rare category, 30 days): index scan on audit_events_center_category (the view''s category expression matches the index expression, Risk 5)');
select matches(pg_temp.explain46(pg_temp.q46(
    format(' and occurred_at = %L and id < %s', (select occurred_at from pg_temp.t46_cursor), (select id from pg_temp.t46_cursor)),
    'id desc')),
  '(Index Scan( Backward)? using|Index Only Scan( Backward)? using|Bitmap Index Scan on) audit_events_center_keyset[^\n]*\n\s+Index Cond: \(\((a\.)?center_id = [^)]*\) AND \((a\.)?occurred_at = [^)]*\) AND \((a\.)?id < ',
  'AC-13 / T17 q3a (ties at the cursor): audit_events_center_keyset with Index Cond on (center_id, occurred_at, id), so the deep tie page reads ≤ 51 entries (T-2)');
-- q3a at any data size (owner 19:23 A5 fix): over Q's 150 tied rows (125 below the cursor) the plan bounds id in the
-- index (no Filter on id) and the scan of audit_events hands at most 51 rows to the Limit (EXPLAIN ANALYZE, owner)
create temp table t46_qcursor as
select id, occurred_at from public.audit_events where center_id = pg_temp.fx('Q') order by id desc offset 24 limit 1;
create function pg_temp.q46q() returns text language sql stable as $$
  select replace(pg_temp.q46(format(' and occurred_at = %L and id < %s', c.occurred_at, c.id), 'id desc'),
                 format('%L', pg_temp.fx('P')), format('%L', pg_temp.fx('Q')))
    from pg_temp.t46_qcursor c
$$;
create function pg_temp.rows46q() returns text language plpgsql as $$
declare l text; v_max int := -1; v_n int; v_below bigint;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  select count(*) into v_below from public.audit_events a, pg_temp.t46_qcursor c
   where a.center_id = pg_temp.fx('Q') and a.occurred_at = c.occurred_at and a.id < c.id;
  begin
    perform set_config('enable_seqscan', 'off', true);
    -- owner 13 Dec 00:47 (§9 #17): no bitmap scan, hash/merge join or sort, so the order and the bounded read must come
    -- from an ordered per-center index scan (one stable plan on small CI data)
    perform set_config('enable_bitmapscan', 'off', true);
    perform set_config('enable_hashjoin', 'off', true);
    perform set_config('enable_mergejoin', 'off', true);
    perform set_config('enable_sort', 'off', true);
    for l in execute 'explain (analyze, costs off, timing off, summary off) ' || pg_temp.q46q() loop
      if l ~ ' on audit_events' and l ~ 'actual rows=[0-9]+' then
        v_n := (regexp_match(l, 'actual rows=([0-9]+)'))[1]::int;
        v_max := greatest(v_max, v_n);
      end if;
    end loop;
    perform set_config('enable_seqscan', 'on', true);
    perform set_config('enable_bitmapscan', 'on', true);
    perform set_config('enable_hashjoin', 'on', true);
    perform set_config('enable_mergejoin', 'on', true);
    perform set_config('enable_sort', 'on', true);
  exception when others then
    perform set_config('enable_seqscan', 'on', true);
    perform set_config('enable_bitmapscan', 'on', true);
    perform set_config('enable_hashjoin', 'on', true);
    perform set_config('enable_mergejoin', 'on', true);
    perform set_config('enable_sort', 'on', true);
    return sqlstate || ' ' || sqlerrm;
  end;
  return format('tied_below_cursor=%s scan_rows_le_51=%s (max scan rows on audit_events: %s)', v_below,
                v_max between 0 and 51, v_max);
end $$;
select matches(
  (select format('plan_ok=%s filter_on_id=%s', p ~ 'Index Cond: [^\n]*id < ', p ~ 'Filter:[^\n]*id < ')
     from (select pg_temp.explain46(pg_temp.q46q()) as p) x),
  '^plan_ok=t filter_on_id=f$',
  'AC-13 / T17 q3a over 150 tied rows (Q): id < cursor is in the Index Cond and in no Filter line (T-2)');
select matches(pg_temp.rows46q(), '^tied_below_cursor=125 scan_rows_le_51=t ',
  'AC-13 / T17 q3a over 150 tied rows (Q, 125 below the cursor): the scan of audit_events returns ≤ 51 rows (EXPLAIN ANALYZE)');
select matches(pg_temp.explain46(pg_temp.q46(
    format(' and occurred_at < %L', (select occurred_at from pg_temp.t46_cursor)), 'occurred_at desc, id desc')),
  '(Index Scan( Backward)? using|Index Only Scan( Backward)? using|Bitmap Index Scan on) audit_events_center_keyset[^\n]*\n\s+Index Cond: \(\((a\.)?center_id = [^)]*\) AND \((a\.)?occurred_at < ',
  'AC-13 / T17 q3b (older than the cursor): audit_events_center_keyset with Index Cond on (center_id, occurred_at)');

-- catalog (3) ------------------------------------------------------------------------------------------------------
select is(
  array(select i.relname::text from pg_index x join pg_class i on i.oid = x.indexrelid
         where x.indrelid = 'public.audit_events'::regclass order by i.relname::text collate "C"),
  array['audit_events_center_category', 'audit_events_center_keyset', 'audit_events_object', 'audit_events_pkey',
        'audit_events_request_once'],
  'AC-13 indexes on audit_events = the 02 ones minus audit_events_center_time (dropped by M3, owner 12 Dec 19:23, option (b)) + exactly the two per-center keyset indexes (no audit_events_keyset / audit_events_category_keyset, A-4 (a))');
select is(pg_get_indexdef(to_regclass('public.audit_events_center_keyset')),
  'CREATE INDEX audit_events_center_keyset ON public.audit_events USING btree (center_id, occurred_at DESC, id DESC)',
  'M3 audit_events_center_keyset = (center_id, occurred_at desc, id desc)');
-- pg_get_indexdef pretty-prints the CASE over several lines: whitespace runs are folded to one space first
select matches(regexp_replace(coalesce(pg_get_indexdef(to_regclass('public.audit_events_center_category')), '<missing>'), '\s+', ' ', 'g'),
  '^CREATE INDEX audit_events_center_category ON public\.audit_events USING btree \(center_id, \( ?CASE split_part\(action, ''\.''::text, 1\) WHEN ''account''::text THEN ''role''::text WHEN ''order''::text THEN ''visit''::text WHEN ''platform''::text THEN ''center''::text ELSE split_part\(action, ''\.''::text, 1\) END\), occurred_at DESC, id DESC\)$',
  'M3 audit_events_center_category = (center_id, <the view''s category expression>, occurred_at desc, id desc)');

select * from finish();
rollback;
