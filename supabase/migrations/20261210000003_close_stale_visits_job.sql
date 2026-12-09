-- M3 scheduled visit end (feature 05-staff-queue, schema lock held by 05). Spec: Data model → M3 (pg_cron); AC-15,
-- AC-21; D-54, owner R-1. A separate file so it can be removed alone (spec Risks 3; A1 probe green, run 48224920023).
-- private.close_stale_visits(): closes every active visit whose service_day is before its center's current
-- (center-local) service day, at every center (paused memberships and inactive centers included: AC-15 "every
-- active visit", intent metric 6), through private.day_close_visit(…, 'schedule') (AC-14 shape, one visit.day_closed
-- system audit row, debit kept, no refund). Lock order (spec NFR): membership FOR UPDATE SKIP LOCKED → visit → orders
-- (the last two inside close_visit); never locks a center. A membership it cannot lock at once is skipped; a later run
-- or the member's next check-in closes that visit. At most 500 visits per run (spec sketch). Returns the count.
-- Grants: no EXECUTE for public, anon, authenticated or service_role (I-6; pg_cron runs the job as the migration
-- role postgres, the owner). The job is created active everywhere; CI switches wp-* jobs off after `supabase start`
-- (A12), and no environment branch exists in this file.
create extension if not exists pg_cron with schema pg_catalog;

create function private.close_stale_visits() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_n integer := 0;
begin
  for r in
    select v.id, v.membership_id
      from public.visits v
      join public.centers c on c.id = v.center_id
     where v.status = 'active'
       and v.service_day < private.service_day(c.timezone, pg_catalog.now())
     order by v.accepted_at
     limit 500
  loop
    perform 1 from public.center_memberships m where m.id = r.membership_id for update skip locked;
    if not found then
      continue;
    end if;
    -- re-read under the membership lock: every visit writer locks the membership first, so this state is stable
    perform 1
       from public.visits v
       join public.centers c on c.id = v.center_id
      where v.id = r.id
        and v.status = 'active'
        and v.service_day < private.service_day(c.timezone, pg_catalog.now());
    if not found then
      continue;
    end if;
    perform private.day_close_visit(r.id, 'schedule');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke execute on function private.close_stale_visits() from public, anon, authenticated, service_role;

select cron.schedule('wp-close-stale-visits', '*/15 * * * *', $$select private.close_stale_visits()$$);
