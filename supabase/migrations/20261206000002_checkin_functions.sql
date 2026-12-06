-- M2 check-in functions (feature 04-checkin-order, schema lock held by 04). Spec: Data model → M2 functions.
-- Part 1 (step A6): private.service_day, public.ops_upsert_menu_item. Part 2 (step A7, appended below):
-- public.member_check_in.
-- Every function: SECURITY DEFINER (owner postgres), search_path '', qualified names; EXECUTE revoked from
-- public, anon, authenticated and granted to service_role only (AC-14). No sequences (A-37: nothing to revoke).

-- private.service_day: center-local date of an instant (N-1: language sql, stable). Used by member_check_in for
-- the token day; service_role only, so the private authenticated EXECUTE set (D-24) is unchanged.
create function private.service_day(p_timezone text, p_at timestamptz)
returns date
language sql stable security definer set search_path = '' as $$
  select (p_at at time zone p_timezone)::date
$$;

revoke execute on function private.service_day(text, timestamptz) from public, anon, authenticated;
grant execute on function private.service_day(text, timestamptz) to service_role;

-- public.ops_upsert_menu_item: tooling only (fixture/volume seeds, scripts/seed-center-menu.ts; 08 adds audited
-- admin functions). Upsert on (center_id, kind, code); label/code/sort_order checks are the menu_items
-- constraints (violations raise 23514). No audit, ledger, visit or order row (menu config).
create function public.ops_upsert_menu_item(p_center_id uuid, p_kind public.menu_item_kind, p_code text,
                                            p_label text, p_sort_order integer, p_is_active boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
  values (p_center_id, p_kind, p_code, p_label, p_sort_order, p_is_active)
  on conflict (center_id, kind, code) do update
    set label = excluded.label, sort_order = excluded.sort_order, is_active = excluded.is_active
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)
  to service_role;
