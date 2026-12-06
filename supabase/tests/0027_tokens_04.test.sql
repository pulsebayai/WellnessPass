-- 04 tokens (AC-8, O-3, QUE-01). Spec: Data model → M2 functions (private.service_day), FR token rules;
-- Test strategy §1 row 8. Built up across steps:
--   part 1 (A6, this part): private.service_day(p_timezone text, p_at timestamptz) returns date =
--     (p_at at time zone p_timezone)::date — the center-local service day at fixed instants. The AC-8 pair for
--     Asia/Kolkata (UTC+05:30, no DST): 2026-12-06 18:29:59+00 → 2026-12-06, 18:30:00+00 → 2026-12-07; plus
--     cases that fail if the timezone argument is ignored (UTC, a negative offset) and one call as service_role
--     (the only role with EXECUTE; member_check_in calls it inside its definer body).
--   part 2 (A7): tokens 1, 2, 3 at one center through member_check_in; two centers both 1; a refused check-in
--     between two accepts → no gap; a rolled-back (savepoint) accept consumes no number; unique
--     (center_id, service_day, token_no) 23505 as owner; 9999 cap → check.
-- Runs as the migration owner (postgres) except where a case switches to service_role. No fixture rows.
-- Red before A6: the first call aborts the file with 42883
-- `function private.service_day(text, timestamp with time zone) does not exist`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

-- part 1 (A6): private.service_day ----------------------------------------------------------------------------
-- (1)–(2) AC-8: the Asia/Kolkata day boundary is 18:30:00 UTC
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:29:59+00'), date '2026-12-06',
  'service_day Asia/Kolkata 2026-12-06 18:29:59+00 → 2026-12-06 (23:59:59 IST)');
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:30:00+00'), date '2026-12-07',
  'service_day Asia/Kolkata 2026-12-06 18:30:00+00 → 2026-12-07 (00:00:00 IST, first instant of the next day)');
-- (3)–(5) the timezone argument decides the day (a body that ignores it, or uses the session TimeZone, fails one)
select is(private.service_day('UTC'::text, timestamptz '2026-12-06 18:30:00+00'), date '2026-12-06',
  'service_day UTC 2026-12-06 18:30:00+00 → 2026-12-06 (same instant, other zone, other day)');
select is(private.service_day('America/New_York'::text, timestamptz '2026-12-07 04:59:59+00'), date '2026-12-06',
  'service_day America/New_York 2026-12-07 04:59:59+00 → 2026-12-06 (negative offset)');
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 00:00:00+00'), date '2026-12-06',
  'service_day Asia/Kolkata 2026-12-06 00:00:00+00 → 2026-12-06 (05:30 IST; UTC midnight is not the boundary)');
-- (6) independent of the session TimeZone setting
set local timezone = 'America/Los_Angeles';
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:30:00+00'), date '2026-12-07',
  'service_day Asia/Kolkata 18:30:00+00 → 2026-12-07 with session TimeZone America/Los_Angeles');
reset timezone;
-- (7) service_role (the only EXECUTE holder, 0028) gets the same day
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(private.service_day('Asia/Kolkata'::text, timestamptz '2026-12-06 18:29:59+00'), date '2026-12-06',
  'service_day as service_role: Asia/Kolkata 18:29:59+00 → 2026-12-06');
reset role;

select * from finish();
rollback;
