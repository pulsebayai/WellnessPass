-- Volume seed, database part (03 AC-30, D-43; plan A16; spec Test strategy → Volume). Run only by
-- scripts/seed-volume.ts, after its guards, as the owner through psql:
--   psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -v probe_id=<uuid> -f scripts/seed-volume.sql "$DEV_DB_URL"
-- Writes only public.* (never auth.*). Ledger triggers stay on: credits change only through credit_ledger inserts,
-- no ledger row is ever updated or deleted; a void is a grant_void entry, and the subscription gets
-- voided_at / voided_by as on the M2 void path. Audit before/after hold only ids, entry types, integers and the
-- VOL-… order ID, never a name or phone (D-23). Prints counts only.
-- Volume members: profiles +919000020000…+919000021999 = member 1…2000 (created by seed-volume.ts).
-- Memberships: 1…1200 at vol-a, 1201…1800 at vol-b, 1801…2000 at both (1,200 A, 600 B, 200 both = 2,200).
-- Wallets (fixed): standard = opening balance 20 + 21 grants of 10 + void of grant 21 (23 entries);
-- member 1 @ vol-a = opening balance 20 + 285 grants of 10 + voids of grants 20, 40, …, 280 (300 entries).
-- One transaction per center (vol-a, then vol-b); stops once the vol ledger total reaches >= 50,000.

-- (0) psql variables are not interpolated inside DO bodies: every block reads wp.probe_id instead.
select set_config('wp.probe_id', :'probe_id', false);

-- (a) idempotent exit
select count(*) >= 50000 as vol_done, count(*) as vol_rows
  from public.credit_ledger e
  join public.centers c on c.id = e.center_id
 where c.slug in ('vol-a', 'vol-b') \gset
\if :vol_done
\echo 'volume seed: already complete; vol ledger rows:' :vol_rows
\quit
\endif

-- (b) memberships, name and phone copied from profiles (composite FK), consent by the system actor (O-7, D-42).
do $$
declare
  v_probe uuid := current_setting('wp.probe_id')::uuid;
  v_rows bigint;
begin
  if (select count(*) from public.centers c where c.slug in ('vol-a', 'vol-b') and c.is_active) <> 2 then
    raise exception 'volume seed: centers vol-a / vol-b missing or inactive';
  end if;

  insert into public.center_memberships (user_id, center_id, phone_e164, display_name, consent_confirmed_at,
                                         consent_confirmed_by, consent_actor_role, consent_notice_version,
                                         created_by)
  select p.id, c.id, p.phone_e164, p.display_name, now(), v_probe, 'system', 'r1-draft', v_probe
    from (select pr.id, pr.phone_e164, pr.display_name, right(pr.phone_e164, 5)::int - 19999 as n
            from public.profiles pr
           where pr.phone_e164 ~ '^\+9190000(2[01][0-9]{3})$') p
    join public.centers c
      on (c.slug = 'vol-a' and (p.n <= 1200 or p.n > 1800))
      or (c.slug = 'vol-b' and p.n > 1200)
   order by c.slug, p.n
  on conflict (user_id, center_id) do nothing;
  get diagnostics v_rows = row_count;
  raise notice 'volume seed: memberships added: %', v_rows;
end;
$$;

-- (c)–(e) wallets: one DO block per center, generated from one body and run by \gexec in a fixed order (vol-a
-- first), each its own transaction. Within a block every step is its own statement, so the ledger trigger of a
-- later step sees the rows of the earlier ones (grants exist before their voids; balance never below 0).
select replace($body$
do $do$
declare
  v_probe uuid := current_setting('wp.probe_id')::uuid;
  v_slug text := '__CENTER__';
  v_center uuid;
  v_total bigint;
  v_targets uuid[];
  v_rows bigint;
begin
  select c.id into strict v_center from public.centers c where c.slug = v_slug;
  select count(*) into v_total
    from public.credit_ledger e join public.centers c on c.id = e.center_id
   where c.slug in ('vol-a', 'vol-b');
  if v_total >= 50000 then
    raise notice 'volume seed: %: nothing to add; vol ledger rows: %', v_slug, v_total;
    return;
  end if;

  -- (c) memberships with 0 ledger rows, fixed order (member 1 @ vol-a first, then by member number);
  -- (e) a membership is filled only while the vol total before it is below 50,000.
  select coalesce(array_agg(t.id order by t.ord), '{}') into v_targets
    from (select w.id, w.ord, sum(w.cnt) over (order by w.ord) - w.cnt as before_me
            from (select m.id,
                         case when v_slug = 'vol-a' and m.n = 1 then 300 else 23 end as cnt,
                         row_number() over (order by (v_slug = 'vol-a' and m.n = 1) desc, m.n) as ord
                    from (select cm.id, right(cm.phone_e164, 5)::int - 19999 as n
                            from public.center_memberships cm
                           where cm.center_id = v_center
                             and cm.phone_e164 ~ '^\+9190000(2[01][0-9]{3})$'
                             and not exists (select 1 from public.credit_ledger e where e.membership_id = cm.id)) m
                 ) w
         ) t
   where v_total + t.before_me < 50000;

  if cardinality(v_targets) = 0 then
    raise notice 'volume seed: %: no empty memberships to fill', v_slug;
    return;
  end if;

  -- opening balance 20 per membership
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity)
  select m.id, m.user_id, m.center_id, 'opening_balance', 20
    from public.center_memberships m
   where m.id = any (v_targets)
   order by m.id;

  -- subscriptions VOL-<n>-<k>, 10 credits each (k = 1…285 for member 1 @ vol-a, else 1…21)
  insert into public.subscriptions (membership_id, user_id, center_id, source, order_ref, credits, created_by)
  select m.id, m.user_id, m.center_id, 'external', 'VOL-' || m.n || '-' || k, 10, v_probe
    from (select cm.id, cm.user_id, cm.center_id, right(cm.phone_e164, 5)::int - 19999 as n
            from public.center_memberships cm
           where cm.id = any (v_targets)) m
    cross join lateral generate_series(1, case when v_slug = 'vol-a' and m.n = 1 then 285 else 21 end) as k
   order by m.n, k;

  -- one grant per subscription, carrying its order ID
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id,
                                    order_ref)
  select s.membership_id, s.user_id, s.center_id, 'grant', s.credits, s.id, s.order_ref
    from public.subscriptions s
   where s.membership_id = any (v_targets)
   order by s.membership_id, split_part(s.order_ref, '-', 3)::int;

  -- voids: grant 21 (standard) or grants 20, 40, …, 280 (member 1 @ vol-a); whole entry, same subscription
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, subscription_id,
                                    voids_entry_id)
  select g.membership_id, g.user_id, g.center_id, 'grant_void', -g.quantity, g.subscription_id, g.id
    from public.credit_ledger g
   where g.membership_id = any (v_targets)
     and g.entry_type = 'grant'
     and case when v_slug = 'vol-a' and g.order_ref ~ '^VOL-1-'
              then split_part(g.order_ref, '-', 3)::int % 20 = 0 and split_part(g.order_ref, '-', 3)::int <= 280
              else split_part(g.order_ref, '-', 3)::int = 21 end
   order by g.membership_id, split_part(g.order_ref, '-', 3)::int;

  -- M2 void path: a voided grant's subscription gets voided_at / voided_by (null → value only)
  update public.subscriptions s
     set voided_at = now(), voided_by = v_probe
   where s.membership_id = any (v_targets)
     and s.voided_at is null
     and exists (select 1 from public.credit_ledger v
                  where v.subscription_id = s.id and v.entry_type = 'grant_void');

  -- one note per ledger row (admin-only context, D-36)
  insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)
  select e.id, e.user_id, e.center_id, 'Volume seed', v_probe, 'system', null
    from public.credit_ledger e
   where e.membership_id = any (v_targets);

  -- one system audit row per ledger row, shaped as the M2 functions' rows (no balance_after on volume)
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  select null, 'system',
         case e.entry_type when 'grant' then 'credit.granted'
                           when 'opening_balance' then 'credit.opening_balance'
                           else 'credit.voided' end,
         'ledger_entry', e.id, e.center_id,
         case e.entry_type when 'grant' then null else 'Volume seed' end,
         case e.entry_type when 'grant_void'
              then jsonb_build_object('entry_id', e.voids_entry_id, 'entry_type', 'grant', 'quantity', -e.quantity)
         end,
         case e.entry_type
              when 'grant' then jsonb_build_object('membership_id', e.membership_id,
                                                   'subscription_id', e.subscription_id, 'entry_type', 'grant',
                                                   'quantity', e.quantity, 'order_ref', e.order_ref)
              when 'opening_balance' then jsonb_build_object('membership_id', e.membership_id,
                                                             'entry_type', 'opening_balance', 'quantity', e.quantity)
              else jsonb_build_object('void_entry_id', e.id, 'entry_type', 'grant_void', 'quantity', e.quantity)
         end,
         null
    from public.credit_ledger e
   where e.membership_id = any (v_targets)
   order by e.membership_id, e.entry_type, e.id;

  select count(*) into v_rows from public.credit_ledger e where e.membership_id = any (v_targets);
  raise notice 'volume seed: %: memberships filled: %, ledger rows added: %', v_slug, cardinality(v_targets), v_rows;
end;
$do$
$body$, '__CENTER__', v.slug)
  from (values (1, 'vol-a'), (2, 'vol-b')) as v(o, slug)
 order by v.o
\gexec

-- counts only
select (select count(*) from public.center_memberships m join public.centers c on c.id = m.center_id
         where c.slug in ('vol-a', 'vol-b')) as vol_memberships,
       (select count(distinct m.user_id) from public.center_memberships m join public.centers c on c.id = m.center_id
         where c.slug in ('vol-a', 'vol-b')) as vol_members,
       (select count(*) from public.credit_ledger e join public.centers c on c.id = e.center_id
         where c.slug in ('vol-a', 'vol-b')) as vol_ledger_rows;
