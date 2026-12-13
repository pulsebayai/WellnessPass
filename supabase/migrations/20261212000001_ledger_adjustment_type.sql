-- 07-M1: ledger entry type 'adjustment' (07 spec, D-63). Own file: the value must be committed before M2 uses it in
-- the CHECK, the trigger WHEN clause and the partial index. No data, no grant change (USAGE on the type is unchanged).
-- `if not exists` (architect plan review A-R1): the M1 down cannot drop the value, so `02_app_role.test.sh` (downs, then
-- `supabase migration up`) re-applies this file over a type that still holds 'adjustment'; without it the re-up fails 42710.
alter type public.ledger_entry_type add value if not exists 'adjustment';
