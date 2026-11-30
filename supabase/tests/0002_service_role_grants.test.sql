-- Hosted projects do not grant table privileges to service_role by default; Edge Functions and the
-- seed script depend on these grants (found on first dev deploy, 30 Nov).
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);
select ok(has_table_privilege('service_role', 'public.profiles', 'SELECT,INSERT,UPDATE,DELETE'), 'service_role can manage profiles');
select ok(has_table_privilege('service_role', 'public.auth_pins', 'SELECT,INSERT,UPDATE,DELETE'), 'service_role can manage auth_pins');
select ok(has_table_privilege('service_role', 'public.auth_rate_limits', 'SELECT,INSERT,UPDATE'), 'service_role can use auth_rate_limits');
select ok(has_function_privilege('service_role', 'public.hit_rate_limit(text, int)', 'EXECUTE'), 'service_role can call hit_rate_limit');
select * from finish();
rollback;
