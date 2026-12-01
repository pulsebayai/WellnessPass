-- M2 audit events + idempotency keys (feature 02-tenancy-roles, schema lock held by 02). Spec: Data model → M2.
-- audit_events: append-only (no client grants, service_role SELECT/INSERT only, triggers block the owner too,
-- incl. TRUNCATE); checks keep PINs, hashes, phones and names out of before/after. idempotency_keys: server-only.
-- Both: RLS on, no policies.

create table public.audit_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id uuid,                -- no FK: history outlives accounts; null = system
  actor_role text not null check (actor_role in ('platform_admin','center_admin','staff','self','system')),
  action text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  object_type text not null check (object_type ~ '^[a-z_]+$'),
  object_id uuid not null,
  center_id uuid,               -- no FK (same reason)
  reason text check (reason is null or char_length(btrim(reason)) between 3 and 200),
  before jsonb,
  after jsonb,
  request_id uuid,
  constraint audit_reason_required check (
    action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset') or reason is not null),
  constraint audit_no_secret_keys check (
    not (coalesce(before,'{}') ?| array['pin','pin_hash','temp_pin','new_pin','current_pin','phone','phone_e164','display_name'])
    and not (coalesce(after,'{}') ?| array['pin','pin_hash','temp_pin','new_pin','current_pin','phone','phone_e164','display_name'])),
  constraint audit_no_phone_or_hash check (
    coalesce(before::text,'') !~ '\+91[6-9][0-9]{9}' and coalesce(after::text,'') !~ '\+91[6-9][0-9]{9}'
    and coalesce(before::text,'') !~ '\$2[aby]\$' and coalesce(after::text,'') !~ '\$2[aby]\$')
);
create unique index audit_events_request_once on public.audit_events (actor_id, request_id) where request_id is not null;
create index audit_events_center_time on public.audit_events (center_id, occurred_at desc);
create index audit_events_object on public.audit_events (object_type, object_id);

-- Blocks UPDATE, DELETE and TRUNCATE for every role, the table owner included.
create function private.audit_events_immutable() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'audit_events is append-only' using errcode = '42501'; end $$;
revoke execute on function private.audit_events_immutable() from public, anon, authenticated;
create trigger audit_events_no_update_delete before update or delete on public.audit_events
  for each row execute function private.audit_events_immutable();
create trigger audit_events_no_truncate before truncate on public.audit_events
  for each statement execute function private.audit_events_immutable();

create table public.idempotency_keys (
  actor_id uuid not null,
  key uuid not null,
  action text not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (actor_id, key)
);

-- RLS on, no policies: no client role reads or writes either table.
alter table public.audit_events enable row level security;
alter table public.idempotency_keys enable row level security;

-- Grants (D-14): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES) whatever the default privileges gave,
-- then grant exactly the spec's set. service_role never gets UPDATE/DELETE/TRUNCATE on audit_events.
revoke all on public.audit_events from anon, authenticated, service_role;
grant select, insert on public.audit_events to service_role;
revoke all on public.idempotency_keys from anon, authenticated, service_role;
grant select, insert, update, delete on public.idempotency_keys to service_role;
-- A-2: hosted default privileges grant client roles sequence USAGE/SELECT/UPDATE; the identity insert runs as
-- the definer owner and needs none.
revoke all on sequence public.audit_events_id_seq from anon, authenticated;
