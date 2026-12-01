-- Rollback for M2 20261201000002_audit_idempotency (dev/staging only; never prod). Run after 03.down, before 01.down.
-- WARNING: dropping audit_events DESTROYS AUDIT HISTORY.
drop table if exists public.idempotency_keys;
drop table if exists public.audit_events;
drop function if exists private.audit_events_immutable();
