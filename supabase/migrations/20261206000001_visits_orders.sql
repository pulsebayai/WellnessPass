-- M1 visits + orders + menu (feature 04-checkin-order, schema lock held by 04). Spec: Data model → M1.
-- Part 1 (step A3): the four types + USAGE, menu_items / visits / orders + indexes, RLS on, row trigger
-- functions and triggers, table grants (SELECT only). Part 2 (step A4, appended below): credit_ledger.visit_id,
-- FK, one-debit index, shape, debit rule in credit_ledger_reserved_types, deferred visits_complete. Part 3 (A5):
-- policies, my_visits, ledger_history, view grants.
-- D-38 extended: the three tables are never deleted (RESTRICT FKs + DELETE/TRUNCATE triggers for every role).
-- No sequences (uuid keys; tokens are computed), so A-37 has nothing to revoke.

create type public.menu_item_kind as enum ('tea_flavor', 'tea_temperature', 'shake');
create type public.order_kind as enum ('tea', 'shake');
create type public.order_state as enum ('locked', 'queued', 'preparing', 'served', 'completed', 'cancelled'); -- 04 writes queued/locked only; cancelled for 05
create type public.visit_status as enum ('active', 'completed', 'cancelled');                                  -- 04 writes active only
grant usage on type public.menu_item_kind, public.order_kind, public.order_state, public.visit_status to authenticated, service_role;

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete restrict,
  kind public.menu_item_kind not null,
  code text not null check (char_length(code) between 1 and 40 and code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  label text not null check (char_length(label) between 1 and 40 and label = btrim(label) and label !~ '[[:cntrl:]]'
                             and label !~ '\+91[6-9][0-9]{9}|\$2[aby]\$'),
  sort_order smallint not null default 0 check (sort_order between 0 and 999),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint menu_items_code_per_center unique (center_id, kind, code),
  constraint menu_items_ident unique (id, center_id)
);
create index menu_items_center_kind on public.menu_items (center_id, kind, sort_order);

create table public.visits (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  service_day date not null,                                   -- center-local date at acceptance
  token_no integer not null check (token_no between 1 and 9999),
  status public.visit_status not null default 'active',
  accepted_at timestamptz not null default now(),
  ended_at timestamptz,
  scan_to_submit_ms integer check (scan_to_submit_ms between 0 and 3600000),
  request_id uuid not null,                                    -- the check-in's idempotency key (= audit request_id)
  constraint visits_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict,
  constraint visits_ident unique (id, user_id, center_id),
  constraint visits_membership_ident unique (id, membership_id),
  constraint visits_token_per_day unique (center_id, service_day, token_no),
  constraint visits_end_time check ((status = 'active') = (ended_at is null))
);
create unique index visits_one_active on public.visits (membership_id) where status = 'active';  -- CHK-01
create index visits_user_time on public.visits (user_id, accepted_at desc);
create index visits_center_time on public.visits (center_id, accepted_at desc);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null, user_id uuid not null, center_id uuid not null,
  kind public.order_kind not null,
  state public.order_state not null,
  item_id uuid not null,                  -- tea flavor or shake
  item_code text not null, item_label text not null,
  temperature_id uuid, temperature_code text, temperature_label text,
  surprise boolean not null default false,
  queued_at timestamptz,                  -- tea: acceptance; shake: set when unlocked (05)
  state_changed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint orders_visit_fk foreign key (visit_id, user_id, center_id)
    references public.visits (id, user_id, center_id) on delete restrict,
  constraint orders_item_fk foreign key (item_id, center_id) references public.menu_items (id, center_id) on delete restrict,
  constraint orders_temperature_fk foreign key (temperature_id, center_id) references public.menu_items (id, center_id) on delete restrict,
  constraint orders_one_per_kind unique (visit_id, kind),
  constraint orders_shape check (case kind
    when 'tea' then temperature_id is not null and temperature_code is not null and temperature_label is not null
                    and state in ('queued','preparing','served','completed','cancelled')
    when 'shake' then temperature_id is null and temperature_code is null and temperature_label is null and not surprise
                    and state in ('locked','queued','preparing','served','cancelled') end),
  constraint orders_queued_time check (state = 'locked' or queued_at is not null)
);
create index orders_center_queue on public.orders (center_id, kind, state, queued_at);
create index orders_user on public.orders (user_id);

-- A-1: RLS on before any grant (no policies until A5, so clients read 0 rows meanwhile).
alter table public.menu_items enable row level security;
alter table public.visits enable row level security;
alter table public.orders enable row level security;

-- Trigger functions (spec M1 triggers): plpgsql, security invoker, empty search_path, EXECUTE revoked from
-- public, anon, authenticated. DELETE/TRUNCATE reuse private.history_immutable() (03).

-- Only label, sort_order and is_active may change (08 edits the menu); sets updated_at.
create function private.menu_items_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.center_id, new.kind, new.code, new.created_at)
     is distinct from
     (old.id, old.center_id, old.kind, old.code, old.created_at) then
    raise exception 'menu_items: only label, sort_order and is_active may change' using errcode = '42501';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;
revoke execute on function private.menu_items_before_update() from public, anon, authenticated;

-- Only status and ended_at may change (05 defines the transitions).
create function private.visits_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.membership_id, new.user_id, new.center_id, new.service_day, new.token_no, new.accepted_at,
      new.scan_to_submit_ms, new.request_id)
     is distinct from
     (old.id, old.membership_id, old.user_id, old.center_id, old.service_day, old.token_no, old.accepted_at,
      old.scan_to_submit_ms, old.request_id) then
    raise exception 'visits: only status and ended_at may change' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.visits_before_update() from public, anon, authenticated;

-- Item kinds match the order kind (tea: tea_flavor + tea_temperature; shake: shake) within the order's center;
-- 04 inserts only tea queued / shake locked; timestamps are the server's.
create function private.orders_before_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_item_kind public.menu_item_kind;
  v_temp_kind public.menu_item_kind;
begin
  select mi.kind into v_item_kind from public.menu_items mi where mi.id = new.item_id and mi.center_id = new.center_id;
  if new.temperature_id is not null then
    select mi.kind into v_temp_kind from public.menu_items mi
     where mi.id = new.temperature_id and mi.center_id = new.center_id;
  end if;
  if (new.kind = 'tea' and (v_item_kind is distinct from 'tea_flavor'
                            or (new.temperature_id is not null and v_temp_kind is distinct from 'tea_temperature')))
     or (new.kind = 'shake' and v_item_kind is distinct from 'shake') then
    raise exception 'orders: item kind' using errcode = '23514';
  end if;
  if (new.kind = 'tea' and new.state <> 'queued') or (new.kind = 'shake' and new.state <> 'locked') then
    raise exception 'orders: initial state' using errcode = '23514';
  end if;
  new.created_at := pg_catalog.now();
  new.state_changed_at := pg_catalog.now();
  if new.kind = 'tea' then
    new.queued_at := pg_catalog.now();
  else
    new.queued_at := null;
  end if;
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated;

-- Only state, state_changed_at and queued_at may change (05 defines the transitions).
create function private.orders_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.visit_id, new.user_id, new.center_id, new.kind, new.item_id, new.item_code, new.item_label,
      new.temperature_id, new.temperature_code, new.temperature_label, new.surprise, new.created_at)
     is distinct from
     (old.id, old.visit_id, old.user_id, old.center_id, old.kind, old.item_id, old.item_code, old.item_label,
      old.temperature_id, old.temperature_code, old.temperature_label, old.surprise, old.created_at) then
    raise exception 'orders: only state, state_changed_at and queued_at may change' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.orders_before_update() from public, anon, authenticated;

create trigger menu_items_append_only before delete on public.menu_items
  for each row execute function private.history_immutable();
create trigger menu_items_no_truncate before truncate on public.menu_items
  for each statement execute function private.history_immutable();
create trigger menu_items_before_update before update on public.menu_items
  for each row execute function private.menu_items_before_update();

create trigger visits_append_only before delete on public.visits
  for each row execute function private.history_immutable();
create trigger visits_no_truncate before truncate on public.visits
  for each statement execute function private.history_immutable();
create trigger visits_before_update before update on public.visits
  for each row execute function private.visits_before_update();

create trigger orders_append_only before delete on public.orders
  for each row execute function private.history_immutable();
create trigger orders_no_truncate before truncate on public.orders
  for each statement execute function private.history_immutable();
create trigger orders_before_insert before insert on public.orders
  for each row execute function private.orders_before_insert();
create trigger orders_before_update before update on public.orders
  for each row execute function private.orders_before_update();

-- Grants (D-14): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES) whatever the default privileges gave, then
-- SELECT only. No write grant to anyone: every write runs inside M2 definer functions (owner postgres).
revoke all on public.menu_items from anon, authenticated, service_role;
grant select on public.menu_items to authenticated, service_role;
revoke all on public.visits from anon, authenticated, service_role;
grant select on public.visits to authenticated, service_role;
revoke all on public.orders from anon, authenticated, service_role;
grant select on public.orders to authenticated, service_role;

-- Part 2 (step A4): the first debit path (D-45). Spec: Data model → M1 ledger changes, M1 triggers.
-- credit_ledger (03 table, no row updated): visit_id, FK to the visit of the same membership, one debit per visit,
-- shape (Option B: the four 03 types require visit_id null; the debit rule lives in credit_ledger_reserved_types,
-- so 0017 l.160 / 0019 l.1181 stay valid unedited). Existing rows all have visit_id null and satisfy the new check.
alter table public.credit_ledger add column visit_id uuid;
alter table public.credit_ledger add constraint credit_ledger_visit_fk
  foreign key (visit_id, membership_id) references public.visits (id, membership_id) on delete restrict;
create unique index credit_ledger_one_debit_per_visit on public.credit_ledger (visit_id) where entry_type = 'debit';
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0          -- unchanged: the debit rule lives in the trigger (Option B below)
  when 'refund' then quantity > 0 end);   -- 05 defines refund

-- create or replace: the trigger credit_ledger_reserved_types is unchanged and still fires after
-- credit_ledger_before_insert by name (N1), so the 03 lock / void / non-negative rules run first.
-- refund stays reserved (05). A debit is allowed only for quantity −1 naming an active visit of the same
-- membership inserted in this transaction (accepted_at = now(), the transaction start), with the membership active
-- and its center active; anything else keeps the 03 error text (0017 l.160).
create or replace function private.credit_ledger_reserved_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.entry_type = 'refund' then
    raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
  end if;
  if new.entry_type = 'debit' then
    if new.visit_id is null
       or new.quantity <> -1
       or not exists (
         select 1
           from public.visits v
           join public.center_memberships m on m.id = v.membership_id
           join public.centers c on c.id = v.center_id
          where v.id = new.visit_id
            and v.membership_id = new.membership_id
            and v.status = 'active'
            and v.accepted_at = pg_catalog.now()
            and m.status = 'active'
            and c.is_active) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated;

-- AC-6 / AC-2 backstop, checked at commit: every visit carries exactly one tea order, one shake order and one
-- −1 debit of its own membership (07 guest visits will amend).
create function private.visits_check_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'tea') <> 1
     or (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'shake') <> 1
     or (select count(*) from public.credit_ledger e
          where e.visit_id = new.id and e.entry_type = 'debit' and e.quantity = -1
            and e.membership_id = new.membership_id) <> 1 then
    raise exception 'visits: a visit needs one tea, one shake and one debit' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.visits_check_complete() from public, anon, authenticated;

create constraint trigger visits_complete after insert on public.visits
  deferrable initially deferred
  for each row execute function private.visits_check_complete();

-- Part 3 (step A5): select policies + member views. Spec: Data model → M1 RLS, policies, views; M1 grants.
-- Member-only reads in 04 (D-49, R-4): no staff/admin branch (my_center_ids / is_platform_admin → 05), no write
-- policy, no new private helper (D-24 set unchanged). Member own-row template (architecture.md; D-34 via the helpers;
-- D-40: my_member_center_ids() lists active centers only).
create policy menu_items_select on public.menu_items
  for select to authenticated
  using (is_active and center_id in (select private.my_member_center_ids()));
create policy visits_select on public.visits
  for select to authenticated
  using (user_id = (select auth.uid()) and not (select private.pin_change_pending())
         and center_id in (select private.my_member_center_ids()));
create policy orders_select on public.orders
  for select to authenticated
  using (user_id = (select auth.uid()) and not (select private.pin_change_pending())
         and center_id in (select private.my_member_center_ids()));

-- Views: security_invoker, so the base tables' RLS applies to the caller.
create view public.my_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, c.name as center_name, v.token_no, v.service_day, v.status, v.accepted_at,
       t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       s.state as shake_state, s.item_label as shake_label
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.user_id = (select auth.uid());

-- I-7: create or replace resets reloptions unless restated, so security_invoker is restated here. The 03 columns
-- stay unchanged and in order; two appended. visits RLS applies: an unreadable visit (staff/admin readers) → null.
create or replace view public.ledger_history with (security_invoker = true) as
select e.id, e.membership_id, e.user_id, e.center_id, e.entry_type, e.quantity, e.order_ref, e.voids_entry_id,
       v.id as voided_by_entry_id, v.created_at as voided_at, e.created_at,
       e.visit_id, vi.token_no as visit_token_no
  from public.credit_ledger e
  left join public.credit_ledger v on v.voids_entry_id = e.id
  left join public.visits vi on vi.id = e.visit_id;

-- View grants (D-14): revoke all, then SELECT only; ledger_history re-stated.
revoke all on public.my_visits from anon, authenticated, service_role;
grant select on public.my_visits to authenticated, service_role;
revoke all on public.ledger_history from anon, authenticated, service_role;
grant select on public.ledger_history to authenticated, service_role;
