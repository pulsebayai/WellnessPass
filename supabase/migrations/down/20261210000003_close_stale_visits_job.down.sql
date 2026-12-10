-- Rollback for M3 20261210000003_close_stale_visits_job (dev/staging only; never prod: not promoted). Run first,
-- before 20261210000002.down. Spec: Data model → Down scripts.
-- The job is unscheduled and the function dropped. The pg_cron extension stays (dropping it could remove other
-- jobs). Visits it closed and their visit.day_closed audit rows stay (append-only).
select cron.unschedule('wp-close-stale-visits');
drop function private.close_stale_visits();
