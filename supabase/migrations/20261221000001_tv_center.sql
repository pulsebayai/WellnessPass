-- 09-M1 TV center name (09 spec "Data model changes"; intent O-4 (a), owner 21 Dec 2026; D-60 amended).
-- The TV's own browser calls public.tv_center(text) as anon through PostgREST with the public key, like tv_board and
-- tv_settings (06-M1). Returns the name of an ACTIVE center with that slug, else null (unknown, inactive, malformed or
-- null slug). Reads centers.name/slug/is_active only. Accepted (owner, 21 Dec): slug -> active center name is readable
-- by anyone with the public key (existence oracle; slugs are printed on posters, names are business names).
-- anon EXECUTE afterwards on exactly {tv_board(text), tv_center(text), tv_settings()} (pgTAP 0009, 0055).
-- tv_board and tv_settings are not touched (0050 pins their md5, attributes and EXECUTE).
-- No table, column, index, policy, sequence (A-37: nothing to revoke) or data change.

create function public.tv_center(p_center_slug text)
returns text
language sql stable security definer set search_path = '' as $$
  select c.name from public.centers c where c.slug = p_center_slug and c.is_active
$$;
-- Hosted default privileges grant EXECUTE on new public functions to anon and authenticated (D-14): revoke first.
revoke execute on function public.tv_center(text) from public, anon, authenticated;
grant execute on function public.tv_center(text) to anon, service_role;
