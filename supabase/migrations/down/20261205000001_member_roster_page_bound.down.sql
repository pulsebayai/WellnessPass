-- Rollback for M3 20261205000001_member_roster_page_bound (dev/staging only; never prod). Run before
-- 20261204000002.down. Restores the M1 member_roster verbatim (20261204000001_memberships_ledger.sql l.411–419).
create or replace view public.member_roster with (security_invoker = true) as
select m.id, m.center_id, m.user_id, m.display_name, m.phone_e164, m.status, m.status_changed_at, m.created_at,
       m.consent_confirmed_at, m.consent_confirmed_by, m.consent_actor_role, m.consent_notice_version,
       (select coalesce(sum(e.quantity), 0) from public.credit_ledger e where e.membership_id = m.id)::int as balance,
       exists (select 1 from public.credit_ledger o
                where o.membership_id = m.id and o.entry_type = 'opening_balance'
                  and not exists (select 1 from public.credit_ledger v where v.voids_entry_id = o.id))
         as has_live_opening_balance
  from public.center_memberships m;

revoke all on public.member_roster from anon, authenticated, service_role;
grant select on public.member_roster to authenticated, service_role;
