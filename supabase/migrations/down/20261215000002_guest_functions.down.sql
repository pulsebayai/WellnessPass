-- Rollback for 07-M5 20261215000002_guest_functions (dev/staging only; never prod: not promoted). Run before
-- 20261215000001.down. Spec 07-B: Data model → Down scripts. One-way once an environment holds a guest visit
-- (05 F1): fix forward instead.
-- Grown per step (plan P-B1): each pass appends its down bullets, so the file keeps the spec's bullet order.
-- B3 part: public.queue_create_guest_visit dropped.

drop function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid);
