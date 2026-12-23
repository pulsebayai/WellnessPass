-- 11-M1: order state 'ready' (11 spec "Data model changes" M1, FR-1; D-63 precedent). Own file: an enum value added by
-- ALTER TYPE … ADD VALUE cannot be used in the same transaction, so it must be committed before M2 uses it (CHECKs,
-- partial index, trigger and function bodies). No data, no grant change (USAGE on the type is unchanged). No sequence.
-- `if not exists`: the M1 down cannot drop the value, so 02_app_role.test.sh (downs, then `supabase migration up`)
-- re-applies this file over a type that still holds 'ready' (07-M1 A-R1 precedent).
alter type public.order_state add value if not exists 'ready' after 'preparing';
