-- Rollback for 10-M1 20261222000001_shake_ice_kind (dev/staging only; never prod: not promoted). Run after
-- 20261222000002.down. Spec: Data model → Down scripts.
-- Postgres cannot drop an enum value. The value 'shake_ice' stays unused once M2.down has run. A `db reset` to an
-- earlier version removes it with the type's history. M1 re-applies over it as a no-op (`add value if not exists`).
select 1;
