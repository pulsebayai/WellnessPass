-- 07 step A1: characterization first (spec Test strategy §2; plan A1 + tester annotation). Expected GREEN on the 07
-- plan HEAD (9c247b3, before M1) and GREEN through A2–A10: it pins 05/06 behaviour that 07-A must keep.
--   (1) the VALUES of the 13 existing ledger_history columns (id … visit_token_no; the 07 column-list change is made in
--       0020/0032, spec §9) for a debit, a refund, a grant, a voided grant and its void, each read by a center admin
--       and by the member (D-36 reader paths), so M2's view rewrite cannot change them;
--   (2) public.queue_refund_visit responses (ok body keys and values; already_refunded {entryId}; not_refundable
--       {visitStatus}) and the refund flags private.visit_refunded, my_visits.refunded, staff_queue.refunded,
--       staff_unserved_visits.refunded for a refunded and an unrefunded cancelled visit (and one refunded here);
--   (3) the audit_events.action literals written by the current functions (pg_proc.prosrc scan of every
--       `insert into public.audit_events (…) values (…` / `select …` in public and private), printed as ONE diag line
--       (copied into apps/web/lib/__fixtures__/audit-actions-07.json for A8) and asserted as: recorded 06 list ⊆
--       current ⊆ recorded ∪ {credit.adjusted} (tester annotation (i): A3 adds credit.adjusted to a definer body);
--   (4) credit_ledger_reserved_types (22023) and credit_ledger_shape (23514) refuse raw refund/debit shapes outside
--       the 05 writers (owner inserts, each in a rolled-back subtransaction), with a valid-shape control (not vacuous).
-- Fixtures: test-utils/isolation_prelude_05.psql + pg_temp.seed05() (+91 90000 030xx personas and members, centers
-- A/B active, C inactive; seeded visits v5:* incl. the refunded v5:XA2@A:r; prelude_03 grants/voids), all
-- in-transaction and rolled back (H-1). Calls run as service_role with service-role claims (as queue-action), each
-- followed by `set constraints all immediate` then `deferred` (H-4, 0035 call35 pattern). No fixture user, center or
-- wallet is read or written. Null-safe (A-5): every read goes through pg_temp.q05 (one not-ok line, never an abort).
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

\ir test-utils/isolation_prelude_05.psql

select pg_temp.seed05();

-- helpers ------------------------------------------------------------------------------------------------------------
create function pg_temp.k42(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9042-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h42(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t42-request-' || p_n, 'UTF8')), 'hex') $$;

-- one statement returning one jsonb, as service_role with service-role claims, then every deferred check forced and
-- deferred again as the owner; any error → {"raised": sqlstate, "message": …} with the call's effects rolled back.
create function pg_temp.call42(p_sql text) returns jsonb language plpgsql as $$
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
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;
create function pg_temp.cv42(p_actor text, p_n int, p_visit text, p_reason text, p_refund boolean) returns jsonb
language sql as $$
  select pg_temp.call42(format(
    'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
    pg_temp.fx(p_actor), pg_temp.k42(p_n), pg_temp.h42(p_n), pg_temp.fx(p_visit), p_reason, p_refund)) $$;
create function pg_temp.rv42(p_actor text, p_n int, p_visit text, p_reason text) returns jsonb language sql as $$
  select pg_temp.call42(format(
    'select public.queue_refund_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
    pg_temp.fx(p_actor), pg_temp.k42(p_n), pg_temp.h42(p_n), pg_temp.fx(p_visit), p_reason)) $$;

-- r42(persona, sql): q05(sql) as that persona (as05: own live session), then back to the owner with no claims
create function pg_temp.r42(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- the refund entry of a visit (as the owner; null when none)
create function pg_temp.rid42(p_visit text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform set_config('role', 'none', true);
  select e.id into v from public.credit_ledger e where e.visit_id = pg_temp.fx(p_visit) and e.entry_type = 'refund';
  return v;
end $$;

-- sorted keys of a jsonb object (null for anything else)
create function pg_temp.keys42(p jsonb) returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'object'
              then array(select k from jsonb_object_keys(p) k order by k collate "C") end $$;

-- (1) the 13 ledger_history columns of one entry, as a persona: ids as fixture labels, timestamps as now/other/<null>
create function pg_temp.lh42(p_persona text, p_entry text) returns text language sql as $$
  select pg_temp.r42(p_persona, format($q$
    select format('id=%%s m=%%s u=%%s c=%%s type=%%s qty=%%s ref=%%s voids=%%s voided_by=%%s voided_at=%%s created=%%s visit=%%s token=%%s',
                  pg_temp.lbl(id), pg_temp.lbl(membership_id), pg_temp.lbl(user_id), pg_temp.lbl(center_id),
                  entry_type::text, quantity, coalesce(order_ref, '<null>'),
                  case when voids_entry_id is null then '<null>' else pg_temp.lbl(voids_entry_id) end,
                  case when voided_by_entry_id is null then '<null>' else pg_temp.lbl(voided_by_entry_id) end,
                  case when voided_at is null then '<null>' when voided_at = now() then 'now' else 'other' end,
                  case when created_at is null then '<null>' when created_at = now() then 'now' else 'other' end,
                  case when visit_id is null then '<null>' else pg_temp.lbl(visit_id) end,
                  coalesce(visit_token_no::text, '<null>'))
      from public.ledger_history where id = %L $q$, pg_temp.fx(p_entry)))
$$;

-- (2) the four refund flags of one visit: visit_refunded / staff_queue / staff_unserved_visits as S (staff@A),
-- my_visits as the visit's member (label v5:<member>@<center>:<k>)
create function pg_temp.fl42(p_visit text) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); v_member text := split_part(substr(p_visit, 4), '@', 1);
begin
  return format('vr=%s mv=%s sq=%s su=%s',
    pg_temp.r42('S', format('select private.visit_refunded(%L::uuid)::text', v_id)),
    pg_temp.r42(v_member, format('select refunded::text from public.my_visits where visit_id = %L', v_id)),
    pg_temp.r42('S', format('select refunded::text from public.staff_queue where visit_id = %L', v_id)),
    pg_temp.r42('S', format('select refunded::text from public.staff_unserved_visits where visit_id = %L', v_id)));
end $$;

-- (4) try42(probe): the probe as the owner inside a subtransaction that is always rolled back (no row and no pending
-- deferred event survives). Returns 'ok' or the probe's sqlstate.
create function pg_temp.try42(p_probe text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    begin
      execute p_probe;
      v := 'ok';
    exception when others then
      v := sqlstate;
    end;
    raise exception 'try42 rollback' using errcode = 'WP042';
  exception when sqlstate 'WP042' then
    null;
  end;
  return v;
end $$;
-- raw ledger row: member label (user), membership label, center label, type, quantity, visit label|null, order_ref|null
create function pg_temp.le42(p_user text, p_m text, p_center text, p_type text, p_qty int, p_visit text,
                             p_order_ref text) returns text language sql stable as $$
  select format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id, '
                'order_ref) values (%L, %L, %L, %L, %s, %L, %L)',
                pg_temp.fx(p_m), pg_temp.fx(p_user), pg_temp.fx(p_center), p_type, p_qty,
                case when p_visit is null then null else pg_temp.fx(p_visit) end, p_order_ref) $$;

-- (4) reserved shapes (10): before any write of (2), so v5:XA@A:d6 is still an unrefunded cancelled visit ------------
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'refund', 1, 'v5:XA@A:d6', null)), 'ok',
  'char-07: reserved shapes refused — control: raw refund +1 of the cancelled, unrefunded v5:XA@A:d6 (shake cancelled, its debit, A active) passes the insert-time checks');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'refund', 1, 'v5:XA@A:y', null)), '22023',
  'char-07: reserved shapes refused — refund +1 naming an ACTIVE visit (v5:XA@A:y) → 22023');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'refund', 1, null, null)), '22023',
  'char-07: reserved shapes refused — refund +1 with a null visit_id → 22023');
select is(pg_temp.try42(pg_temp.le42('XA2', 'm:XA2@A', 'A', 'refund', 1, 'v5:XA@A:d6', null)), '22023',
  'char-07: reserved shapes refused — refund +1 on another membership naming v5:XA@A:d6 → 22023');
select is(pg_temp.try42(pg_temp.le42('MC', 'm:MC@C', 'C', 'refund', 1, 'v5:MC@C:c', null)), '22023',
  'char-07: reserved shapes refused — refund +1 of a cancelled visit at the INACTIVE center C → 22023');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'refund', 2, 'v5:XA@A:d6', null)), '22023',
  'char-07: reserved shapes refused — refund +2 of v5:XA@A:d6 → 22023 (the BEFORE trigger runs before the CHECK)');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'refund', 1, 'v5:XA@A:d6', 'E2E-T42-0001')), '23514',
  'char-07: reserved shapes refused — refund +1 of v5:XA@A:d6 with an order_ref → 23514 (credit_ledger_shape)');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'debit', -1, null, null)), '22023',
  'char-07: reserved shapes refused — debit −1 with a null visit_id → 22023');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'debit', -1, 'v5:XA@A:d6', null)), '22023',
  'char-07: reserved shapes refused — debit −1 naming a CANCELLED visit (v5:XA@A:d6) → 22023');
select is(pg_temp.try42(pg_temp.le42('XA', 'm:XA@A', 'A', 'debit', 1, null, null)), '22023',
  'char-07: reserved shapes refused — debit +1 → 22023');

-- (1) ledger_history 13 column values (10) -----------------------------------------------------------------------------
select is(pg_temp.lh42(x.p, x.e), x.want,
          format('char-07: ledger_history 13 column values (debit, refund, grant, voided grant) — %s as %s', x.e, x.p))
  from (values
    (1, 'CA', 'e5:XA2@A:r:d',
     'id=e5:XA2@A:r:d m=m:XA2@A u=XA2 c=A type=debit qty=-1 ref=<null> voids=<null> voided_by=<null> voided_at=<null> created=now visit=v5:XA2@A:r token=3'),
    (2, 'XA2', 'e5:XA2@A:r:d',
     'id=e5:XA2@A:r:d m=m:XA2@A u=XA2 c=A type=debit qty=-1 ref=<null> voids=<null> voided_by=<null> voided_at=<null> created=now visit=v5:XA2@A:r token=3'),
    (3, 'CA', 'e5:XA2@A:r:refund',
     'id=e5:XA2@A:r:refund m=m:XA2@A u=XA2 c=A type=refund qty=1 ref=<null> voids=<null> voided_by=<null> voided_at=<null> created=now visit=v5:XA2@A:r token=3'),
    (4, 'XA2', 'e5:XA2@A:r:refund',
     'id=e5:XA2@A:r:refund m=m:XA2@A u=XA2 c=A type=refund qty=1 ref=<null> voids=<null> voided_by=<null> voided_at=<null> created=now visit=v5:XA2@A:r token=3'),
    (5, 'CA', 'e:M@A:g',
     'id=e:M@A:g m=m:M@A u=M c=A type=grant qty=5 ref=E2E-ISO3-0001 voids=<null> voided_by=<null> voided_at=<null> created=now visit=<null> token=<null>'),
    (6, 'M', 'e:M@A:g',
     'id=e:M@A:g m=m:M@A u=M c=A type=grant qty=5 ref=E2E-ISO3-0001 voids=<null> voided_by=<null> voided_at=<null> created=now visit=<null> token=<null>'),
    (7, 'CB', 'e:MAB@B:g2',
     'id=e:MAB@B:g2 m=m:MAB@B u=MAB c=B type=grant qty=3 ref=E2E-ISO3-0003 voids=<null> voided_by=e:MAB@B:g2v voided_at=now created=now visit=<null> token=<null>'),
    (8, 'MAB', 'e:MAB@B:g2',
     'id=e:MAB@B:g2 m=m:MAB@B u=MAB c=B type=grant qty=3 ref=E2E-ISO3-0003 voids=<null> voided_by=e:MAB@B:g2v voided_at=now created=now visit=<null> token=<null>'),
    (9, 'CB', 'e:MAB@B:g2v',
     'id=e:MAB@B:g2v m=m:MAB@B u=MAB c=B type=grant_void qty=-3 ref=<null> voids=e:MAB@B:g2 voided_by=<null> voided_at=<null> created=now visit=<null> token=<null>'),
    (10, 'MAB', 'e:MAB@B:g2v',
     'id=e:MAB@B:g2v m=m:MAB@B u=MAB c=B type=grant_void qty=-3 ref=<null> voids=e:MAB@B:g2 voided_by=<null> voided_at=<null> created=now visit=<null> token=<null>')
  ) as x(i, p, e, want) order by x.i;

-- (2) refund flags and queue_refund_visit bodies (10) ------------------------------------------------------------------
-- setup: S cancels XA2's active visit of today without a refund → an unrefunded cancelled visit in staff_queue too
select is(pg_temp.cv42('S', 1, 'v5:XA2@A:now', 'E2E char07 member left', false),
  jsonb_build_object('ok', true, 'visitId', pg_temp.fx('v5:XA2@A:now'), 'tokenNo', 1, 'visitStatus', 'cancelled',
                     'endReason', 'staff_cancelled', 'teaState', 'cancelled', 'shakeState', 'cancelled',
                     'refundEntryId', null),
  'char-07: refund flags and queue_refund_visit bodies — setup: S cancels v5:XA2@A:now (tea preparing) without a refund → ok, refundEntryId null');
select is(pg_temp.fl42('v5:XA2@A:r'), 'vr=true mv=true sq=true su=true',
  'char-07: refund flags and queue_refund_visit bodies — refunded cancelled visit of today (v5:XA2@A:r): visit_refunded, my_visits, staff_queue, staff_unserved_visits all true');
select is(pg_temp.fl42('v5:XA2@A:now'), 'vr=false mv=false sq=false su=false',
  'char-07: refund flags and queue_refund_visit bodies — unrefunded cancelled visit of today (v5:XA2@A:now): all four false');
select is(pg_temp.fl42('v5:XA@A:d6'), 'vr=false mv=false sq=<no row> su=false',
  'char-07: refund flags and queue_refund_visit bodies — unrefunded cancelled visit of d−6 (v5:XA@A:d6): false; not in staff_queue (current day only)');

create temp table t42_r (name text primary key, j jsonb);
insert into pg_temp.t42_r values ('ok', pg_temp.rv42('S', 2, 'v5:XA@A:d6', 'E2E char07 not served'));
select is((select j from pg_temp.t42_r where name = 'ok'),
  jsonb_build_object('ok', true, 'entryId', pg_temp.rid42('v5:XA@A:d6'), 'visitId', pg_temp.fx('v5:XA@A:d6'), 'tokenNo', 6),
  'char-07: refund flags and queue_refund_visit bodies — S refunds v5:XA@A:d6 → {ok:true, entryId = its new refund, visitId, tokenNo 6}');
select is(pg_temp.keys42((select j from pg_temp.t42_r where name = 'ok')), array['entryId', 'ok', 'tokenNo', 'visitId'],
  'char-07: refund flags and queue_refund_visit bodies — ok body keys exactly {ok, entryId, visitId, tokenNo} (no balance)');
select is(pg_temp.fl42('v5:XA@A:d6') || ' ' || pg_temp.fl42('v5:XA2@A:now'),
  'vr=true mv=true sq=<no row> su=true vr=false mv=false sq=false su=false',
  'char-07: refund flags and queue_refund_visit bodies — after the refund v5:XA@A:d6 flags flip to true; v5:XA2@A:now stays false');
select is(pg_temp.rv42('S', 3, 'v5:XA@A:d6', 'E2E char07 not served again'),
  jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.rid42('v5:XA@A:d6')),
  'char-07: refund flags and queue_refund_visit bodies — second refund of v5:XA@A:d6 (new key) → already_refunded {entryId = the refund just written}');
select is(pg_temp.rv42('S', 4, 'v5:XA2@A:r', 'E2E char07 not served'),
  jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.fx('e5:XA2@A:r:refund')),
  'char-07: refund flags and queue_refund_visit bodies — refund of the seeded refunded visit → already_refunded {entryId = e5:XA2@A:r:refund}');
select is(pg_temp.rv42('S', 5, 'v5:XA@A:y', 'E2E char07 not served'),
  jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', 'active'),
  'char-07: refund flags and queue_refund_visit bodies — refund of an ACTIVE visit (v5:XA@A:y) → not_refundable {visitStatus active}');

-- (3) audit action literals (1 + diag) ----------------------------------------------------------------------------------
create temp table t42_actions as
select distinct m[1] as action
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 cross join lateral regexp_matches(p.prosrc,
         'insert\s+into\s+public\.audit_events\s*\([^)]*\)\s*(values\s*\([^;]*|select[^;]*)', 'gi') s
 cross join lateral regexp_matches(s[1], '''([a-z_]+\.[a-z_]+)''', 'g') m
 where n.nspname in ('public', 'private');
select diag('char-07 audit actions: '
            || (select string_agg(action, ',' order by action collate "C") from pg_temp.t42_actions));
-- 08-B spec §9 #3 (R-B3A): M 1701 writes the five menu.* actions; current ⊆ recorded ∪ {07 and 08-B additions}
-- 11 A6 (E-5): 11-M2 queue_take_over_order writes order.taken_over; added to the additions
select is(
  array(select action from pg_temp.t42_actions where action not in ('credit.adjusted', 'visit.guest_created', 'menu.item_added', 'menu.item_deactivated', 'menu.item_reactivated', 'menu.item_renamed', 'menu.reordered', 'role.platform_admin_added', 'account.platform_admin_created', 'role.platform_admin_removed', 'account.platform_admin_pin_reset', 'order.taken_over')
         order by action collate "C"),
  array['account.created', 'account.pin_changed', 'account.pin_reset', 'center.created', 'center.deactivated',
        'center.reactivated', 'credit.granted', 'credit.opening_balance', 'credit.refunded', 'credit.voided',
        'member.attached', 'member.created', 'member.paused', 'member.renamed', 'member.resumed', 'order.advanced',
        'platform.settings_changed', 'role.assigned', 'role.removed', 'visit.cancelled', 'visit.checked_in',
        'visit.day_closed'],
  'char-07: audit action literals — the 22 recorded 06 actions ⊆ current ⊆ recorded ∪ {credit.adjusted, visit.guest_created, menu.* (08-B: item_added, item_deactivated, item_reactivated, item_renamed, reordered), 12 platform-admin actions (role.platform_admin_added, account.platform_admin_created, role.platform_admin_removed, account.platform_admin_pin_reset), order.taken_over (11)}');

select * from finish();
rollback;
