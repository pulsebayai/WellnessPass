-- 08-B M 1701 admin menu configuration (feature 08-ops-config, schema lock 08 lent to 08-B). Spec 08-B: Data model
-- changes → M 1701 §1–§7; D-66. Written in two builder passes (plan-08b P-B1, F-2): part 1 (step B2) = §1–§2 and
-- their grants; part 2 (step B3) is appended below, in spec order, without changing a line of part 1. Never applied
-- to a hosted environment before merge (plan-08b F-1).
-- No table, column, type, index, policy, view, sequence (A-37) or table grant changes; no row is written.

-- §1 private.menu_label: the menu_items.label CHECK (M 0610) as a normaliser. Trims the JS trim() set (the literal of
-- M 1202 l.188, byte for byte) and returns the label, or null when it breaks any rule of the CHECK, so a non-null
-- result never raises 23514. Security invoker, IMMUTABLE (R-T1, R-T2).
create function private.menu_label(p_label text) returns text
language sql immutable set search_path = '' as $$
  select l from (select pg_catalog.btrim(p_label, E' \t\n\r\u000B\u000C                 　﻿') as l) s
   where l is not null and pg_catalog.char_length(l) between 1 and 40
     and l !~ '[[:cntrl:]]' and l !~ '\+91[6-9][0-9]{9}|\$2[aby]\$'
$$;

-- §2 private.menu_center_check: center authZ for the menu functions. Gate center_admin → 'ok' only at a center among
-- user_center_ids(actor, '{center_admin}') (non-revoked role, active center, no pending PIN), else 'forbidden' (no
-- oracle); gate platform_admin → 'ok' / 'center_inactive' / 'not_found'; any other gate → 'forbidden'. Security
-- invoker, STABLE; runs as the calling definer's owner (R-T1, R-T2). Array form per "Top-level center filters".
create function private.menu_center_check(p_actor uuid, p_gate text, p_center_id uuid) returns text
language sql stable set search_path = '' as $$
  select case p_gate
    when 'center_admin' then
      case when p_center_id = any (array(select private.user_center_ids(p_actor, '{center_admin}'))) then 'ok'
           else 'forbidden' end
    when 'platform_admin' then
      coalesce((select case when c.is_active then 'ok' else 'center_inactive' end
                  from public.centers c where c.id = p_center_id), 'not_found')
    else 'forbidden' end
$$;

-- §7 grants for §1–§2 (the private.actor_gate pattern, M 0103): service_role only; no D-24 helper is added.
revoke execute on function private.menu_label(text) from public, anon, authenticated;
grant execute on function private.menu_label(text) to service_role;
revoke execute on function private.menu_center_check(uuid, text, uuid) from public, anon, authenticated;
grant execute on function private.menu_center_check(uuid, text, uuid) to service_role;
