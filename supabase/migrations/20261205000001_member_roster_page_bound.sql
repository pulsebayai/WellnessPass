-- M3 (03, schema lock held by 03): member_roster.has_live_opening_balance as a scalar LIMIT 1 probe, not EXISTS.
-- AC-30 T2 (dev regression 47495417676: db p95 60.0 ms > 50): for the default page the planner turned the
-- correlated EXISTS into a hashed subplan that seq-scans every credit_ledger row the caller can read (RLS per row)
-- and anti-joins all voids, once per query whatever the LIMIT. A scalar subquery is never hashed: it runs per
-- returned row (index probe). Same columns, names, types, order and semantics (live = an opening_balance entry
-- with no void). No table, index, policy, function or sequence change; grants restated (D-14).
create or replace view public.member_roster with (security_invoker = true) as
select m.id, m.center_id, m.user_id, m.display_name, m.phone_e164, m.status, m.status_changed_at, m.created_at,
       m.consent_confirmed_at, m.consent_confirmed_by, m.consent_actor_role, m.consent_notice_version,
       (select coalesce(sum(e.quantity), 0) from public.credit_ledger e where e.membership_id = m.id)::int as balance,
       coalesce((select true from public.credit_ledger o
                  where o.membership_id = m.id and o.entry_type = 'opening_balance'
                    and not exists (select 1 from public.credit_ledger v where v.voids_entry_id = o.id)
                  limit 1), false) as has_live_opening_balance
  from public.center_memberships m;

revoke all on public.member_roster from anon, authenticated, service_role;
grant select on public.member_roster to authenticated, service_role;
