-- A-37: identity inserts need no sequence grant; hosted default privileges differ (D-14)
revoke all on sequence public.audit_events_id_seq from public, anon, authenticated, service_role;
