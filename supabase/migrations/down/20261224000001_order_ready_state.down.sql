-- Rollback for 11-M1 20261224000001_order_ready_state (dev/staging only; never prod: not promoted). Run after
-- 20261224000002.down. Spec: Data model → Down scripts.
-- Postgres cannot drop an enum value (D-63 precedent). The value 'ready' stays unused and fails closed under the
-- orders_shape that M2.down restores. A `db reset` to an earlier version removes it with the type's history. M1
-- re-applies over it as a no-op (`add value if not exists`).
select 1;
