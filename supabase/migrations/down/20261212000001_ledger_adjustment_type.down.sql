-- Rollback for 07-M1 20261212000001_ledger_adjustment_type (dev/staging only; never prod: not promoted). Run after
-- 20261212000002.down. Spec: Data model → Down scripts.
-- Postgres cannot drop an enum value. The value 'adjustment' stays unused and fails closed under the 05
-- credit_ledger_shape (coalesce(…, false)) that M2.down restores. A `db reset` to an earlier version removes it with
-- the type's history. M1 re-applies over it as a no-op (`add value if not exists`, A-R1).
select 1;
