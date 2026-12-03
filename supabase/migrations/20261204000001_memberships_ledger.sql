-- M1 memberships + credit ledger (feature 03-members-wallet, schema lock held by 03). Spec: Data model → M1.
-- Part 1 (step A3): types, profiles_id_phone_key, the five tables + indexes, RLS on, trigger functions and
-- triggers (names pinned, N2), table grants. Part 2 (step A4, appended below): helpers, policies, views, view
-- grants, audit constraint.
-- D-35: balance = SUM(credit_ledger.quantity) per membership, never stored. D-36: reasons/actors only in the
-- admin-only credit_ledger_notes / membership_status_changes. D-37: per-membership name + phone copy.
-- D-38: memberships and wallet history are never deleted (RESTRICT FKs + DELETE/TRUNCATE triggers).
-- No sequences (uuid keys), so A-37 has nothing to revoke.

create type public.membership_status as enum ('active', 'paused');
create type public.ledger_entry_type as enum
  ('grant', 'grant_void', 'opening_balance', 'opening_balance_void', 'debit', 'refund');  -- debit/refund: 04/05
grant usage on type public.membership_status, public.ledger_entry_type to authenticated, service_role;

-- O-1: the membership carries its own name and a copy of the phone, kept in step by the composite FK.
alter table public.profiles add constraint profiles_id_phone_key unique (id, phone_e164);

create table public.center_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  center_id uuid not null references public.centers (id) on delete restrict,
  phone_e164 text not null,
  display_name text not null check (char_length(btrim(display_name)) between 2 and 80 and display_name = btrim(display_name)),
  status public.membership_status not null default 'active',
  status_changed_at timestamptz,
  consent_confirmed_at timestamptz not null,
  consent_confirmed_by uuid not null,                 -- actor; no FK (history outlives accounts, as audit)
  consent_actor_role text not null check (consent_actor_role in ('platform_admin','center_admin','system')),
  consent_notice_version text not null check (consent_notice_version ~ '^[a-z0-9][a-z0-9.-]{0,31}$'),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint center_memberships_one_per_center unique (user_id, center_id),
  constraint center_memberships_ident unique (id, user_id, center_id),
  constraint center_memberships_profile_fk foreign key (user_id, phone_e164)
    references public.profiles (id, phone_e164) on delete restrict on update cascade,
  constraint center_memberships_status_time check (status = 'active' or status_changed_at is not null)
);
create index center_memberships_center_name on public.center_memberships (center_id, display_name, id);
create index center_memberships_user on public.center_memberships (user_id);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  source text not null default 'external' check (source = 'external'),
  order_ref text not null check (char_length(order_ref) between 1 and 64 and order_ref = btrim(order_ref)
                                 and order_ref !~ '[[:cntrl:]]'),
  order_ref_key text generated always as (lower(order_ref)) stored,
  credits integer not null check (credits between 1 and 100),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  voided_at timestamptz, voided_by uuid,
  constraint subscriptions_void_pair check ((voided_at is null) = (voided_by is null)),
  constraint subscriptions_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict
);
create unique index subscriptions_order_live on public.subscriptions (center_id, order_ref_key) where voided_at is null;
create index subscriptions_membership on public.subscriptions (membership_id);
create index subscriptions_center on public.subscriptions (center_id);

create table public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  entry_type public.ledger_entry_type not null,
  quantity integer not null check (quantity <> 0),
  subscription_id uuid references public.subscriptions (id) on delete restrict,
  voids_entry_id uuid references public.credit_ledger (id) on delete restrict,
  order_ref text,                                       -- copy of the subscription's order ID on grant rows only
  created_at timestamptz not null default now(),
  constraint credit_ledger_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict,
  constraint credit_ledger_ident unique (id, user_id, center_id),
  constraint credit_ledger_shape check (case entry_type
    when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null
    when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null
    when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null
    when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null
    when 'debit' then quantity < 0
    when 'refund' then quantity > 0 end)
);
-- A void happens once: enforced here (23505), not in the trigger.
create unique index credit_ledger_void_once on public.credit_ledger (voids_entry_id) where voids_entry_id is not null;
create unique index credit_ledger_one_grant_per_subscription on public.credit_ledger (subscription_id) where entry_type = 'grant';
create index credit_ledger_membership_time on public.credit_ledger (membership_id, created_at desc, id desc) include (quantity);
create index credit_ledger_center_time on public.credit_ledger (center_id, created_at desc);
create index credit_ledger_user on public.credit_ledger (user_id);

-- Admin-only context of each entry (D-36): members read the ledger, never this.
create table public.credit_ledger_notes (
  entry_id uuid primary key,
  user_id uuid not null, center_id uuid not null,
  reason text check (reason is null or char_length(btrim(reason)) between 3 and 200),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('platform_admin','center_admin','staff','system')),
  request_id uuid,
  constraint credit_ledger_notes_entry_fk foreign key (entry_id, user_id, center_id)
    references public.credit_ledger (id, user_id, center_id) on delete restrict
);
create index credit_ledger_notes_center on public.credit_ledger_notes (center_id);

create table public.membership_status_changes (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  status public.membership_status not null,
  reason text not null check (char_length(btrim(reason)) between 3 and 200),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('platform_admin','center_admin')),
  created_at timestamptz not null default now(),
  request_id uuid,
  constraint membership_status_changes_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict
);
create index membership_status_changes_membership on public.membership_status_changes (membership_id, created_at desc);
create index membership_status_changes_center on public.membership_status_changes (center_id);

-- A-1: RLS on before any grant (no policies until A4, so clients read 0 rows meanwhile).
alter table public.center_memberships enable row level security;
alter table public.subscriptions enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.credit_ledger_notes enable row level security;
alter table public.membership_status_changes enable row level security;

-- Trigger functions (spec M1 triggers): plpgsql (VOLATILE default, so a later row of one INSERT sees the
-- earlier rows), security invoker, empty search_path, EXECUTE revoked from public, anon, authenticated.

-- D-38: DELETE and TRUNCATE on all five tables, UPDATE on the three history tables, for every role incl. the owner.
create function private.history_immutable() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end;
$$;
revoke execute on function private.history_immutable() from public, anon, authenticated;

-- Only name and status (with status_changed_at) may change; phone_e164 only to the profile's current phone
-- (the ON UPDATE CASCADE of center_memberships_profile_fk). Sets updated_at.
create function private.center_memberships_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.user_id, new.center_id, new.created_at, new.created_by, new.consent_confirmed_at,
      new.consent_confirmed_by, new.consent_actor_role, new.consent_notice_version)
     is distinct from
     (old.id, old.user_id, old.center_id, old.created_at, old.created_by, old.consent_confirmed_at,
      old.consent_confirmed_by, old.consent_actor_role, old.consent_notice_version) then
    raise exception 'center_memberships: only name, status and phone (cascade) may change' using errcode = '42501';
  end if;
  if new.phone_e164 is distinct from old.phone_e164
     and new.phone_e164 is distinct from (select p.phone_e164 from public.profiles p where p.id = new.user_id) then
    raise exception 'center_memberships: only name, status and phone (cascade) may change' using errcode = '42501';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;
revoke execute on function private.center_memberships_before_update() from public, anon, authenticated;

-- Only voided_at / voided_by may change, and only from null to a value.
create function private.subscriptions_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.membership_id, new.user_id, new.center_id, new.source, new.order_ref, new.credits,
      new.created_at, new.created_by)
     is distinct from
     (old.id, old.membership_id, old.user_id, old.center_id, old.source, old.order_ref, old.credits,
      old.created_at, old.created_by) then
    raise exception 'subscriptions: only voided_at and voided_by may change' using errcode = '42501';
  end if;
  if (new.voided_at, new.voided_by) is distinct from (old.voided_at, old.voided_by)
     and (old.voided_at is not null or old.voided_by is not null or new.voided_at is null or new.voided_by is null) then
    raise exception 'subscriptions: voided_at and voided_by may change only from null to a value' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.subscriptions_before_update() from public, anon, authenticated;

-- debit/refund are reserved for 04/05 (which drop this trigger). Separate from the balance rules.
create function private.credit_ledger_reserved_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.entry_type in ('debit', 'refund') then
    raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated;

-- D-35 backstop for every insert, whoever writes it: membership row lock, whole-entry voids of the matching
-- type and membership (once = unique index credit_ledger_void_once), one live opening balance, balance >= 0.
create function private.credit_ledger_before_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_ref_membership uuid;
  v_ref_type public.ledger_entry_type;
  v_ref_quantity integer;
  v_balance bigint;
begin
  -- (1) lock order: membership first (idempotency key → membership → subscription)
  perform 1 from public.center_memberships m where m.id = new.membership_id for update;

  -- (2) voids
  if new.entry_type in ('grant_void', 'opening_balance_void') then
    select e.membership_id, e.entry_type, e.quantity into v_ref_membership, v_ref_type, v_ref_quantity
      from public.credit_ledger e where e.id = new.voids_entry_id;
    if not found
       or v_ref_membership is distinct from new.membership_id
       or (new.entry_type = 'grant_void' and v_ref_type <> 'grant')
       or (new.entry_type = 'opening_balance_void' and v_ref_type <> 'opening_balance')
       or new.quantity <> -v_ref_quantity then
      raise exception 'credit_ledger: invalid void' using errcode = '23514';
    end if;
  end if;

  -- (3) one live opening balance per membership
  if new.entry_type = 'opening_balance' and exists (
       select 1 from public.credit_ledger o
        where o.membership_id = new.membership_id and o.entry_type = 'opening_balance'
          and not exists (select 1 from public.credit_ledger v where v.voids_entry_id = o.id)) then
    raise exception 'credit_ledger: opening_balance_exists' using errcode = '23505';
  end if;

  -- (4) balance never below 0
  select coalesce(sum(e.quantity), 0) into v_balance from public.credit_ledger e where e.membership_id = new.membership_id;
  if v_balance + new.quantity < 0 then
    raise exception 'credit_ledger: would_go_negative' using errcode = '23514';
  end if;

  -- (5)
  new.created_at := pg_catalog.now();
  return new;
end;
$$;
revoke execute on function private.credit_ledger_before_insert() from public, anon, authenticated;

-- Triggers (names pinned, N2). Same-event BEFORE INSERT triggers fire in name order:
-- credit_ledger_before_insert runs before credit_ledger_reserved_types (N1).
create trigger center_memberships_append_only before delete on public.center_memberships
  for each row execute function private.history_immutable();
create trigger center_memberships_no_truncate before truncate on public.center_memberships
  for each statement execute function private.history_immutable();
create trigger center_memberships_before_update before update on public.center_memberships
  for each row execute function private.center_memberships_before_update();

create trigger subscriptions_append_only before delete on public.subscriptions
  for each row execute function private.history_immutable();
create trigger subscriptions_no_truncate before truncate on public.subscriptions
  for each statement execute function private.history_immutable();
create trigger subscriptions_before_update before update on public.subscriptions
  for each row execute function private.subscriptions_before_update();

create trigger credit_ledger_append_only before update or delete on public.credit_ledger
  for each row execute function private.history_immutable();
create trigger credit_ledger_no_truncate before truncate on public.credit_ledger
  for each statement execute function private.history_immutable();
create trigger credit_ledger_before_insert before insert on public.credit_ledger
  for each row execute function private.credit_ledger_before_insert();
create trigger credit_ledger_reserved_types before insert on public.credit_ledger
  for each row execute function private.credit_ledger_reserved_types();

create trigger credit_ledger_notes_append_only before update or delete on public.credit_ledger_notes
  for each row execute function private.history_immutable();
create trigger credit_ledger_notes_no_truncate before truncate on public.credit_ledger_notes
  for each statement execute function private.history_immutable();

create trigger membership_status_changes_append_only before update or delete on public.membership_status_changes
  for each row execute function private.history_immutable();
create trigger membership_status_changes_no_truncate before truncate on public.membership_status_changes
  for each statement execute function private.history_immutable();

-- Grants (D-14): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES) whatever the default privileges gave, then
-- SELECT only. No write grant to anyone: every write runs inside M2 definer functions (owner postgres).
revoke all on public.center_memberships from anon, authenticated, service_role;
grant select on public.center_memberships to authenticated, service_role;
revoke all on public.subscriptions from anon, authenticated, service_role;
grant select on public.subscriptions to authenticated, service_role;
revoke all on public.credit_ledger from anon, authenticated, service_role;
grant select on public.credit_ledger to authenticated, service_role;
revoke all on public.credit_ledger_notes from anon, authenticated, service_role;
grant select on public.credit_ledger_notes to authenticated, service_role;
revoke all on public.membership_status_changes from anon, authenticated, service_role;
grant select on public.membership_status_changes to authenticated, service_role;
