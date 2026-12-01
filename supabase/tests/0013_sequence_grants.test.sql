-- Regression #26 (feature 02, schema lock 02): sequence privileges. Architect ruling A-37, D-14.
-- service_role needs no privilege on public.audit_events_id_seq: `generated always as identity` inserts need no
-- sequence grant. Hosted default privileges granted it USAGE/SELECT/UPDATE, which the nightly drift check reported
-- as `REVOKE ALL ON SEQUENCE "public"."audit_events_id_seq" FROM "service_role"`.
-- Fail-first evidence: these cases already pass on the migration-built local stack (no hosted default privileges
-- there); the failing evidence is the hosted drift check, run 46713048667, issue #26. This file pins the intended
-- state so a future migration cannot add the grants locally either.
-- Runs as the migration owner (postgres). No fixture rows needed.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

-- audit_events_id_seq, exact (3) ---------------------------------------------------------------------------
select sequence_privs_are('public', 'audit_events_id_seq', 'anon', '{}'::text[], 'anon holds nothing on audit_events_id_seq');
select sequence_privs_are('public', 'audit_events_id_seq', 'authenticated', '{}'::text[], 'authenticated holds nothing on audit_events_id_seq');
select sequence_privs_are('public', 'audit_events_id_seq', 'service_role', '{}'::text[], 'A-37: service_role holds nothing on audit_events_id_seq');

-- every sequence in public/private, catalog-driven (1) -----------------------------------------------------
select is_empty($$
  select c.relname, a.grantee
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   cross join lateral aclexplode(coalesce(c.relacl, acldefault('S', c.relowner))) a
   where c.relkind = 'S'
     and n.nspname in ('public', 'private')
     and (a.grantee = 0
          or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated', 'service_role')))
$$, 'A-37: no sequence in public/private grants anything to PUBLIC, anon, authenticated or service_role');

select * from finish();
rollback;
