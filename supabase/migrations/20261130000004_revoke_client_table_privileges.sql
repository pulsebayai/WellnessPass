-- 0004: client roles never get TRUNCATE (bypasses RLS), TRIGGER or REFERENCES on public tables,
-- whatever the platform's default privileges grant. Future tables: also handled by the default-privileges
-- change below, and every new migration must still revoke explicitly (architecture rule).
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke truncate, trigger, references on tables from anon, authenticated;
