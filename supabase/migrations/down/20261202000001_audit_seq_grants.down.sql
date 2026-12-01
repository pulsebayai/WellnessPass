-- Rollback for 20261202000001_audit_seq_grants (dev/staging only; never prod).
grant usage, select, update on sequence public.audit_events_id_seq to service_role;
