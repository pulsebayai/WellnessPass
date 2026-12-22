-- Rollback for 09-M1 20261221000001_tv_center (dev/staging only; never prod). No data involved, so this down is safe
-- at any time (05 F1's one-way rule concerns downs that drop columns holding data). Effect on running TVs: the name
-- read fails (404 PGRST202), the header shows no name, the board keeps working.
drop function public.tv_center(text);
