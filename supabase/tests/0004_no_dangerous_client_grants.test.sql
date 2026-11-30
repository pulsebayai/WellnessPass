-- Found by the nightly drift check (30 Nov): hosted default privileges give anon/authenticated
-- TRUNCATE, TRIGGER and REFERENCES on new tables. TRUNCATE ignores RLS. No public table may keep them.
begin;
create extension if not exists pgtap with schema extensions;
select plan(1);
select is_empty($$
  select format('%s on %I.%I', g.privilege_type, g.table_schema, g.table_name) || ' to ' || g.grantee
    from information_schema.role_table_grants g
   where g.table_schema = 'public'
     and g.grantee in ('anon', 'authenticated')
     and g.privilege_type in ('TRUNCATE', 'TRIGGER', 'REFERENCES')
$$, 'anon/authenticated hold no TRUNCATE/TRIGGER/REFERENCES on public tables');
select * from finish();
rollback;
