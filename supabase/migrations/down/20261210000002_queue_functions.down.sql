-- Rollback for M2 20261210000002_queue_functions (dev/staging only; never prod: not promoted). Run after
-- 20261210000003.down and before 20261210000001.down. Spec: Data model → Down scripts.
-- Grown per step (architect I-4): after each step this file equals the spec "Down scripts" text with the statements
-- for objects that do not exist yet removed.
-- A7 part: admin_set_platform_settings dropped. platform.settings_changed audit rows stay (append-only).
drop function public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer);
