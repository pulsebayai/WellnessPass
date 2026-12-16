# Spec 08-B: Audited menu and flavour configuration
Intent: ./intent.md (approved, owner 16 Dec 2026 ~12:00 IST; 08-B scope fixed by **O-5**) · Status: **approved (owner default under the standing instruction 16 Dec, after reconciliation)** · Date: 2026-12-16 (reconciled 16 Dec ~19:30 IST; test flags answered 16 Dec, see "Architect rulings on the Test strategy flags")
Drafted by sdlc-architect (technical sections). UX: designer, [`ux-08b.md`](./ux-08b.md), merged below (names reconciled to this spec). Owner decisions: see "Decisions (owner 16 Dec)". Test strategy: tester, 16 Dec (flags T-B1..T-B11 answered in "Architect rulings on the Test strategy flags").
Branch: `feat/08-ops-config-b` from `feat/08-ops-config` e971c6e; main with 08-A (#122, 5893c09) merged in at 4785c04.
Locks: **schema lock = 08 (for 08-B)** (roadmap.md l.2, lent 16 Dec). The architecture lock is free; **08-B takes it** for the D-66 changes listed under "Proposed architecture changes" (recorded in the plan.md handoff; the orchestrator applies the roadmap lock line on main). Nothing in architecture.md is edited by this draft; the changes are applied after the owner spec gate.
Evidence tags: [Certain] (file:line, read on `feat/08-ops-config-b` at e971c6e) · [Likely] · [Uncertain]. Migration short names as 07/08-A: "M 0610" = `20261206000001_visits_orders.sql`, "M 0612" = `20261206000002_checkin_functions.sql`, "M 1001" = `20261210000001_queue_states.sql`, "M 1002" = `20261210000002_queue_functions.sql`, "M 1202" = `20261212000002_credit_adjustment.sql`, "M 1502" = `20261215000002_guest_functions.sql`, "M 0101" = `20261201000001_centers_roles.sql`, "M 0102" = `20261201000002_audit_idempotency.sql`, "M 0103" = `20261201000003_admin_functions.sql`. "web" = `apps/web/`. "fn" = `supabase/functions/`.

## Conflicts with the intent or architecture (read first)
- **None blocking.** Facts that shape the design:
  1. **The table is already built for this.** `menu_items` has `label` 1–40 chars, trimmed, no control characters, no phone or bcrypt pattern; `sort_order` 0–999; `is_active`; `(center_id, kind, code)` unique [Certain: M 0610 l.15–29]. A trigger lets only `label`, `sort_order` and `is_active` change and sets `updated_at` [Certain: M 0610 l.87–100]. DELETE and TRUNCATE are blocked for every role [Certain: M 0610 l.167–170]. Clients hold SELECT only [Certain: M 0610 l.192–193]. **08-B adds no column, index, policy or grant to the table.**
  2. **Reads already cover both roles.** `menu_items_select` lets members read *active* items of their member centers, staff/center admins read every item of their centers, and platform admins read all [Certain: M 1001 l.304–309]. The console list (inactive included) needs no new policy.
  3. **Snapshots already hold (D-46).** Orders copy `item_code`, `item_label`, `temperature_code`, `temperature_label` at acceptance, and `orders_before_update` refuses any change to them [Certain: M 0610 l.53–58, l.146–160]. Both writers read the label inside their own transaction [Certain: M 1002 l.831–848 (`member_check_in`); M 1502 l.86–97 (`queue_create_guest_visit`)]. `staff_queue`, `my_visits` and `console_audit_events` show order labels, never `menu_items.label`. `tv_board` shows no labels.
  4. **`ops_upsert_menu_item` stays.** It is service-role tooling with no audit row [Certain: M 0612 l.18–42]. Seeds (`seed-fixtures.ts`, `seed-volume.ts`, `seed-center-menu.ts`) and many tests call it, and pgTAP 0028 pins its grants. "Replacing it for admins" means admins get their own audited path; the tool is not removed or changed (Q-8).
  5. **New error codes cannot reach the web without a choice.** `consoleAdmin()` turns any code not in `@wp/domain` `ERROR_CODES` into `error` [Certain: web/lib/supabase-server.ts l.154, l.182; packages/domain/src/errorCopy.ts l.6–58]. Adding codes to `ERROR_CODES` changes `packages/**` (cold Android E2E build) and the exact list in `errorCopy.test.ts` l.109. This spec keeps to existing codes where they fit and has two web-local codes (Q-1).
  6. **A nav entry changes 08-A's own exact-list tests.** `lib/console-nav.test.ts` l.128–129 (`CA_LABELS`, `PA_LABELS`, 08-A A13) pin the full label lists, read by the cases at l.141, l.151 and l.158. **Resolved (owner 16 Dec, DB1):** the nav item is "Drinks menu" and the owner approved changing exactly those two constants.
  7. **Row locks must not block check-ins.** Every order insert takes `FOR KEY SHARE` on its menu rows through `orders_item_fk` / `orders_temperature_fk` [Certain: M 0610 l.66–67; Postgres FK semantics]. A plain UPDATE of `label`, `sort_order` or `is_active` takes `FOR NO KEY UPDATE` (no unique index covers those columns), which does not conflict with `FOR KEY SHARE`. `SELECT … FOR UPDATE` **would** conflict. So every row lock in 08-B is `FOR NO KEY UPDATE` (Data model, "Lock order").

## User stories & acceptance criteria (08-B)
Personas: CA@A (center admin of active center A), CA@B, PA (platform admin with no center role), S@A (staff of A), M@A (member of A), X (inactive center). "Item" = a `menu_items` row. "Kind" = `tea_flavor` | `tea_temperature` | `shake`. Every write goes through `console-admin` → one definer function (D-22) and names its center explicitly (D-30).

**Stories**
- As a center admin, I add, rename, reorder, deactivate and reactivate my center's tea flavours, tea temperatures and shakes, so the menu on members' and staff phones matches what the counter can make, without asking the owner to run a script.
- As a platform admin, I do the same for any active center (setting up a new center, helping a center admin).
- As an admin reading the audit log, I see who changed which menu item, when, and from what to what.

**Acceptance criteria**
- **AC-B1 Add.** Given CA@A, when they add a label of kind K at A, then one new active item exists at A with that label (trimmed), `sort_order` = current max of A/K + 1 (0 when none), a server-generated `code` (API §3), and exactly one `menu.item_added` audit row. The answer is 200 `{ok:true, itemId, kind, code, label, sortOrder, isActive:true}`.
- **AC-B2 Rename.** Given an item of A, when CA@A renames it, sending the label the page showed as `expectedLabel`, then only `label` (and `updated_at`) change, `code`, `kind`, `sort_order` and `is_active` stay, and exactly one `menu.item_renamed` audit row records the old and the new label. Renaming to the identical (trimmed) label answers 409 `no_change` and writes nothing (checked first, so a retry after a lost answer reads as done). If the stored label differs from `expectedLabel` (another admin renamed it), the answer is 409 `state_changed` and nothing is written. A change of letter case alone is a rename.
- **AC-B3 Deactivate / reactivate.** Deactivating an active item sets `is_active = false`; reactivating an inactive item sets it `true`. Each writes exactly one `menu.item_deactivated` / `menu.item_reactivated` row. Repeating the same state answers 409 `no_change` and writes nothing (the requested state is the expected-value check for these two actions). Deactivation keeps `sort_order`; **reactivation sets `sort_order` = current max of A/K + 1, so a reactivated item goes to the end of the list** (owner 16 Dec, DB7).
- **AC-B4 Last active item.** Deactivating the only active item of a kind at a center answers 409 `last_active_item` (Q-2 (a)) and writes nothing. (Every check-in and guest visit needs one active flavour, temperature and shake: M 1002 l.831–848.)
- **AC-B5 Reorder.** Given the full list of A/K item ids (active and inactive) in a new order (`itemIds`) and the full list as the page last read it (`expectedItemIds`, ordered by `sort_order, id`), the function sets `sort_order` = position − 1 (0-based) and writes exactly one `menu.reordered` audit row with the old and the new order. The console sends **one Move up / Move down press as one `menu.reorder` call** carrying the new full order (owner 16 Dec, DB2): one press = one save = one audit row. Checks under the lock, in order: the identical order with `sort_order` already 0…n−1 → 409 `no_change`; `itemIds` not exactly the set of A/K items (one added, one missing, one of another kind or center) → 409 `state_changed`; current order (by `sort_order, id`) ≠ `expectedItemIds` (another admin moved, added, or reactivated) → 409 `state_changed`. A refusal writes nothing.
- **AC-B6 Duplicates.** Adding or renaming to a label that equals, case-insensitively after trimming (ASCII case fold only, R-T5: `A`–`Z` = `a`–`z`; other letters compare exactly, so "Café" and "CAFÉ" are two labels), the label of another item of the same center and kind, active or inactive, answers 409 `name_taken` with that item's `itemId` and writes nothing (Q-3 (a)). The same label in another kind or another center is allowed.
- **AC-B7 Label rules.** A label that is empty after trimming, longer than 40 characters (code points), contains a control character, or matches the phone or bcrypt pattern of the table CHECK answers 400 `invalid_name` and writes nothing. The web refuses the same input before any call.
- **AC-B8 Cap.** A center holds at most 50 items per kind, inactive included (Q-6 (a)). The 51st add answers 409 `menu_full` and writes nothing.
- **AC-B9 Who.** CA@A may write at A only. CA@A naming B answers 403 `forbidden` (the same answer as an unknown center, so it reveals nothing about B). S@A and M@A answer 403 `forbidden`. PA may write at any active center. PA naming an inactive center answers 409 `center_inactive` (Q-5 (a)); an unknown center answers 404 `not_found`. A pending PIN change answers 403 `pin_change_required`. An item id that is not at the named center answers 404 `not_found` (after the center check, so CA@A cannot probe B's items).
- **AC-B10 Center deactivated meanwhile.** If the center is deactivated after the request passed its checks, the function answers 409 `center_inactive` under the center lock and writes nothing.
- **AC-B11 Audit shape.** Every effective change writes exactly one audit row with `actor_id`, `actor_role` (`center_admin` | `platform_admin`), `center_id`, `object_type`/`object_id`, `before`/`after` as in Data model "Audit rows", `request_id` = the idempotency key, and no reason. A refusal, a `no_change` and a replay write no audit row. No row holds a person's name, phone, PIN or hash (D-23; the audit CHECKs hold).
- **AC-B12 Idempotency.** The same key with the same body returns the stored answer and writes nothing more. The same key with a different body answers 409 `idempotency_conflict`.
- **AC-B13 Snapshots (D-46).** After a rename or a deactivation, every existing order keeps its `item_label`/`temperature_label`; `staff_queue`, `my_visits` and the audit log show the old label for those orders; `tv_board` output is unchanged. An order accepted after a rename carries the new label.
- **AC-B14 Phones see the change on their next menu read.** After a deactivation, the member and staff menu read (`menu_items?center_id=eq.A&is_active=eq.true`) no longer returns the item, and a check-in or guest visit naming it answers `menu_item_unavailable` (existing code). After a reorder, the read returns items in the new order. No app change, no EAS update, no APK build.
- **AC-B15 Console list.** Given CA@A on `/console/menu` (page and nav item "Drinks menu", after Settings and before "Credits · soon", both admin roles, disabled "Create a center first" without an active center; owner 16 Dec, DB1), the page lists every item of A grouped by kind in `sort_order, id` order, inactive items included and marked, from one read under RLS. CA@A never sees B's items. PA sees the items of the center they picked.
- **AC-B16 Never deleted.** No 08-B path deletes an item; the existing DELETE/TRUNCATE triggers stay (pgTAP pins).
- **AC-B17 Grants.** The four new public functions are SECURITY DEFINER, `search_path ''`, EXECUTE for `service_role` only (none for `public`, `anon`, `authenticated`). The two private helpers are SQL functions, **SECURITY INVOKER** (they run inside the definer functions, so as the function owner), `search_path ''`, `menu_label` IMMUTABLE and `menu_center_check` STABLE, EXECUTE for `service_role` only (none for `public`, `anon`, `authenticated`) (R-T1, R-T2). anon's definer set stays exactly `{tv_board(text), tv_settings()}`; authenticated's private EXECUTE set is unchanged.
- **AC-B18 Audit log shows menu rows (Q-7 (a), owner 16 Dec DB8).** `/console/audit` lists the five `menu.*` actions with readable names (`ux-08b.md` §6) under a new category "Menu" with its own filter option, with details from allow-listed keys only, labels through `maskReasonPhones`, never `code` or ids.

## Functional requirements
- **FR-1** Four console-admin actions on the menu: `menu.add`, `menu.rename`, `menu.deactivate` / `menu.reactivate`, `menu.reorder` (API §1). Each calls exactly one service-role definer function that does authZ, validation, the mutation, exactly one audit row and idempotency in one transaction (D-22).
- **FR-2** Center admins of the center (active) and platform admins (any active center). Staff and members never (O-5).
- **FR-3** All three kinds. One active item per kind at least (AC-B4). At most 50 items per kind (AC-B8).
- **FR-4** Items are never deleted. Rename keeps the item's identity (id, code) and changes only the label for future orders.
- **FR-5** Order labels are snapshots (D-46); no reader of `orders` changes.
- **FR-6** Web: one read per page render (RLS), four server actions with explicit `centerId` (D-30), label validated before any call, one idempotency key per dialog open, reused on retry (D-48 pattern).
- **FR-7** Audit log copy for the five actions and a "Menu" category (Q-7 (a)).
- **FR-8** `ops_upsert_menu_item` and the seed scripts stay unchanged (Q-8 (a)).

## UX flows & screens
Authoritative UX section (designer, 16 Dec; names reconciled to this spec, owner 16 Dec): **[`ux-08b.md`](./ux-08b.md)** — §0 rules (words "Drinks menu", "Tea flavors / Tea temperatures / Shakes", "Deactivate / Reactivate"; one write in flight per page; D-48 keys; refuse with current values = `state_changed`), §1 entry point (nav item "Drinks menu" → `/console/menu` after Settings, before "Credits · soon", both admin roles, disabled "Create a center first"), §2 the page (layout, not-orderable notice, active `<ol>` with Move up / Move down / Rename / Deactivate, inactive list with Rename / Reactivate, states, reorder by buttons with focus re-set and a polite announcement), §3 dialogs (Add, Rename, Deactivate confirm; Reactivate without a dialog, goes to the end) and the result table per code, §4 effect on Android (none in code), §5 components (`MenuEditor`, `MenuItemDialog`, `DeactivateMenuItemDialog`, `lib/menu-copy.ts`), §6 audit labels, §7 copy deck, §8 UX-AC-B1..B19, §9 owner decisions (now in "Decisions (owner 16 Dec)"), §10 notes answered in "Answers to the UX draft".

## Non-functional requirements
- **NFR-1 Never block the counter.** No 08-B statement takes a lock that a check-in, a guest visit or a queue action waits on, except the center row `FOR SHARE` (compatible with theirs) [Likely: Postgres lock matrix; pinned by the functions concurrency case in Test strategy]. Menu writes serialise among themselves per center and kind (advisory class 8).
- **NFR-2 Latency.** One `console-admin` call, one SQL function, ≤ 3 small statements over ≤ 50 rows. No timing gate is added (menu writes are rare admin actions; T6 already times the `console-admin` path). [Likely]
- **NFR-3 Rate limit.** The existing 120 calls / 60 s per actor (`console-admin`) applies.
- **NFR-4 Payload.** `menu.reorder` carries ≤ 2 × 50 UUIDs (`itemIds` + `expectedItemIds`, ≈ 4 KB). Labels ≤ 40 code points.
- **NFR-5 Data minimisation (principle 5).** Audit rows hold labels, codes, kinds, ids and order only; no person data. The console read selects `id, kind, label, sort_order, is_active` only (no `code`: codes are never shown, 07 UX rule "never drink codes").
- **NFR-6 Logs (D-32).** `console-admin` logs only fixed text, codes and statuses; it never logs a label.
- **NFR-7 Android build reuse.** No change under `packages/**`, `apps/mobile/**` or the lockfile, so the E2E APK cache stays warm and no EAS update is needed (Q-1 (a)).
- **NFR-8 Accessibility.** Status by text + icon (Active / Inactive), reorder by buttons (not drag only), keyboard reachable (designer).

## Data model changes
**One migration:** `supabase/migrations/20261217000001_admin_menu.sql` ("M 1701") and its down script `supabase/migrations/down/20261217000001_admin_menu.down.sql`. If 08-B's migration is written before 17 Dec IST, the version keeps this number anyway (it sorts after every applied version: dev's latest is `20261215000002`). No table, column, type, index, policy, view, sequence or grant on a table changes. No row is written by the migration. A-37: no sequence, nothing to revoke.

### M 1701 contents, in this order
1. `private.menu_label(text)` — label normaliser.
2. `private.menu_center_check(uuid, text, uuid)` — center authZ for the menu functions.
3. `public.admin_add_menu_item(…)`
4. `public.admin_rename_menu_item(…)`
5. `public.admin_set_menu_item_active(…)`
6. `public.admin_reorder_menu_items(…)`
7. Grants for 1–6.

Common to 3–6: `language plpgsql security definer set search_path = ''`, owner `postgres`, every name schema-qualified (`pg_catalog.` for built-ins as in M 1202). Business refusals **return** `{"ok":false,"code":…}`; unexpected errors raise (rollback; `console-admin` 500). "Not stored" = returned before the claim; "stored" = returned after `private.idem_claim` and saved with `private.idem_complete` (the M 0103 / M 1202 pattern). The JS trim set below means the literal of M 1202 l.188, copied byte for byte: `E' \t\n\r\u000B\u000C` followed by the same Unicode space characters as that line.

#### 1. `private.menu_label`
```sql
create function private.menu_label(p_label text) returns text
language sql immutable set search_path = '' as $$
  select l from (select pg_catalog.btrim(p_label, <JS trim set, M 1202 l.188>) as l) s
   where l is not null and pg_catalog.char_length(l) between 1 and 40
     and l !~ '[[:cntrl:]]' and l !~ '\+91[6-9][0-9]{9}|\$2[aby]\$'
$$;
```
Returns the trimmed label, or null when it breaks any rule of the `menu_items.label` CHECK [Certain: M 0610 l.19–20], so a valid result can never raise 23514 on insert or update. Security invoker (no definer needed), IMMUTABLE (only `btrim`, `char_length` and regex tests on the argument; same assumption as the table CHECK it mirrors) (R-T1, R-T2).

#### 2. `private.menu_center_check`
```sql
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
```
`user_center_ids` returns only non-revoked roles at active centers and nothing while a PIN change is pending [Certain: M 0101 l.127–137]. So a center admin at an inactive or unknown center gets `forbidden` (no oracle); a platform admin gets `center_inactive` / `not_found` (the M 1202 l.174–181 pattern). Security invoker, STABLE (reads `role_assignments`/`centers`); it runs as the calling definer's owner (R-T1, R-T2). The array form follows the "Top-level center filters" rule.

#### 3. `public.admin_add_menu_item`
Signature: `admin_add_menu_item(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid, p_kind public.menu_item_kind, p_label text) returns jsonb`.
Steps:
- **(0) shape, not stored:** `p_actor`, `p_request_id`, `p_request_hash` (`^[0-9a-f]{64}$`), `p_center_id`, `p_kind` all non-null, else `invalid_request`.
- **(1) replay:** `public.idempotent_response(p_actor, p_request_id, p_request_hash)`; non-null → return it.
- **(2) gate:** `v_gate := private.actor_gate(p_actor)`; `pin_change_required` / `forbidden` → return that code [Certain: M 0103 l.67–83: staff-only and members get `forbidden`].
- **(3) authZ + validation, not stored:** `private.menu_center_check(p_actor, v_gate, p_center_id)` ≠ `ok` → return that code. `v_label := private.menu_label(p_label)`; null → `invalid_name`.
- **(4) claim:** `private.idem_claim(p_actor, p_request_id, 'menu.add', p_request_hash)`; non-null → return it.
- **(5) locks, then stored refusals:**
  - `select c.is_active into v_active from public.centers c where c.id = p_center_id for share;`
  - `perform pg_catalog.pg_advisory_xact_lock(8, pg_catalog.hashtext(p_center_id::text || ':' || p_kind::text));`
  - not `coalesce(v_active, false)` → `center_inactive`;
  - else `v_clash` := id of the item at `(p_center_id, p_kind)` with `pg_catalog.lower(label collate "C") = pg_catalog.lower(v_label collate "C")` (oldest `created_at`, then `id`; ASCII fold only on every environment, R-T5) → if found `{"ok":false,"code":"name_taken","itemId":v_clash}`;
  - else `v_count` := count of items at `(p_center_id, p_kind)`; `v_count >= 50` → `{"ok":false,"code":"menu_full","kind":p_kind,"limit":50}`.
  - Any refusal → `idem_complete`, return.
- **(6) mutation:**
  - `v_sort := coalesce(max(sort_order), -1) + 1` over `(p_center_id, p_kind)`. If `v_sort > 999` (reachable only after tooling wrote 999): renumber that center/kind first, `sort_order = row_number() over (order by sort_order, created_at, id) - 1`, updating only rows whose value changes, then `v_sort := v_count`. The renumber keeps the visible order and is not audited separately.
  - Code: `v_base := pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(v_label), '[^a-z0-9]+', '-', 'g'), '-'), 32), '-')`; empty → `'item'`. `v_code := v_base`; while an item with `(p_center_id, p_kind, v_code)` exists, `v_n := v_n + 1` (start 1) and `v_code := v_base || '-' || v_n`; if `v_n > 1000` raise (unreachable). The result matches `^[a-z0-9]+(-[a-z0-9]+)*$` and is ≤ 37 chars [Certain: by construction against M 0610 l.18]. Codes are never shown; they keep snapshots readable for support.
  - `insert into public.menu_items (center_id, kind, code, label, sort_order, is_active) values (p_center_id, p_kind, v_code, v_label, v_sort, true) returning id into v_id;` A `unique_violation` here is not caught (unreachable under the advisory lock; any surprise is a 500 and a rollback).
- **(6b) audit:** one row, see "Audit rows".
- **(7) complete:** `{"ok":true,"itemId":v_id,"kind":p_kind,"code":v_code,"label":v_label,"sortOrder":v_sort,"isActive":true}` → `idem_complete`, return.

#### 4. `public.admin_rename_menu_item`
Signature: `admin_rename_menu_item(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid, p_item_id uuid, p_expected_label text, p_label text) returns jsonb`.
- **(0)** as §3 with `p_item_id` instead of `p_kind`, plus `p_expected_label` non-null → `invalid_request`. `p_expected_label` is compared as sent (no normalising; it is the stored label the page showed).
- **(1)(2)** as §3.
- **(3)** center check as §3; then `select * into v_item from public.menu_items where id = p_item_id` (no lock); not found or `v_item.center_id <> p_center_id` → `not_found`; label → `invalid_name`.
- **(4)** claim `'menu.rename'`.
- **(5)** center `FOR SHARE`; advisory lock `(8, hashtext(p_center_id::text || ':' || v_item.kind::text))`; re-read `v_item` with `for no key update`. Stored refusals in order: `center_inactive`; `v_item.label = v_label` → `no_change`; `v_item.label <> p_expected_label` → `state_changed`; another item (`id <> p_item_id`) at the same center/kind with `pg_catalog.lower(label collate "C") = pg_catalog.lower(v_label collate "C")` (R-T5) → `name_taken {itemId}`.
- **(6)** `update public.menu_items set label = v_label where id = p_item_id;` then one audit row.
- **(7)** `{"ok":true,"itemId":p_item_id,"label":v_label}`.

#### 5. `public.admin_set_menu_item_active`
Signature: `admin_set_menu_item_active(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid, p_item_id uuid, p_active boolean) returns jsonb`.
- **(0)** as §4, plus `p_active` non-null → `invalid_request`.
- **(1)(2)(3)** as §4 (no label).
- **(4)** claim `'menu.deactivate'` when `p_active = false`, `'menu.reactivate'` when true (so one key cannot serve both).
- **(5)** center `FOR SHARE`; advisory lock as §4; re-read `v_item` `for no key update`. Stored refusals: `center_inactive`; `v_item.is_active = p_active` → `no_change`; `p_active = false` and no other active item at the same center/kind → `{"ok":false,"code":"last_active_item","kind":v_item.kind}`.
- **(6)** Deactivate: `update public.menu_items set is_active = false where id = p_item_id;` (`sort_order` kept). Reactivate (owner 16 Dec, DB7): `v_sort := coalesce(max(sort_order), -1) + 1` over the other items of `(p_center_id, v_item.kind)`; if `v_sort > 999`, the §3 renumber of that center/kind first (excluding this item), then `v_sort :=` the count of the other items; `update public.menu_items set is_active = true, sort_order = v_sort where id = p_item_id;`. Then one audit row.
- **(7)** `{"ok":true,"itemId":p_item_id,"isActive":p_active,"sortOrder":<the item's sort_order after the update>}`.

#### 6. `public.admin_reorder_menu_items`
Signature: `admin_reorder_menu_items(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid, p_kind public.menu_item_kind, p_expected_ids uuid[], p_item_ids uuid[]) returns jsonb`.
- **(0)** as §3, plus each of `p_item_ids` and `p_expected_ids` non-null, one-dimensional, `cardinality` 1–50, no null element (`pg_catalog.array_position(…, null) is null`), no duplicate (`cardinality = count(distinct)`) → else `invalid_request`.
- **(1)(2)(3)** as §3 (center check only; the set is checked under the lock).
- **(4)** claim `'menu.reorder'`.
- **(5)** center `FOR SHARE`; advisory lock `(8, hashtext(p_center_id::text || ':' || p_kind::text))`; `perform 1 from public.menu_items where center_id = p_center_id and kind = p_kind order by id for no key update;` `v_before_ids` / `v_before_labels` / `v_before_active` := ids / labels / `is_active` ordered by `(sort_order, id)` (the web read's order). Stored refusals, in order: `center_inactive`; `v_before_ids = p_item_ids` and every item's `sort_order` already equals its 0-based position → `no_change` (a retry after a lost answer reads as done); the set of A/K ids ≠ the set of `p_item_ids` → `state_changed`; `v_before_ids <> p_expected_ids` → `state_changed`.
- **(6)** `update public.menu_items mi set sort_order = (t.ord - 1)::smallint from unnest(p_item_ids) with ordinality t(id, ord) where mi.id = t.id and mi.sort_order <> t.ord - 1;` then one audit row.
- **(7)** `{"ok":true,"kind":p_kind,"itemIds":p_item_ids}` (the item ids in the new order; the page re-reads and re-focuses the moved item's button from its own state).

### Lock order (new architecture.md line)
Menu writes: **idempotency key → center `FOR SHARE` → `pg_advisory_xact_lock(8, hashtext(center_id || ':' || kind))` → `menu_items` rows `FOR NO KEY UPDATE` (reorder: all rows of that center/kind in id order).** Nobody else takes class 8. Center deactivation (`admin_set_center_active`) locks the center row only and never waits on menu rows. Check-ins and guest visits take center `FOR SHARE` (compatible) and `FOR KEY SHARE` on the menu rows they reference (compatible with `FOR NO KEY UPDATE`), and never take class 8. `ops_upsert_menu_item` (tooling) does not take class 8; its UPDATE takes `FOR NO KEY UPDATE` on one row, so it can interleave with an admin write but never deadlock with one (single row) [Likely]. Advisory key spaces: class 8 is new (architecture.md "later features take a new class number").

### Audit rows (D-23)
| Action | `object_type` / `object_id` | `before` | `after` |
|---|---|---|---|
| `menu.item_added` | `menu_item` / item id | null | `{kind, code, label, sort_order, is_active:true}` |
| `menu.item_renamed` | `menu_item` / item id | `{label: old}` | `{label: new, kind, code}` |
| `menu.item_deactivated` | `menu_item` / item id | `{is_active:true}` | `{is_active:false, kind, code, label}` |
| `menu.item_reactivated` | `menu_item` / item id | `{is_active:false, sort_order: old}` | `{is_active:true, kind, code, label, sort_order: new}` |
| `menu.reordered` | `center` / center id | `{kind, item_ids:[…], labels:[…], active:[…]}` (old order, by `sort_order, id`) | `{kind, item_ids:[…], labels:[…], active:[…]}` (new order) |

`active` is the parallel `is_active` array, so the audit view can derive 1-based positions among active items (`ux-08b.md` §6).

All rows: `actor_id` = `p_actor`, `actor_role` = `v_gate`, `center_id` = `p_center_id`, `reason` null (none of these actions is in `audit_reason_required`), `request_id` = `p_request_id`. Labels are menu text, not person data; the label CHECK already refuses the phone and bcrypt patterns that the audit CHECKs refuse [Certain: M 0610 l.19–20; M 0102 l.21–26], and no key is in the banned-key list. The view's category expression maps `menu.*` to category `menu` with no change [Certain: M 1502 l.502–503, `else split_part(…)`], and `audit_events_center_category` already indexes that expression.

### Grants (step 7)
For each of the four public functions: `revoke execute on function public.<name>(<args>) from public, anon, authenticated; grant execute on function public.<name>(<args>) to service_role;`
For `private.menu_label(text)` and `private.menu_center_check(uuid, text, uuid)`: `revoke execute … from public, anon, authenticated; grant execute … to service_role;` (the `private.actor_gate` pattern, M 0103 l.82–83). No D-24 helper is added, so the authenticated private EXECUTE set pinned by pgTAP 0009 l.94–100 is unchanged. pgTAP 0009 l.69–91 (no public definer EXECUTE for public/authenticated; anon set exact; service_role on every public definer) covers the new functions with no edit.

### Down script (`down/20261217000001_admin_menu.down.sql`, dev/staging only)
```sql
-- Rollback for 08-B M 1701 (dev/staging only; never prod). Items and menu.* audit rows written through these
-- functions stay (menu_items is never deleted, D-38; audit is append-only); after the down, menus change only
-- through ops_upsert_menu_item (tooling). Idempotency keys with action menu.* expire by the 7-day prune.
drop function public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[]);
drop function public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean);
drop function public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text);
drop function public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text);
drop function private.menu_center_check(uuid, text, uuid);
drop function private.menu_label(text);
```
The down drops no column and loses no value, so it stays safe after the environment holds 08-B data (unlike the 05 F1 case). Roll-forward = re-apply M 1701 unchanged, no backfill.

## API / interfaces
### 1. `console-admin` actions (fn/console-admin/index.ts)
Body: `{action, idempotencyKey (uuid), …params}` as every action. Request hash = the existing canonical hash (array order counts, so a different order is a different body). Synchronous checks in the function, before any SQL call (a bad type never reaches a cast, so never 500):

| Action | Params | Function checks → `invalid_request` | SQL function and args |
|---|---|---|---|
| `menu.add` | `centerId`, `kind`, `label` | `centerId` not a UUID; `kind` not one of the three strings; `label` not a string | `admin_add_menu_item {p_center_id, p_kind, p_label}` |
| `menu.rename` | `centerId`, `itemId`, `expectedLabel`, `label` | either id not a UUID; `expectedLabel` or `label` not a string | `admin_rename_menu_item {p_center_id, p_item_id, p_expected_label, p_label}` |
| `menu.deactivate` / `menu.reactivate` | `centerId`, `itemId` | either id not a UUID | `admin_set_menu_item_active {p_center_id, p_item_id, p_active: false / true}` |
| `menu.reorder` | `centerId`, `kind`, `expectedItemIds`, `itemIds` | `centerId` not a UUID; bad `kind`; `expectedItemIds` or `itemIds` not an array of 1–50 UUID strings, unique case-insensitively | `admin_reorder_menu_items {p_center_id, p_kind, p_expected_ids, p_item_ids}` |

The kinds list is local to the function (`['tea_flavor','tea_temperature','shake']`, matching `@wp/domain` `MENU_ITEM_KINDS`, packages/domain/src/checkin.ts:17, and the enum). Label length and content are decided by SQL (`invalid_name`); the function never logs a label.
`STATUS` gains: `state_changed: 409`, `last_active_item: 409`, `menu_full: 409`. Already present and reused: `invalid_request` 400, `invalid_name` 400, `unauthorized` 401, `pin_change_required` 403, `forbidden` 403, `not_found` 404, `name_taken` 409, `no_change` 409, `center_inactive` 409, `idempotency_conflict` 409, `rate_limited` 429, `error` 500 [Certain: fn/console-admin/index.ts l.26–67].

### 2. Responses and error codes
| Code | HTTP | Actions | When | Stored |
|---|---|---|---|---|
| (ok) | 200 | add | `{ok, itemId, kind, code, label, sortOrder, isActive:true}` | yes |
| (ok) | 200 | rename | `{ok, itemId, label}` | yes |
| (ok) | 200 | (de/re)activate | `{ok, itemId, isActive, sortOrder}` | yes |
| (ok) | 200 | reorder | `{ok, kind, itemIds}` | yes |
| `invalid_request` | 400 | all | shape (function or SQL step 0) | no |
| `invalid_name` | 400 | add, rename | label rule (AC-B7) | no |
| `unauthorized` | 401 | all | bearer / GoTrue | — |
| `pin_change_required` | 403 | all | gate | no |
| `forbidden` | 403 | all | not a center admin of that active center and not a platform admin | no |
| `not_found` | 404 | all | PA: unknown center; item not at the named center | no |
| `center_inactive` | 409 | all | PA at an inactive center (not stored); any caller after the center lock (stored) | no / yes |
| `name_taken` | 409 | add, rename | `{itemId}` of the clashing item | yes |
| `no_change` | 409 | rename, (de/re)activate, reorder | nothing to change (never answered by add: a lost-answer add is retried with the same key and replays its stored ok, D-48) | yes |
| `last_active_item` | 409 | deactivate | `{kind}` | yes |
| `menu_full` | 409 | add | `{kind, limit:50}` | yes |
| `state_changed` | 409 | rename, reorder | rename: stored label ≠ `expectedLabel`; reorder: `itemIds` ≠ current set, or current order ≠ `expectedItemIds`. No payload: the page re-reads | yes |
| `idempotency_conflict` | 409 | all | same key, other body or other action | — |
| `rate_limited` | 429 | all | > 120 calls / 60 s | — |
| `error` | 500 | all | anything unexpected | — |

### 3. Web read path (`web/lib/menu-query.ts`, new)
`loadMenu(centerId: string): Promise<MenuRow[] | null>` with the signed-in user's server client (RLS): `from('menu_items').select('id,kind,label,sort_order,is_active').eq('center_id', centerId).order('kind').order('sort_order').order('id')`. `MenuRow = {id, kind: MenuItemKind, label, sortOrder, isActive}` (`sortOrder` is used only to build `expectedItemIds` and the inactive tail; never shown) (`MenuItemKind` imported from `@wp/domain`, import only). `kind` orders by enum order (flavour, temperature, shake). The tie-break is `id`, not `label` (the UX proposal), so the page and `admin_reorder_menu_items` see the same order and `expectedItemIds` matches. ≤ 150 rows (3 × 50), under `max_rows` 1000, one request. An error or a thrown builder → `null` (page shows the couldn't-load card, 08-A ruling 18 pattern). No `abortSignal` (08-A ruling 6/17 pattern). `centerId` is the page's active center (UUID-checked), never a fallback; an inactive center is not offered by the picker [Certain: 08-A intent, `lib/access.ts` l.71–72].

### 4. Web pure helpers (`web/lib/menu.ts`, new; web-local, not `packages/**`)
- `MENU_ITEMS_MAX = 50`, `MENU_LABEL_MAX = 40`.
- `normalizeMenuLabel(raw: string): string | null` — JS `trim()`, then null if empty, more than 40 code points (`[...s].length`), any control character (`/\p{Cc}/u`), or the phone/bcrypt pattern `/\+91[6-9]\d{9}|\$2[aby]\$/`. Mirrors `private.menu_label`; SQL stays the authority.
- `foldLabel(s)` — ASCII-only lower case: `s.replace(/[A-Z]/g, (c) => c.toLowerCase())` (mirrors `lower(… collate "C")`, R-T5). `sameLabel(a, b)` — `foldLabel(a) === foldLabel(b)` (client hint for `name_taken`; SQL decides).
- `compareInactive(a: MenuRow, b: MenuRow): number` — order of the inactive list (UX §2b "by name A→Z", R-T9): `foldLabel(a.label)` vs `foldLabel(b.label)` by plain code-unit comparison (`<` / `>`), ties by `id` the same way. No `localeCompare` and no `Intl` (server and client render the same order, no hydration difference). Consequence: labels starting with non-ASCII letters sort after the ASCII ones, by code point.
- `moveItem(rows: MenuRow[] /* one kind, read order */, itemId: string, dir: 'up' | 'down'): string[] | null` — returns the new full order of that kind: the active items in read order with `itemId` swapped with its active neighbour, followed by the inactive items in read order (`sort_order, id`). Returns `null` (never an unchanged order) when no move is possible: `itemId` is not an active row of `rows`, or it is the first active row and `dir` is `'up'`, or the last and `dir` is `'down'`; the editor makes no call on `null` (architect plan review 16 Dec, P-B5). Used by Move up/down; `expectedItemIds` is the same rows' ids in read order. (Inactive items carry no visible position; putting them last is invisible to members and keeps active positions = list positions.)
- `MENU_LOCAL_CODES = ['last_active_item', 'menu_full'] as const` (Q-1 (a), web-local). `state_changed`, `no_change`, `name_taken`, `invalid_name` are already in `@wp/domain` `ERROR_CODES` [Certain: packages/domain/src/errorCopy.ts l.10, 25, 28, 55]; the menu page uses its own copy for them (designer §3d), not `errorCopy()` (whose `no_change` needs a center/membership direction).
- Copy (designer §7) lives in `web/lib/menu-copy.ts` (new, web-local): kind words, list joins, plural forms and `menuErrorCopy(code)`.

### 5. Web server actions (`web/app/console/actions.ts`)
Each: `admit()` first; UUID-check `idempotencyKey`, `centerId` (and `itemId` / every `itemIds` entry); `kind ∈ MENU_ITEM_KINDS`; label through `normalizeMenuLabel` (null → `invalid_name`, no call); then `call('menu.*', {...})` with the normalised label and the dialog's `centerId` unchanged (D-30).
- `addMenuItem({idempotencyKey, centerId, kind, label})` → `ActionResult<{itemId}>`
- `renameMenuItem({idempotencyKey, centerId, itemId, expectedLabel, label})` → `ActionResult` (`expectedLabel` passed unchanged, the label as rendered)
- `setMenuItemActive({idempotencyKey, centerId, itemId, active})` → `ActionResult` (`menu.deactivate` / `menu.reactivate`)
- `reorderMenuItems({idempotencyKey, centerId, kind, expectedItemIds, itemIds})` → `ActionResult` (each 1–50 unique UUIDs, else `invalid_request`, no call)
`ConsoleAction` (web/lib/supabase-server.ts l.123–139) gains the five action names. Under Q-1 (a), `consoleAdmin()` keeps a code that is in `ERROR_CODES` **or** in `MENU_LOCAL_CODES`, and `ConsoleAdminFailure.code` / `ActionFailure.code` widen to `ErrorCode | MenuLocalCode`; every other unknown code still becomes `error`. After an ok answer the dialog refreshes the page (the existing dialog pattern).

### 6. Audit copy (Q-7 (a); web only)
`web/lib/audit-copy.ts` (words from `ux-08b.md` §6): `ACTION_LABELS` + `menu.item_added` "Menu item added", `menu.item_renamed` "Menu item renamed", `menu.reordered` "Menu order changed", `menu.item_deactivated` "Menu item deactivated", `menu.item_reactivated` "Menu item reactivated"; About "Drinks menu"; `CATEGORY_LABELS` + `menu: 'Menu'`; Details from allow-listed keys only (`kind` word, `label`, old → new label, `is_active`, `item_ids`/`labels`/`active` for positions), labels through `maskReasonPhones`, never `code` or ids. **Reorder Details rule:** rank the active items of `before` and `after` (1-based); if exactly two active items changed rank and they swapped adjacent places (every console move), show the one that moved up: "Tea flavor · Lemon · position 2 → 1" (a "Move Ginger down" press is the same change and reads as Lemon moving up). Any other shape (only reachable by a direct API call) shows "{Kind} · New order: " + the active labels of `after`, joined ", " (words settled by the designer in 5adf673). `web/lib/audit-query.ts` `AuditCategory` and `CATEGORIES` + `'menu'`; `web/components/console/AuditFilters.tsx` `CATEGORIES` + Menu. No view or index change. Existing audit tests stay green: they iterate their own action list and category map [Certain: `lib/audit-copy.test.ts` l.60–75, l.475–498; `lib/audit-query.test.ts` l.130–141 (`'menu'` is not in its "unknown" list)].

## Impact on existing readers
| Reader | Effect |
|---|---|
| Member check-in menu (`apps/mobile/src/lib/menu.ts` l.9–19: active items, `order kind, sort_order`) | Sees adds, renames, deactivations and the new order on its next read. A stale screen naming a deactivated item gets `menu_item_unavailable` and re-reads (existing, `OrderScreen.tsx` l.244). No change. |
| Staff guest sheet (same `fetchMenu`, `GuestVisitSheet.tsx` l.147, l.246) | Same. No change. |
| `member_check_in`, `queue_create_guest_visit` | Read active items and copy labels inside their transaction; unaffected, never blocked (NFR-1). "Surprise me" picks among active flavours. |
| `staff_queue`, `staff_unserved_visits`, `my_visits`, `ledger_history`, `console_audit_events` | Order labels are snapshots: unchanged. |
| `tv_board`, `tv_settings` | No labels: unchanged. |
| 08-A queue monitor and daily counts | Read no labels: unchanged. |
| Ties in mobile ordering | Today the app orders by `kind, sort_order` only. 08-B keeps `sort_order` distinct within a kind (add = max + 1, reorder = 0…n−1), so no new ties appear. |

## Existing code affected
| Path | Change |
|---|---|
| `supabase/migrations/20261217000001_admin_menu.sql` | new (M 1701) |
| `supabase/migrations/down/20261217000001_admin_menu.down.sql` | new |
| `supabase/functions/console-admin/index.ts` | five actions, three `STATUS` codes, local kinds list |
| `apps/web/lib/menu.ts`, `apps/web/lib/menu-query.ts`, `apps/web/lib/menu-copy.ts` | new |
| `apps/web/app/console/actions.ts` | four server actions |
| `apps/web/lib/supabase-server.ts` | `ConsoleAction` + five names; `MENU_LOCAL_CODES` kept (Q-1 (a)) |
| `apps/web/app/console/menu/page.tsx`; `apps/web/components/console/MenuEditor.tsx`, `MenuItemDialog.tsx`, `DeactivateMenuItemDialog.tsx` (`ux-08b.md` §5) | new |
| `apps/web/components/console/nav.ts` | "Drinks menu" → `/console/menu`, both admin roles, `needsCenter` "Create a center first", after Settings and before "Credits · soon" (owner 16 Dec, DB1); lands in the same step as the route (08-A Risk 11: a link to a missing route breaks `networkidle`) |
| `apps/web/lib/audit-copy.ts`, `apps/web/lib/audit-query.ts`, `apps/web/components/console/AuditFilters.tsx` | Menu category and labels (Q-7 (a)) |
| `docs/test-data.md` | 08-B lines (menu writes only at throwaway centers) |
| `.github/workflows/ci.yml` | `db` job only (R-T3): after the "Re-disable wp-* cron jobs after Migration test 07-B downs" step, add step "Migration test 08-B downs" (`bash supabase/tests/migrations/08b_down.test.sh 2>&1 \| tee test-results/db-migrations-08b.tap; test ${PIPESTATUS[0]} -eq 0`), then "Re-disable wp-* cron jobs after Migration test 08-B downs (local stack only; 05 A21b)" (the same `psql` command as the 07-B one), and in "TAP to JUnit" one line for `db-migrations-08b.tap` → `junit-db-migrations-08b.xml` (the 07-B line's form). Nothing else in the workflow. Its own builder step, never batched (D-44: CI workflow change) |
| `sdlc/product/architecture.md` | D-66 and the lines below, after the owner gate (08-B holds the architecture lock) |
Not touched: `packages/**`, `apps/mobile/**`, the lockfile, `ops_upsert_menu_item`, `scripts/seed-*.ts`, every file under `.github/workflows/**` except the three `db`-job additions in `ci.yml` above (`regression.yml`, `deploy.yml`, `android-e2e.yml` and every other `ci.yml` job unchanged), every view and policy.
Existing tests that change (**owner approved 16 Dec**, DB1): `apps/web/lib/console-nav.test.ts` l.128–129, the two constants only: `CA_LABELS` = Staff, Members, Audit log, Queue, Drinks menu, Credits; `PA_LABELS` = Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, Credits. The cases at l.141, l.151, l.158 read them and are not edited (the hard-coded title text at l.141 goes stale but does not affect the result; changing it is outside the approval). Nothing else.

## Backward compatibility
- Purely additive in the database: four functions, two helpers, no table change. Every 01–08-A test stays green unedited (except the two owner-approved nav constants, DB1).
- Deploy order (architecture.md): `db push` → `console-admin` → web. A web deployed before the function would get `invalid_request` for `menu.*` (unknown action) and show an error, never a wrong write.
- Old APKs and every EAS channel keep working with no update: they read `menu_items` as before.
- The seeds and `seed-center-menu.ts` keep working (Q-8 (a)).
- Down is safe at any time (no data loss); roll-forward needs no backfill.

## Proposed architecture changes (08-B takes the architecture lock; applied after the owner spec gate, not in this draft)
1. **D-66 Menu configuration (08-B):** center admins (own active center) and platform admins (any active center) add, rename, reorder, deactivate and reactivate menu items of all three kinds through `console-admin` `menu.add` / `menu.rename` / `menu.deactivate` / `menu.reactivate` / `menu.reorder` → `admin_add_menu_item`, `admin_rename_menu_item`, `admin_set_menu_item_active`, `admin_reorder_menu_items` (definer, service_role only, D-22, explicit `centerId`, D-30); one `menu.*` audit row per change (labels, codes, kinds, ids; no person data); never deleted; rename keeps id and code; at least one active item per kind; ≤ 50 items per kind, inactive included; labels unique per center and kind case-insensitively, inactive included; a reactivated item goes to the end; rename and reorder carry the values the page saw (`expectedLabel`, `expectedItemIds`) and are refused with `state_changed` if they differ; console nav "Drinks menu" `/console/menu`; order snapshots unchanged (D-46); lock order idempotency key → center `FOR SHARE` → advisory class 8 → rows `FOR NO KEY UPDATE`; `ops_upsert_menu_item` stays service-role tooling for seeds (unaudited, owner/Claude-on-dev only). Rejected: one generic `admin_menu_write(op)` function (one grant, but one body with four branches and four idempotency action names); per-item `move up/down` SQL (two rows per call, still needs a set check for stale pages); a unique index on `lower(label)` (could fail `db push` on any environment already holding duplicate labels from tooling, and inactive items would still need the same rule).
2. **Permission matrix:** new row "Menu configuration (D-66)": Member —, Staff —, Center admin ✓ (own active center), Platform admin ✓ (any active center).
3. **Cross-cutting → Credits lock-order list:** add the 08-B menu line; **advisory key spaces:** class 8 = menu writes per center and kind.
4. **Core entities → MenuItem:** "configured by center/platform admins in the console (08-B, D-66), audited; deactivate, never delete".
5. **D-46 amendment:** "history stable when 08 edits menus" applied by D-66 (rename and deactivate never touch orders).
6. **Environments → Center menus:** `seed-center-menu.ts` stays for placeholder menus; real menus are entered in the console (audited). The owner still runs the script on staging/prod where a placeholder is wanted.
7. **Release policy 3 (prod smoke) from 08-B:** anon `rpc/admin_add_menu_item`, `rpc/admin_rename_menu_item`, `rpc/admin_set_menu_item_active`, `rpc/admin_reorder_menu_items` → refused (4xx: 401/403/404, 42501 or PGRST202), nothing executed. Manual staging check: the owner edits the staging test-center menu in the console and sees it on a real phone.
8. **Decision log row D-66** with the reasons and accepted risks below.

## Answers the tester will need (Test strategy inputs; the tester owns the section)
- pgTAP areas: function behaviour per AC-B1…B12 (incl. code generation, renumber above 999, `no_change` writes nothing, `no_change` checked before `state_changed`, rename `expectedLabel` mismatch, reorder `expectedItemIds` mismatch with the same set, reactivate to the end, stored vs not stored codes, replay); isolation CA@A vs B, S@A, M@A, PA, inactive center; snapshots (AC-B13) over an existing order; grants (AC-B17) incl. the private helpers; audit row shape and the audit CHECKs; `menu_items` DELETE still refused.
- Functions (Deno, `console-admin`): every action's synchronous `invalid_request` cases (bad kind never reaches the enum cast, so never 500), the HTTP status per code, idempotent replay over HTTP, and a concurrency case: a check-in referencing item X while X is renamed/deactivated in parallel never errors or waits beyond normal (NFR-1).
- Down test: `supabase/tests/migrations/08b_down.test.sh` pattern of `04_down.test.sh` (apply, down, re-apply).
- Smoke: architecture change 7.
- e2e: menu writes only at throwaway centers (`createThrowawayCenter`), never at `e2e-center` / `e2e-center-b` (check-in and guest tests depend on their menus) and never on hosted dev fixture centers.

## Test strategy
(tester, 16 Dec 2026, draft for the owner spec gate. Written from AC-B1..B18, FR-1..8, NFR-1..8, SQL §1–§6, the lock order, the audit-row table, the grants and down sections, API §1–§6, Risks 1–10, decisions DB1–DB12 and `ux-08b.md` UX-AC-B1..B20 (incl. the designer's leftovers commit 5adf673: `menu_full` copy, reorder fallback words, Menu filter option). The spec's names win over UX text (DB12). Every file:line was read on `feat/08-ops-config-b` at e853931 / 5adf673.) Suites and places as 08-A: **pg** pgTAP (`supabase/tests/`) · **fn** Deno (`supabase/tests/functions/`, `pnpm test:functions`) · **sh** migration script (`supabase/tests/migrations/`) · **vt** Vitest (`apps/web/lib/**/*.test.ts`; `// @vitest-environment jsdom` for components, the `console-dialogs-redirect.test.ts` harness: react-dom/client + `act`, `createElement`) · **pw** Playwright (`apps/web/e2e/`) · **S** `@smoke` (prod-safe, read-only, token-less). Where: **PR** = CI ephemeral stack · **L** = ephemeral only (every menu write, direct SQL, concurrency) · **N** = also the hosted-dev nightly (read-only: 08-B writes **no menu row on hosted dev**) · **M** = manual (release checklist). Every new test goes red before its step's code (D-44: the tester's handoff records the run id, failing test names and reason); vt runs locally first; pg, fn, sh and pw go red → green in CI only (D-08). Copy is typed from `ux-08b.md` §7, never imported from source.

### 1. Files (all under test paths)
- **pg** `0053_admin_menu.test.sql` (behaviour of the four functions, AC-B1..B8, B11, B12, invariants), `0054_isolation_08b.test.sql` (authZ matrix AC-B9, snapshots AC-B13, member/staff reads AC-B14, AC-B15 RLS), `0055_grants_08b.test.sql` (catalog AC-B16, AC-B17, lock-order text pins). The `checkin_prelude_04.psql` helpers and the row-delta pattern of 0049 (`[Δmenu_items, Δaudit_events, Δidempotency_keys, Δvisits, Δorders]`; accept = `[1|0,1,1,0,0]`, not stored = all 0, stored refusal = `[0,0,1,0,0]`); each call wrapped so a missing function (42883) is one not-ok line, never a file abort. Calls as `service_role` with service-role claims (as `console-admin`), reads under `set local role authenticated` with real session claims (the 0030/0051 isolation preludes). pgTAP personas from the `+91 90000 030nn` range (as 0049), centers created inside the transaction.
- **sh** `migrations/08b_down.test.sh` (§6), the `07b_down.test.sh` pattern; run by the new `ci.yml` `db` step (R-T3, builder-owned).
- **fn** `console-admin-menu.test.ts` (HTTP: shapes, status mapping, replay, label never logged), `menu-concurrency.test.ts` (direct Postgres, `jsr:@db/postgres@0.19.5`, `connect04`/`openT1` pattern of `admin-sql-concurrency.test.ts` l.363–400; NFR-1, AC-B10). Both **local only** (`LOCAL` guard as `admin-sql-concurrency.test.ts` l.12); neither is added to `regression.yml`, so the nightly is unchanged (T-B6).
- **vt** new: `lib/menu.test.ts`, `lib/menu-copy.test.ts`, `lib/menu-query.test.ts`, `lib/console-actions-menu.test.ts`, `lib/console-admin-menu-codes.test.ts`, `lib/menu-editor.test.ts` (jsdom), `lib/menu-dialogs.test.ts` (jsdom), `lib/menu-page.test.ts`, `lib/audit-menu.test.ts`. Modules are loaded with a non-literal specifier and a local type (the `centers-query.test.ts` pattern), so `typecheck` and `next build` stay green before they exist. Changed: `lib/console-nav.test.ts` (DB1, §9 #1) + one new describe.
- **pw** new: `e2e/menu.spec.ts` (page, writes L, reads N), `e2e/menu-effects.spec.ts` (L: what members, staff and check-ins see, AC-B13/B14), `e2e/menu-a11y.spec.ts` (N read-only + L states); appends to `e2e/smoke.spec.ts`. Helpers: `e2e/test-utils/menu.ts` (new: throwaway center with `MENU_DEFAULT` via `checkinCenter()`, a pool CA via `assignRole`, the `console-admin` HTTP caller for "another admin" (`sessionTokenFor`), `menuRows(centerId)` service-role reader, `menuAuditRows(centerId, since)`); `e2e/test-utils/local-sql.ts` (08-A, unchanged) for the one psql read in §3 row B13.
- **No Maestro flow** (T-B7): no file under `apps/mobile/**` or `packages/**` changes; the phone's menu read is proven with its exact query as a member over REST (§3 row B14).

### 2. Characterization first
None needed as a separate step: `menu_items` shape, triggers and grants (pgTAP 0024, 0028), member menu reads (0029), staff/PA reads (0030), `ops_upsert_menu_item` (0028, `seed-center-menu.test.ts`), check-in and guest menu refusals (0026, 0049), the audit category expression (`audit-copy.test.ts` l.60–68) and the nav lists (`console-nav.test.ts`) are already pinned. 08-B changes none of those objects.

### 3. AC → test map
| AC | Tests (file: cases) | Where | Plan step type |
|---|---|---|---|
| B1 | pg 0053 add: CA@A adds "  Mint " to `tea_flavor` → body exactly `{ok, itemId, kind, code, label:'Mint', sortOrder, isActive:true}` and the row equals it; `sortOrder` = max + 1 (A has 0,1,2 → 3); first item of an empty kind → 0; deltas `[1,1,1,0,0]`. Code generation: "Ginger lemon" → `ginger-lemon`; "Ginger" renamed "Zest" keeps `ginger`, then a new "Ginger" → `ginger-1`, another clash → `ginger-2`; a label of only non-ASCII letters (Tamil "இஞ்சி") → `item`, second → `item-1`; a 40-char label → base ≤ 32, code matches `^[a-z0-9]+(-[a-z0-9]+)*$` and ≤ 37 chars; codes unique per center/kind among inactive items too. Renumber: tooling (`ops_upsert_menu_item`) sets one item to 999 → add → the kind reads 0…n−1 in the old visible order (`sort_order, created_at, id`), the new item last, exactly one audit row (no row for the renumber). fn: 200 body over HTTP | PR (L) | migration (single) / console-admin (single) |
| B2 | pg 0053 rename: `expectedLabel` = stored → only `label` changes (`code`, `kind`, `sort_order`, `is_active`, `id` equal before/after), body `{ok, itemId, label}`, deltas `[0,1,1,0,0]`; "Ginger" → "ginger" (case only) is a rename; identical trimmed label → `no_change`, deltas `[0,0,1,0,0]` (stored), no audit row; `expectedLabel` stale → `state_changed` stored, nothing written; **`no_change` before `state_changed`**: label = stored and `expectedLabel` stale → `no_change`; `expectedLabel` is compared as sent (stored "Mint", expected " Mint" → `state_changed`) | PR (L) | migration |
| B3 | pg 0053: deactivate → `is_active` false, `sort_order` kept, body `{ok, itemId, isActive:false, sortOrder}`; reactivate → `true`, **`sort_order` = max of the other items + 1 (goes to the end)**, body `sortOrder` = the stored value; repeat of either → `no_change` (stored, no audit row); reactivate with the other items at 999 → the §5 renumber first, item last; one key used for deactivate then reactivate → `idempotency_conflict` (claim action differs) | PR (L) | migration |
| B4 | pg 0053: only active item of a kind → `{ok:false, code:'last_active_item', kind}`, stored, nothing written; with a second active item → ok; an inactive sibling does not count | PR (L) | migration |
| B5 | pg 0053 reorder (kind with 3 active + 1 inactive): full new order → `sort_order` = position − 1, body `{ok, kind, itemIds}`, one `menu.reordered` row; rows whose position did not change keep their `xmin` (updated only when the value changes; checked across a savepoint); in order: identical order with `sort_order` already 0…n−1 → `no_change` **even when `expectedItemIds` is stale**; identical order but tooling gaps (0, 5, 9) and stale expected → `state_changed`, with fresh expected → ok and renumbered; `itemIds` missing the inactive item, holding an extra id of another kind, of another center, or a random UUID → `state_changed`; same set, `expectedItemIds` ≠ current (another admin moved, added or reactivated) → `state_changed`; every refusal writes nothing but its stored key. Step 0 (not stored): null element, duplicate, empty, 51 ids, two-dimensional → `invalid_request`. Tooling tie (two items at the same `sort_order`) → read order by `id`, a reorder with that expected list succeeds and removes the tie | PR (L) | migration |
| B6 | pg 0053 (fold = `lower(x collate "C")`, ASCII only, R-T5): add "ginger" / " GINGER " where "Ginger" active → `name_taken {itemId: Ginger}`; where "Peach" inactive → `name_taken` with Peach's id; rename Lemon → "peach" → `name_taken`; rename to its own label in another case is not a clash; "Ginger" allowed in `shake` and at center B; with two tooling duplicates the oldest (`created_at`, then `id`) is named; stored refusal. Non-ASCII (R-T5, documented limitation): "Café" exists → add "CAFÉ" → ok, two items (É is not folded); then rename a third item to "cafÉ" → `name_taken` with CAFÉ's id (its ASCII letters fold to the same "cafÉ"), and to "CAFé" → `name_taken` with Café's id; "Café" exists → add " Café " (exact after trim) → `name_taken` with Café's id; CI's default collation is linguistic (03 A4), where a plain `lower()` folds É, so "CAFÉ" accepted is a real check that the explicit `collate "C"` is there (behaviour, no text pin). vt `menu.test.ts` `foldLabel` / `sameLabel`: the same table on the JS side ("Ginger" ≡ "ginger" ≡ " GINGER "; "Café" ≢ "CAFÉ"; "Café" ≡ " Café "; `foldLabel("ÀB")` = "Àb", only `A`–`Z` change) | PR (L); PR | migration / web |
| B7 | pg 0053 (not stored, deltas all 0): `''`, `'   '`, `E'  　﻿'` (JS trim set, M 1202 l.188) → `invalid_name`; `E' Mint　'` → stored `Mint`; 40 code points (incl. 40 × "😀") ok, 41 refused; `E'Min\tt'`, `E'Mi\nnt'` → refused; `'Call +919000000999'` (fixture range, unspaced, matches the CHECK) → refused; `'$2a$ x'` → refused; for every refused label `private.menu_label` returns null and for every accepted one the insert never raises 23514. vt `menu.test.ts` `normalizeMenuLabel`: the same table (JS side, `[...s].length` counts code points: 40 emoji ok, 41 refused), `sameLabel`. vt actions: invalid label → `invalid_name`, 0 calls. pw (L): §3a UX-AC-B6 | PR | migration / web |
| B8 | pg 0053: 50 items of a kind (49 inactive + 1 active via tooling) → 51st add `{ok:false, code:'menu_full', kind, limit:50}` stored, nothing written; 50 at `shake` does not block `tea_flavor` | PR (L) | migration |
| B9 | pg 0054 matrix for each of the four functions (one valid call per persona, deltas checked): CA@A at A → ok; CA@A naming B → `forbidden` (same body as an unknown center for a CA); S@A, M@A → `forbidden`; PA (no center role) at A and B → ok; PA at inactive X → `center_inactive` (not stored); PA at an unknown UUID → `not_found`; CA@X (inactive) → `forbidden`; revoked CA@A → `forbidden`; pending PIN → `pin_change_required`; item id of B with `centerId` A (CA@A or PA) → `not_found` (not stored), and CA@A naming B with B's item → `forbidden` (center check first, no probe); none of these stored (same key then succeeds once authorised) | PR (L) | migration |
| B10 | fn menu-concurrency: T1 holds `admin_set_center_active(A, false)` uncommitted; a `menu.rename` over HTTP waits (its backend's `pg_blocking_pids` contains T1's pid) and, after T1 commits, answers 409 `center_inactive`; the key is stored (same key replays 409) and no row or audit row is written | PR (L) | console-admin |
| B11 | pg 0053 per action: exactly one new `audit_events` row; `actor_id`, `actor_role` (`center_admin` for CA, `platform_admin` for PA), `center_id`, `object_type`/`object_id`, `reason` null, `request_id` = key; `before`/`after` **equal** (jsonb `=`) the spec table: added `null` / `{kind, code, label, sort_order, is_active:true}`; renamed `{label}` / `{label, kind, code}`; deactivated `{is_active:true}` / `{is_active:false, kind, code, label}`; reactivated `{is_active:false, sort_order}` / `{is_active:true, kind, code, label, sort_order}`; reordered (`center`/center id) `{kind, item_ids, labels, active}` old and new, arrays in `sort_order, id` order; 0 rows for every refusal, `no_change` and replay; the D-23 CHECKs hold (no banned key; a label with phone shape never reaches the row, B7). pg 0054: the rows are visible to CA@A and PA through `console_audit_events` with category `menu`; CA@B sees none | PR (L) | migration |
| B12 | pg 0053: same key + same args → the stored body byte-equal, deltas all 0 (for ok, `no_change`, `name_taken`, `state_changed`, `last_active_item`, `menu_full`: a stored refusal replays even after the cause is gone); same key + other hash → `idempotency_conflict`; not-stored refusals (`invalid_name`, `forbidden`) leave no key, so the same key with valid input succeeds. fn: replay over HTTP (same key + body → same status and body); `itemIds` permuted with the same key → 409 `idempotency_conflict` (array order is in the hash) | PR (L) | migration / console-admin |
| B13 | pg 0054: a member visit (`member_check_in`) and a guest visit (`queue_create_guest_visit`) with Ginger/Hot/Vanilla; rename Ginger → "Ginger lemon", Hot → "Warm", deactivate Vanilla (after adding Chocolate); `orders.item_label`/`temperature_label` unchanged; `staff_queue` (as S@A), `my_visits` (as M@A) and `console_audit_events` show "Ginger"/"Hot"/"Vanilla"; `tv_board(slug)` output identical before and after (anon); a new check-in after the rename carries "Ginger lemon". pw menu-effects (L): rename in the console, then the staff queue read (service-role `staff_queue` as the pool staff session) still shows the old label for the earlier visit (UX-AC-B7) | PR (L) | migration / web |
| B14 | pg 0054: as M@A, the phone's query (`menu_items` `center_id = A and is_active` order by `kind, sort_order`) loses the deactivated item and follows a reorder; `member_check_in` naming the deactivated item → `menu_item_unavailable`; `queue_create_guest_visit` naming it → `menu_item_unavailable`. pw menu-effects (L): after console deactivate/move/rename, a pool member's REST read with exactly the query of `apps/mobile/src/lib/menu.ts` l.9–16 (re-typed) returns the new set and order; `member-checkin` (`checkIn` helper) naming the deactivated item → `menu_item_unavailable`; `queue-action` `guest` naming it → `menu_item_unavailable`; with the renamed item → 200 and `tea.label` = new name. Verifier: `git diff --name-only` empty for `apps/mobile packages pnpm-lock.yaml` (NFR-7) | PR (L) | web |
| B15 | vt menu-query: `from('menu_items').select('id,kind,label,sort_order,is_active').eq('center_id', id).order('kind').order('sort_order').order('id')` exact, no `code`, no `abortSignal`; rows mapped to `{id, kind, label, sortOrder, isActive}`; error, null data or a throwing builder → null. vt menu-page: renders for the access's active center (id passed explicitly, never a fallback); no active center → "No active centers yet. Create a center to set up its menu." + "Go to Centers"; loader null → "! We couldn't load the menu." + "Try again", h1 and intro kept, no sections. pg 0054: CA@A reads every item of A incl. inactive and none of B; PA reads all. pw menu (N): fixture CA at E2E Center sees the placeholder menu in order (UX-AC-B3 first half), read-only; PA switching to E2E Center B sees B's | PR; N | web |
| B16 | pg 0055: DELETE and TRUNCATE on `menu_items` still raise (as owner); `menu_items` table privileges unchanged (anon none; authenticated, service_role SELECT only); the migration adds no policy, index, column or sequence on `menu_items` (catalog counts equal the 07-B values) | PR | migration |
| B17 | pg 0055: each of the four public functions: exactly one overload, `prosecdef`, plpgsql, returns jsonb, `proconfig` exactly `{search_path=""}`, argument names and types exactly as SQL §3–§6 (`console-admin` calls by name), EXECUTE service_role only (none for PUBLIC, anon, authenticated); `private.menu_label(text)` (sql, `provolatile = 'i'` IMMUTABLE) and `private.menu_center_check(uuid, text, uuid)` (sql, `provolatile = 's'` STABLE) (R-T2): `prosecdef = false` SECURITY INVOKER (R-T1), `proconfig` exactly `{search_path=""}`, EXECUTE service_role only (none for PUBLIC, anon, authenticated); the authenticated private EXECUTE set restated (still the 10 names); anon's definer set still exactly `{tv_board(text), tv_settings()}` (0009 l.77–83 already covers it, restated here as the 08-B line). Lock text pins (NFR-1, Risk 2, R-T8 accepted): rename/set_active/reorder bodies contain `for no key update` and no `for update` that is not `for no key update`; all four call `pg_advisory_xact_lock(8,`; none uses class 4 | PR | grants (single) |
| B18 | vt audit-menu: `auditActionLabel` for the five actions = "Menu item added" / "Menu item renamed" / "Menu order changed" / "Menu item deactivated" / "Menu item reactivated"; About "Drinks menu"; Details: "Tea flavor · Mint", "Tea flavor · Ginger → Ginger lemon", "Tea flavor · Lemon · Active → Inactive", "… · Inactive → Active", reorder swap "Tea flavor · Lemon · position 2 → 1" (same text for "Move Ginger down"), the non-swap fallback "Tea flavor · New order: Lemon, Peach, Ginger" (active items of `after` only, inactive not listed); kind words "Tea flavor" / "Tea temperature" / "Shake"; labels through `maskReasonPhones` (a label row holding `9000000999` digits is masked); output never contains `code` values or any UUID from the row; missing key → "—". `auditCategoryLabel('menu')` = "Menu"; `parseAuditParams({category:'menu'})` keeps `menu`; `CATEGORIES` includes `menu`. pw menu (L): after an add and a move at throwaway X, `/console/audit?category=menu` lists exactly those two rows with the words above; the footer link of `/console/menu` is `/console/audit?category=menu`; pw (N, read-only): the Category select's last option is "Menu" (value `menu`, after the existing options, UX §6); `?category=menu` selects it | PR; L; N | web |

### 3a. UX-AC → test map
| UX-AC | Tests | Where |
|---|---|---|
| B1 | vt console-nav new describe "console nav: Drinks menu (08-B, DB1)": entry `{kind:'link', label:'Drinks menu', href:'/console/menu', roles:['platform_admin','center_admin'], needsCenter:'Create a center first'}` (shape as in `nav.ts`), exactly one; CA labels exactly Staff, Members, Audit log, Queue, Drinks menu, Credits; PA Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, Credits; directly after Settings for PA and after Queue for CA, before Credits; without a center → disabled with hint "Create a center first" for both roles. pw (N): `/console/menu` → nav "Drinks menu" `aria-current="page"` | PR; N |
| B2 | pg 0054 (SQL decides); vt actions: `centerId` = the argument, never the `wp_active_center` cookie (mocked to another UUID) nor the first eligible center; pw menu (L): PA, page rendered for X, a second page switches the header to Y, Rename on the first page → X's item changes, Y's menu unchanged, intro names X | PR; L |
| B3 | pw menu (N): E2E Center lists Ginger, Lemon, Peach · Hot, Cold · Vanilla, Chocolate, Strawberry in `<ol>`s named "Active tea flavors, in the order members see them" (etc.); pw (L): Peach deactivated at X → under h3 "Inactive tea flavors" with "○ Inactive", Rename and Reactivate, no move buttons; vt `menu.test.ts` `compareInactive` (R-T9, API §4: ASCII-folded label by plain code-unit comparison, ties by `id`, no `localeCompare`/`Intl`): "apple" before "Banana" (mixed case; a raw code-unit sort would put "Banana" first); "Zest" before "zinger"; equal folded labels ("Mint" / "mint") ordered by `id` (both id orders tried, result follows the id, not the input order or the label case); non-ASCII after ASCII by code point ("Zest" before "Éclair", "Éclair" before "இஞ்சி"); returns 0 only for the same id; `[...].sort(compareInactive)` is stable under input permutation. vt editor: the inactive `<ul>` renders in `compareInactive` order from rows given in `sort_order` order (mixed-case input, so a plain `sort_order` or case-sensitive render fails) | PR; N; L |
| B4 | vt editor: notice text exact for 0, 1, 2, 3 missing kinds ("Shakes", "Tea temperatures and Shakes", "Tea flavors, Tea temperatures and Shakes"), dashed cards per kind; pw (L): a fresh throwaway center with no items | PR; L |
| B5 | pw menu (L): Add tea flavor → "Mint" → double click "Add" → exactly 1 server-action POST (`next-action` request watcher), toast "Mint added to tea flavors.", Mint last, focus on "Add tea flavor", 1 `menu.item_added` row and its audit page words | L |
| B6 | vt dialogs (copy, `aria-invalid`, `aria-describedby`, 0 action calls; duplicate copy uses the typed name, T-B12); pw (L) the four inputs, 0 POSTs | PR; L |
| B7 | B13 row + vt dialogs: unchanged name → "Nothing changed. Edit the name first." (`role="status"`), no call; pw (L): toast "Renamed to Ginger lemon.", focus on "Rename Ginger lemon" | PR; L |
| B8 | pw menu (L) keyboard: focus "Move Lemon up", Enter → Lemon, Ginger, Peach; focus on "Move Lemon up, already first" (`aria-disabled`, still `document.activeElement`); announcer "Lemon moved to position 1 of 3."; 1 `menu.reordered` row; member REST read returns Lemon first. vt `moveItem`: swap among active only, inactive tail in read order; up on the first / down on the last returns null or is not offered; vt editor: the action receives `itemIds` = `moveItem(...)` and `expectedItemIds` = the read order (incl. inactive) | PR; L |
| B9 | vt editor + pw (N, read-only): first/last buttons `aria-disabled="true"` with the "already first/last" names; pressing sends nothing (0 POSTs) | PR; N |
| B10 | pw menu (L): deactivate dialog (focus on title), toast, focus on h2 "Tea flavors", audit words, member read; Reactivate → last, toast, focus on "Move Lemon up", 1 `menu.item_reactivated` row | L |
| B11 | vt editor (`aria-disabled`, reason line exact "At least one tea temperature must stay active. Add or reactivate another first."); pw (L, throwaway center with Cold deactivated; E2E Center has Hot + Cold active, so not N): `aria-disabled`, reason line, 0 POSTs; direct API refusal: pg B4 row + fn `last_active_item` 409 | PR; L |
| B12 | pw menu (L): page loaded; another admin (pool CA, `console-admin` HTTP) renames Ginger; this page's rename → no second `menu.item_renamed` row, dialog closed, list shows the other name, alert "Another admin changed the tea flavors. The current list is shown; check it and try again." focused; same for a move after another admin's move. vt editor: `state_changed` and `not_found` → that alert | PR; L |
| B13 | vt dialogs (D-48): reject or `{ok:false, code:'error'}` → same key on retry; any definite answer or an edited value → new key; vt editor: move "no answer" → "! We couldn't confirm the move. Check the list and try again." and a refresh; pw (N): `context.setOffline(true)` → line "Connect to the internet to change the menu.", every write control `aria-disabled`, 0 POSTs | PR; N |
| B14 | vt editor/dialogs: one write in flight → all other write controls `aria-disabled`, presses do nothing; "Saving…", Cancel disabled, Esc ignored. pw (L): server-action POST held by `page.route` → the same, then released | PR; L |
| B15 | pw menu (L): pool CA at X, X deactivated (service role) → Rename → "Save name" → "{X} is inactive. Menu changes are not possible." + "Reload", nothing written; PA copy "… Reactivate it before changing its menu." in vt; read-failed card: vt page (B15 row) | PR; L |
| B16 | pw menu-a11y (N): TAB order per section (Add → each active row Move up → Move down → Rename → Deactivate → inactive rows → next section → Audit log link); visible focus; every control ≥ 48 px (`boundingBox`), move buttons 48 × 48; no `draggable` element | N |
| B17 | pw menu-a11y (N): regions named by h2, `<ol>` names, icon button names include the item name, glyphs `aria-hidden` (`includeHiddenElements`), exactly one `aria-live` region besides the toast | N |
| B18 | pw menu-a11y: axe 0 serious/critical on the page (N, E2E Center), with Add, Rename and Deactivate dialogs open then Cancel (N: no write), and the empty, inactive, offline and error states (L / routed); dialog focus start, trap, Esc, return; contrast of the lime notice and `aria-disabled` fill | N; L |
| B19 | pw menu-a11y (N): 1280, 768, 360 px: rows stack at 360, "Add …" full width, no horizontal scroll, targets ≥ 48 px | N |
| B20 | vt editor: a kind with 50 rows (active + inactive) → its "Add …" `aria-disabled`, focusable, `aria-describedby` → "This list is full: 50 shakes, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead." (per kind words), press opens nothing; 49 rows → enabled; other kinds unaffected. vt dialogs: `menu_full` answer → the same sentence as a focused dialog alert, primary stays `aria-disabled`, Cancel closes and refreshes. pw menu (L): throwaway center, 48 active + 2 inactive shakes via `ops_upsert_menu_item` → the disabled state, 0 POSTs; 49 shakes + Add dialog open, a pool CA adds the 50th over `console-admin` → "Add" → alert, no `menu.item_added` row from this page, after Cancel the full state | PR; L |

### 4. console-admin (fn `console-admin-menu.test.ts`, L)
- Shape, refused **before SQL** (400 `invalid_request`, and no `idempotency_keys` row for the key, read with the service role): `menu.add` with `kind` `'Tea'`, `'tea_flavor '`, `7`, `null`, missing; `centerId` not a UUID; `label` `5` / `null`. `menu.rename`: `itemId` bad, `expectedLabel` missing or non-string. `menu.deactivate`/`reactivate`: bad ids. `menu.reorder`: bad `kind`; `itemIds` not an array, `[]`, 51 UUIDs, a non-UUID element, the same UUID twice in different case; same for `expectedItemIds`. A bad kind never yields 500.
- Status mapping: ok 200 per action with the API §2 body; `invalid_name` 400 (from SQL, a 41-char label); `forbidden` 403 (staff, CA of another center); `pin_change_required` 403; `not_found` 404; `center_inactive` 409 (PA at an inactive throwaway); `name_taken` 409 with `itemId`; `no_change` 409; `state_changed` 409; **`last_active_item` 409 with `kind`; `menu_full` 409 with `kind`, `limit:50`** (the three new `STATUS` entries); `idempotency_conflict` 409; token-less 401 `unauthorized`.
- D-32: every label sent in this file carries a run marker (`E2E menu <runId>`); the last case scans the local functions log (the `console-admin-adjust.test.ts` functions-log case) for the marker and for test phones/PINs: 0 hits.
- Data: throwaway centers `e2e-tmp-<runId>-<n>` with `TEST_MENU` (`checkinCenter`, `test-utils/checkin.ts` l.48); actors: a pool CA `+91 90000 6xxxx–9xxxx` (no membership needed, never deleted) per center, the fixture PA only at throwaway centers, throwaway `5xxxx` users for staff and pending-PIN. No fixture center and no fixture wallet is touched.

### 5. Concurrency (fn `menu-concurrency.test.ts`, L, direct Postgres on the local stack only)
Each case holds T1 on its own connection, starts T2 (HTTP or a second connection), polls `pg_blocking_pids(T2 pid)` every 50 ms, then ends T1. "Not blocked" = T2 answers while T1 is still open and T1's pid never appears in T2's blocking pids.
1. **Check-in during a menu write (NFR-1, the architect's case):** T1 runs `admin_rename_menu_item` on Ginger (and, separately, `admin_set_menu_item_active(false)` on it, and `admin_reorder_menu_items` on the kind) and stays open; a pool member's `member-checkin` naming Ginger → 200 while T1 is open, not blocked, `tea.label` = the **old** label (MVCC); T1 commits; the next check-in carries the new label (rename) or answers `menu_item_unavailable` (deactivate).
2. **Guest visit during a menu write:** same with `queue-action` `guest` (pool staff) → 200, not blocked.
3. **Menu write during a check-in:** T1 runs `member_check_in` naming Ginger and stays open (holds `FOR KEY SHARE` on the menu rows and center `FOR SHARE`); `menu.rename` / `menu.deactivate` of Ginger over HTTP → 200 while T1 is open, not blocked.
4. **Menu writes serialise per center and kind:** T1 holds a rename at A/`tea_flavor`; a reorder at A/`tea_flavor` waits (T1 in blocking pids), then answers `state_changed` if T1 changed the order, else ok; a write at A/`shake` and at B/`tea_flavor` is not blocked.
5. **AC-B10:** §3 row B10.
Every visit started here is ended in `finally` through the real writer (staff cancel without refund); every T1 is rolled back or committed in `finally`; connections closed.

### 6. Down script (sh `08b_down.test.sh`, CI db job, local stack only)
1. Guard first: DB URL must be `127.0.0.1`/`localhost`, else fail before any psql call. `supabase db reset --version 20261215000002` (07-B M5); snapshot F07B = the whole-catalog fingerprint of `public` + `private` (the 07b_down query); non-vacuity: none of the six 08-B functions exists.
2. Up: M 1701 `psql -1 -f` + `migration repair --status applied`; the six functions exist; data through the real functions as owner at a center created by the script (menu via `ops_upsert_menu_item`): add, rename, deactivate, reorder (4 `menu.*` audit rows), one member check-in with the renamed item.
3. Down (`psql -1 -f` of `down/20261217000001_admin_menu.down.sql`): the six functions gone; catalog = F07B; every `menu_items` row (labels, `sort_order`, `is_active`, codes), the 4 `menu.*` audit rows, the visit and its orders unchanged; `ops_upsert_menu_item` still works.
4. Re-up M 1701 over that data → succeeds; snapshot F08B; a new add works.
5. `migration repair --status reverted` + `supabase db reset --version 20261217000001` → catalog = F08B; final plain `supabase db reset` with an object check. Test data: pgTAP-style personas `+91 90000 070nn` staff / `+91 90000 670nn` member (pool, D-38), stack reset after.
**CI step (R-T3, option (a); its own builder step, never batched, D-44):** `.github/workflows/ci.yml` `db` job gains exactly three additions after the 07-B lines (`ci.yml` l.148–151, l.162 pattern): (1) step "Migration test 08-B downs" running `bash supabase/tests/migrations/08b_down.test.sh 2>&1 | tee test-results/db-migrations-08b.tap; test ${PIPESTATUS[0]} -eq 0`; (2) step "Re-disable wp-* cron jobs after Migration test 08-B downs (local stack only; 05 A21b)", identical to l.150–151; (3) in "TAP to JUnit", `if [ -f test-results/db-migrations-08b.tap ]; then npx --yes tap-junit@5 -i test-results/db-migrations-08b.tap -o test-results -n junit-db-migrations-08b.xml || true; fi`. **How the CI step itself is proven:** a workflow step cannot be red-tested in advance: before it exists the sh test does not run at all, so its red is "not run", not a failing line. If the planner orders the CI step before M 1701, the sh test then shows a real red (step 2 fails: migration file missing) and the tester records it; in either order the CI step's own proof is on the builder's green run: the verifier checks in that run's `db` job that a step named "Migration test 08-B downs" appears, runs `08b_down.test.sh`, emits its TAP lines (non-vacuity line of step 1 plus steps 2–5 all `ok`) and passes, that the re-disable step follows it, that `junit-db-migrations-08b.xml` is in the artifact, and that the diff of `ci.yml` is exactly those three additions (no other line changed).

### 7. Smoke (prod-safe, `--grep @smoke --no-deps`; append to `smoke.spec.ts`, the `queue_create_guest_visit` case at l.363 as model)
- `@smoke anon rpc/<fn> is refused, nothing executed` × 4 (`admin_add_menu_item`, `admin_rename_menu_item`, `admin_set_menu_item_active`, `admin_reorder_menu_items`, with a syntactically valid body of nil UUIDs): status ∈ {401, 403, 404}, body not an array, no `ok` key, `code` ∈ {`42501`, `PGRST202`}. **Green on arrival** (PGRST202 before M 1701; 42501 after), recorded as pins, not red evidence.
- `@smoke signed-out /console/menu → /login` (proxy; pin, green on arrival).
- No anon REST row for `menu_items` is added (exists: 04 smoke).

### 8. Nightly
- **Reconciliation: no impact.** Menu writes touch no ledger, visit, order or audit row the parts 1–7 check (`menu.*` rows are not `credit.*`, `visit.guest_created` or `visit.*`). No new part (Out of scope).
- **Timing: no new gate** (NFR-2). T7 (`member_check_in`) and the guest path read `menu_items` as before.
- **(a) history / drift:** the new version is picked up by `migration-history-check.sh` with no change. Hosted default privileges may grant EXECUTE on new functions; M 1701 revokes explicitly and pgTAP 0055 pins the local ACLs; any hosted ACL drift shows in `db diff --remote` (report).
- **Hosted test rows:** pw N cases only read (E2E Center / E2E Center B menus, the Category option, a11y, offline); fn menu files are not in `regression.yml`; `dev growth report` unchanged. 0 hosted menu writes (T-B6).

### 9. Existing tests that change (owner approval; nothing else)
| # | Test (file:line) | Change | Ruling |
|---|---|---|---|
| 1 | `apps/web/lib/console-nav.test.ts:128–129` | `CA_LABELS` = `['Staff', 'Members', 'Audit log', 'Queue', 'Drinks menu', 'Credits']`; `PA_LABELS` = `['Centers', 'Staff', 'Members', 'Audit log', 'Queue', 'Settings', 'Drinks menu', 'Credits']`. The cases at l.141, l.151, l.158 read them unedited (the l.141 title text goes stale, outside the approval). The new describe is an addition, not an edit | **DB1 (owner 16 Dec)** |
| 2 | `scripts/tests/regression-wiring.test.sh:202–206, 254–258` (case 12, `ci.yml` job `db`) | l.254–256: the migration-test list gains `08b_down` (`… 07_down, 07b_down, 08b_down`), check title "the 8 migration-test steps", count `= 7` → `= 8`; l.257–258: title `(= 8)` → `(= 9)`, `-a "$n_cron" = 8` → `= 9`; the header comment above the check (l.202–206) gains one line: "08-B spec §9 #2, owner ruling Q-P1 (a), 16 Dec: 08b_down added, 7 -> 8 migration-test steps and 8 -> 9 switch-offs". Nothing else in case 12 changes (every per-step check still applies to each switch-off step; every other job keeps exactly one). Caused by B4's `ci.yml` `db` step "Migration test 08-B downs" + its cron re-disable step (R-T3); the 07-B precedent is #14 of the 07-B spec. The new 08-B wiring cases (`DOWN08B_RE` / `PIPE08B_RE`) are additions, not edits | **Owner ruling Q-P1 (a), 16 Dec** (~20:00 IST, relayed by the orchestrator; architect F-6) |

**L-1 sweep: exact-set and catalog pins 08-B could break, all checked; green under the spec as written (builder must keep them so; verifier checklist):**
- pgTAP `0009_grants_02.test.sql:69–74` (no public definer EXECUTE for PUBLIC/authenticated), `:77–83` (anon definer set exact), `:84–89` (service_role on every public definer): need the four revokes/grants of spec "Grants".
- `0009:94–100`, `0028:171–177`, `0037:213–219` (authenticated private EXECUTE set exact, 10 names): green only if both private helpers **revoke from PUBLIC** (a new function is PUBLIC-executable by default, so authenticated would gain it) — the spec's `revoke … from public, anon, authenticated` does this.
- `0009:110–114` (no private function EXECUTE for anon or PUBLIC): same revoke.
- `0009:115–123` (trigger functions): no trigger function added.
- `0022:149–157`, `:188–196`, `0028:162–164`, `0047`, `0052:48–57`: per-name overload/attribute pins of other functions; no name reused (`admin_*_menu_*` are new).
- `0028` `ops_upsert_menu_item` attributes and grants; `seed-center-menu.test.ts`, `seed-fixtures.test.ts`: unchanged (FR-8, DB11).
- `0029_menu_reads_04`, `0030_isolation_05`: menu RLS unchanged (no policy change).
- `0037:221–` view coverage guard: no view added.
- `audit_events` action CHECK `^[a-z_]+\.[a-z_]+$` (M 0102 l.11): the five action names match; `audit_reason_required` lists none of them (reason null is valid).
- `migrations/03…07b_down.test.sh`: every catalog comparison is taken at a pinned `--version` (`07b_down.test.sh:458–466`), so a later M 1701 does not change them; final full resets only check that their own objects exist.
- vt `audit-copy.test.ts:60–75, 475–498` (iterates its own action list and category map), `audit-query.test.ts:130–141` (`'menu'` not in the "unknown" list), `audit-filters-props.test.ts`, `ops-pages.test.ts:954` (`category=center` link): unaffected by an added category.
- pw `audit-log.spec.ts:524, 540, 661, 707, 912`, `audit-log-a11y.spec.ts:194` (checked option or control order only, never the full option list): unaffected by the "Menu" option.
- pw `console-shell.spec.ts` nav names (`'Staff'` exact, `/Staff/`, `/Members/`, `'Centers'`): "Drinks menu" matches none; no test selects a role `button` or `link` named "Menu" (the shell button keeps its name).
- vt `console-nav.test.ts:63–118` (Audit log after Members and before Credits; Queue after Audit log; Settings after Queue for PA; Credits last and the only "soon"): all true with "Drinks menu" after Settings.
- vt `console-dialogs-redirect.test.ts:27–34`, `adjust-dialog-keys.test.ts:27–30` (explicit `@/app/console/actions` mock factories): the new actions are not imported by the components they render.
- `packages/domain/src/errorCopy.test.ts:109` (exact `ERROR_CODES`): unchanged (DB9; `last_active_item`, `menu_full` web-local).
- `e2e/tv-*.spec.ts`, check-in and guest specs, Maestro `checkin.js`: read fixture menus only; 08-B writes menus only at throwaway centers.
**Totals:** 2 existing-test edits (#1, DB1; #2, Q-P1 (a)). 0 conditional. No test weakened, skipped or deleted.

### 10. Red reasons by planned step type (D-44 handoff lines)
| Step type | Expected red (CI job) | Not acceptable as red |
|---|---|---|
| migration (single): pg 0053, 0054 | `db`: each case not ok with `{"raised":"42883"}` (function does not exist) from its wrapper; the file runs to `finish()` | a syntax error, a prelude failure, an abort |
| grants (single): pg 0055 | `db`: the per-function lines not ok (`missing`); restated 0009-style lines green on arrival (listed) | as above |
| down (sh 08b) | `db`: step 2 fails (migration file missing), visible only once the CI step exists; before that the file does not run, so the proof is the CI-step check in §6 (step appears, runs the file, passes) | guard or reset failure |
| CI step (`ci.yml`, R-T3) | none possible in advance (a workflow step has no red); proven on the green run per §6: step "Migration test 08-B downs" present and passing, re-disable step after it, `junit-db-migrations-08b.xml` produced, diff = the three additions | step absent, or passes without running `08b_down.test.sh` |
| console-admin (single): fn menu files | `functions`: `menu.*` is an unknown action → 400 `invalid_request` where 200 / 403 / 404 / 409 is expected; the shape cases and token-less 401 green on arrival (listed); concurrency cases fail on the 400 | DB connection or setup errors |
| vt pure modules (menu, menu-copy, menu-query) | `unit`: "Cannot find module '@/lib/menu…'" from each `load()` | type or syntax errors |
| vt actions / codes | `unit`: missing export guard "08-B addMenuItem not built"; `consoleAdmin` maps `last_active_item` to `error` (assertion diff) | — |
| vt components / page / audit-menu | `unit`: missing component module; `auditActionLabel('menu.item_added')` = "Other change" (diff) | jsdom setup error |
| vt nav | `unit`: the new describe and the DB1-edited cases fail ("Drinks menu" absent) | — |
| pw menu / effects / a11y | `web e2e`: page guard "08-B menu page not built" (`/console/menu` 404, h1 missing) | sign-in, fixture or psql errors |
| smoke appends | green on arrival (pins) | — |

### 11. Flags for the owner / architect / designer (T-B) — all answered 16 Dec (spec "Architect rulings on the Test strategy flags"; rows above aligned)
- **T-B1 — answered (R-T1): security invoker; AC-B17 reworded; row B17 pins `prosecdef = false`.** (AC-B17 vs SQL §1–§2): AC-B17 says the two private helpers are "likewise" (read as SECURITY DEFINER), but SQL §1–§2 declare them security invoker ("no definer needed"). Tests assert **invoker**, `search_path ''`, EXECUTE service_role only. Architect to confirm or correct AC-B17's wording.
- **T-B2 — answered (R-T2): confirmed; row B17 pins `provolatile` i / s.** (volatility pins): tests pin `menu_label` IMMUTABLE and `menu_center_check` STABLE as written. Confirm.
- **T-B3 — answered (R-T3): option (a); `ci.yml` db job +3 additions as its own builder step; §6, §10 rows.** (down test needs a CI step): `08b_down.test.sh` runs only if `ci.yml`'s `db` job gets one more step (l.149 pattern). The spec lists `.github/workflows/**` as "Not touched", and CI changes are never batched (D-44). Options: (a) add the step as its own builder step (recommended; same as 03–07b); (b) no sh test, down covered only by the verifier reading the file (weaker). Architect/owner to choose; plan to list the file.
- **T-B4 — answered (designer 5adf673; architect removed the API §6 note):** (copy gaps, spec Risk 9): `menu_full` sentence (Add button description + dialog alert, UX-AC-B20) and the fallback "{Kind} · New order: {active labels}"; §3 rows B18/B20 use them. Spec API §6 still says "designer to confirm the words": architect to drop that note.
- **T-B5 — answered (R-T5): `lower(x collate "C")`, ASCII fold only on every environment; "Café"/"CAFÉ" are two items (documented limitation); row B6 aligned.** (non-ASCII case folding): AC-B6 is tested with "Café"/"CAFÉ". Under a `C` collation `lower()` folds ASCII only; under `C.UTF-8` / `en_US.UTF-8` it folds É. Architect to confirm `datcollate`/`datctype` on the local stack and hosted (if `C`, either accept ASCII-only folding (owner) and the case changes to a documented limitation before it is written, or the SQL uses a different fold).
- **T-B6 — answered (R-T6): accepted as owner default (standing instruction 16 Dec); read-only N cases only, §8 unchanged.** (no hosted menu writes): hosted dev gets read-only N cases only; no fn file joins `regression.yml`. A menu write is first exercised on a hosted stack in the owner's staging check (arch change 7). Alternative: a reusable hosted center `e2e-menu-n` and a `regression.yml` change. Recommend accepting read-only hosted coverage.
- **T-B7 — answered (R-T7): accepted as owner default (standing instruction 16 Dec); no `mobile-e2e` run for 08-B, row B14 as written.** (no Maestro): no mobile change; AC-B14 is proven by the phone's exact query over REST plus `member-checkin`/`queue-action` HTTP (L). The real-phone view is the manual staging check. Owner to confirm no `mobile-e2e` label run is needed for 08-B.
- **T-B8 — answered (R-T8): accepted; row B17 pins as written.** (lock text pins): pg 0055 pins `for no key update` / class 8 by regex on `prosrc`, as the spec asks the verifier to check the text. It is a plan-choice pin, so a correct but differently written lock (e.g. a CTE) would need a test change; the behaviour itself is proven by fn §5.
- **T-B9 — answered (R-T9): `compareInactive` in `lib/menu.ts`; §3a row B3 has the Vitest cases.** (inactive list order): UX §2b sorts inactive rows "by name (A→Z)" with no comparator named; tests use ASCII names with distinct first letters. Designer to name the comparator if mixed case or non-ASCII order matters.
- **T-B10 — answered (5adf673)** — `no_change` is listed for rename, (de/re)activate and reorder only.
- **T-B11 — answered (no objection in the rulings; tests use the typed name, trimmed, as UX-AC-B6).** (typed vs stored name in duplicate copy): UX-AC-B6 shows the typed name ("ginger"); tests use the typed name, trimmed.

### 12. Fast-lane batches (proposal; the planner decides)
- **Single (never batched):** M 1701 behaviour (pg 0053, 0054); grants (pg 0055); down (sh test); the `ci.yml` step as its own single builder step (R-T3, never batched); `console-admin` (fn console-admin-menu, menu-concurrency).
- **W1 (vt, pure):** menu, menu-copy, menu-query, console-admin-menu-codes, audit-menu.
- **W2 (web UI):** console-actions-menu, menu-editor, menu-dialogs, menu-page, the nav edit + describe, pw menu, menu-effects, menu-a11y, smoke appends.

### 13. Testability IDs (builder adds exactly these as `data-testid`; no ARIA props)
| ID | Element | Screen |
|---|---|---|
| `menu-announcer` | the visually hidden polite announcer | Drinks menu |
| `menu-notice` | the not-orderable notice `<p>` (only when shown) | Drinks menu |
| `menu-inactive-{kind}` (e.g. `menu-inactive-tea_flavor`) | the inactive `<ul>` of each kind | Drinks menu |
| `menu-alert-{kind}` | the section alert slot (`role="alert"`) | Drinks menu |
| `menu-empty-{kind}` | the dashed empty / no-active card | Drinks menu |
Sections, lists, rows, buttons, dialogs and fields are found by role, name and label (UX-AC-B16/B17 require those anyway).

## Architect rulings on the Test strategy flags (16 Dec)
Answers to Test strategy §11. The technical sections above are amended to match (AC-B6, AC-B17, SQL §1–§4, API §4, API §6, Existing code affected, Risks 5 and 9). The tester adjusts its own §3/§11 rows; no test exists yet, so nothing is edited to pass.

| R | Flag | Ruling |
|---|---|---|
| R-T1 | T-B1 helpers invoker or definer | **Security invoker**, as SQL §1–§2. AC-B17's "likewise" meant the grants only; reworded. Both are called only from the four definers (which run as the owner) and are EXECUTE service_role only, so a definer adds nothing. Tests assert `prosecdef = false`, `search_path ''`, EXECUTE service_role only. |
| R-T2 | T-B2 volatility | **Confirmed:** `menu_label` IMMUTABLE (argument-only string tests), `menu_center_check` STABLE (reads tables). Pins as written. |
| R-T3 | T-B3 down test CI step | **Option (a).** `.github/workflows/ci.yml` moves from "not touched" to Existing code affected for exactly three `db`-job additions (08-B down step, its cron re-disable step, its TAP-to-JUnit line), as its **own builder step, never batched** (D-44 CI change; owner default under the standing instruction). The planner lists the file and the step; the sh test and the step land in the usual tester → builder order. |
| R-T5 | T-B5 collation | **Duplicate detection uses `pg_catalog.lower(x collate "C")` on both sides: ASCII fold only, on every environment.** Evidence: the repo pins no locale (`supabase/config.jsonc` sets only `major_version` 17; no migration sets a collation); the CI stack's default collation is linguistic, not C (03 A4, run 47272783651, sorted `credit_ledger_notes` before `credit_ledger:`); hosted dev's `datctype` is not recorded in any doc and could not be read from this session [Uncertain]. A plain `lower()` would therefore fold "É" on one environment and maybe not on another; the explicit `collate "C"` removes that dependency without an ICU collation. The web mirrors it (`foldLabel`, ASCII only). **AC-B6 tests:** "Ginger" vs "ginger" / " GINGER " → `name_taken`; **"Café" vs "CAFÉ" → both accepted (two items), the documented limitation**; "Café" vs " Café " (exact after trim) → `name_taken`. Same cases for `sameLabel` in vt. (The 02 index `centers_name_lower_key` keeps its default `lower()`; not changed by 08-B.) |
| R-T8 | T-B8 lock text pins | **Accepted.** The lock form is a spec decision (Risk 2, NFR-1), so a text change is a spec change anyway; pg 0055 pins: the rename, set-active and reorder bodies contain `for no key update` and no `for update` that is not `for no key update`; all four contain `pg_advisory_xact_lock(8,`; none uses class 4. The behaviour stays proven by fn §5 (every PR, local stack). |
| R-T9 | T-B9 inactive list comparator | **`compareInactive` (API §4):** ASCII-folded label by plain code-unit comparison, ties by `id`; no `localeCompare`/`Intl`. Test with mixed case ("apple" before "Banana") and an id tie-break for equal folded labels; non-ASCII labels sort after ASCII by code point. |
| — | API §6 "designer to confirm the words" | Removed: 5adf673 settled "{Kind} · New order: {active labels}". |
| R-T6 | T-B6 no hosted menu writes | **Accepted (owner default under the standing instruction 16 Dec).** Hosted dev gets read-only N cases; no fn file joins `regression.yml`; the first hosted menu write is the owner's staging check (architecture change 7). |
| R-T7 | T-B7 no Maestro | **Accepted (owner default under the standing instruction 16 Dec).** No `mobile-e2e` label run for 08-B; AC-B14 is proven by the phone's exact menu query over REST and the `member-checkin` / `queue-action` calls (L); the real-phone view is the manual staging check. |

## Decisions (owner 16 Dec)
Owner decisions in chat, 16 Dec ~19:30 IST, applied to this spec and to `ux-08b.md`. Q- ids are this spec's, UX-B ids are `ux-08b.md` §9. The owner may reverse any of them at the spec gate.

| D | Spec / UX id | Decision (owner 16 Dec) | Rejected (why) |
|---|---|---|---|
| DB1 | Q-4 = UX-B1 | Nav item **"Drinks menu"** → `/console/menu`, after Settings and before "Credits · soon", both admin roles, disabled "Create a center first" without an active center. The owner approved changing the two full nav-list constants in `lib/console-nav.test.ts` (l.128–129) to include it | spec's "Menu" after Queue (clashes with the shell's narrow-screen "Menu" button, `ConsoleShell.tsx` l.46, and moves the 08-A order assertions); Queue tab, center detail, Settings tab (`ux-08b.md` §1) |
| DB2 | UX-B2 (a) | Each Move up / Move down saves at once with one `menu.reordered` audit row. The API stays `menu.reorder` with the full id list per kind; the UI sends one move as a new full order (API §4 `moveItem`) | reorder mode with "Save order" (unsaved state, leave-page guard); a per-item `menu.move` SQL action (two rows per call, still needs the order check) |
| DB3 | UX-B3 (a) | Confirm dialog only on Deactivate; Reactivate is one press | both direct; both confirmed |
| DB4 | Q-2 (a) = UX-B5 (a) | The last active item of a kind cannot be deactivated: 409 `last_active_item` (UI also `aria-disabled` with the reason line) | allow with a warning (one click stops every check-in and guest visit) |
| DB5 | Q-3 (a) = UX-B6 (a) | Duplicate labels refused, case-insensitive after trimming, within center and kind, inactive included: 409 `name_taken {itemId}` | active only; allow duplicates |
| DB6 | UX-B7 (a) | A reactivated item goes to the end of its kind (`sort_order` = max + 1; AC-B3, SQL §5) | old `sort_order` (the spec draft's AC-B3; lands in a meaningless place after other moves) |
| DB7 | Q-6 (a) (overrides UX-B8) | At most **50 items per kind, inactive included**: 409 `menu_full {kind, limit:50}` | no cap in the UI (UX-B8); 100; no cap |
| DB8 | Q-7 (a) (overrides UX-B4 (a)) | Audit log readable labels in 08-B: new category **"Menu"** (`menu`, own filter option in `AuditFilters`) plus five action names (`ux-08b.md` §6 words). No view or index change: the view's category expression already yields `menu` | category "Centers and settings" (needs a view replace in the migration and files menu rows under centers); "Other change" until later |
| DB9 | Q-1 (a) | `last_active_item` and `menu_full` are web-local (`MENU_LOCAL_CODES`); no `packages/**` change, Android E2E cache stays warm | `@wp/domain` codes (cold APK build); reuse misleading codes |
| DB10 | Q-5 (a) | Writes at an inactive center refused for everyone (`center_inactive`) | platform admins prepare menus before reactivation |
| DB11 | Q-8 (a) | `ops_upsert_menu_item` and `seed-center-menu.ts` unchanged (unaudited seed tooling; owner on staging/prod, Claude on local/dev) | system audit row (changes a 04 function and its tests); revoke (breaks seeds and tests) |
| DB12 | names | Where `ux-08b.md` marked a name "(proposed)" and this spec differs, this spec's name wins; `ux-08b.md` is edited to match (table below), nothing else in the UX changed | — |

**Name reconciliation applied to `ux-08b.md`:**
| UX proposal | Spec name (used in both files) |
|---|---|
| `menu.move {direction}` | `menu.reorder {kind, expectedItemIds, itemIds}` (one move = new full order) |
| `menu.set_active {active}` | `menu.deactivate` / `menu.reactivate` |
| `menu.rename {expectedLabel, label}` | same, `menu.rename {itemId, expectedLabel, label}` |
| `menu_changed` | `state_changed` (no payload; the page re-reads) |
| `noop` | `no_change` |
| `duplicate_name` | `name_taken` |
| `invalid_label` | `invalid_name` |
| audit `menu.item_moved` | `menu.reordered` (`object_type` `center`) |
| console read tie-break `label` | `id` |
| audit link `?category=center` | `?category=menu` |

Not a decision, recorded for later: staff cannot mark an item "out of stock" from the phone at peak (O-5 keeps menu writes to admins). If the pilot needs it, it is a later item.

## Answers to the UX draft (`ux-08b.md` §10)
1. **Actions and codes:** as API §1–§2 (names per DB12). Every write is `console-admin`, D-22, one audit row, idempotent; `no_change` writes no row.
2. **Code generation:** confirmed, server-side slug with numeric suffix, never shown (SQL §3 (6)).
3. **Order model:** confirmed, positions shown are 1-based among active items. A move renumbers the whole kind 0…n−1 in one statement (SQL §6 (6), only changed rows updated); the audit `before`/`after` carry `item_ids`, `labels` and `active`, from which the audit view derives positions (API §6).
4. **Sort-order uniqueness among active items: confirmed.** Every 08-B write keeps `sort_order` distinct within a center and kind, active and inactive: add = max + 1, reactivate = max + 1 (DB6), reorder = 0…n−1, deactivate and rename keep it; the > 999 case renumbers first. So the phones' `order by kind, sort_order` never sees a new tie. A tie written by tooling (`ops_upsert_menu_item`) is ordered by `id` in the console and in the reorder check, and the next move renumbers it away. No unique index (rejected in D-66: could fail `db push` on data written by tooling).
5. **Item id in rename and move responses: confirmed.** Rename answers `{ok, itemId, label}`, deactivate/reactivate `{ok, itemId, isActive, sortOrder}`, reorder `{ok, kind, itemIds}`, add `{ok, itemId, …}`. The page re-focuses the moved or renamed item's button by id after the refresh (it also holds the id itself, so focus never depends on the answer of a replay).
6. **Throwaway centers in tests: confirmed.** Menu writes in Playwright, Deno and pgTAP only at throwaway centers (`createThrowawayCenter` / `e2e-tmp-*`, or a center created inside the pgTAP transaction), never at `e2e-center` / `e2e-center-b` (check-in, guest and Maestro `checkin.js` depend on Ginger/Hot/Vanilla) and never at hosted dev fixture centers. `docs/test-data.md` gains the line.
7. **Expected values with each write (concurrency): confirmed, per action.** Rename sends `expectedLabel` (stored label ≠ it → `state_changed`). Reorder sends `expectedItemIds`, the full kind as read (`sort_order, id`); a different current order or set → `state_changed`. Deactivate / reactivate: the requested state is the expectation (already in that state → `no_change`, toast "No change"); they do not compare the label, so a deactivate after another admin's rename still deactivates the same item (identity is the id, and the confirm dialog named it). Add sends nothing extra (`name_taken` and `menu_full` cover races). In every case `no_change` is checked before `state_changed`, so a lost-answer retry with a new key from a stale page reads as done rather than as a conflict.
8. **`ops_upsert_menu_item`** stays for seeds (DB11); the console never calls it.
9. **No mobile or `packages/**` change:** confirmed (NFR-7, DB9).
10. **ui-reference addition** (reorder buttons pattern): orchestrator/owner applies on main; not an architecture.md item.

## Risks & areas of concern (ranked)
1. **A rename changes meaning, not just spelling.** Renaming "Ginger" to "Peach" keeps the id and code, so future orders say "Peach" while the code says `ginger`. Old orders keep "Ginger" (snapshot), and the audit row records the change. Mitigation: designer copy ("To offer a different drink, add it and turn the old one off"); codes are never shown. [Certain: no reader groups by item in R1]
2. **Lock choice is load-bearing (NFR-1).** A `FOR UPDATE` instead of `FOR NO KEY UPDATE` on a menu row would make check-ins wait behind a menu write. Mitigation: the spec names `for no key update` in every function; the functions concurrency case; verifier checks the text. [Likely]
3. **Test interference.** A menu e2e that renames or deactivates a fixture center's item would break check-in, guest and queue tests running in parallel, locally or on hosted dev. Mitigation: throwaway centers only (Test strategy inputs). [Certain: fixture menus are shared]
4. **Nav test change (DB1, owner approved 16 Dec).** Only the two constants change; any further edit to `console-nav.test.ts` needs a new owner ruling. [Certain]
5. **Case-insensitive compare folds ASCII only (R-T5).** `lower(… collate "C")` makes the rule the same on CI, dev, staging and prod whatever their database ctype; "Café"/"CAFÉ" or Tamil text in two spellings are two labels. Accepted under the owner default: menus are short and the admin sees both in one list; a later fold (ICU) would be a function change only, no data change. [Certain]
6. **Character counting.** SQL counts code points, JS `.length` counts UTF-16 units; the web helper uses `[...s].length` so emoji or rare scripts are not refused early. [Certain]
7. **Tooling bypass.** `ops_upsert_menu_item` stays unaudited and ignores the class-8 lock, the 50 cap and the label rules beyond the CHECK. Accepted: service-role only, run by the owner or Claude on dev (production-gate hook). [Certain]
8. **08-A merged** (#122, main 5893c09, merged into this branch at 4785c04): the overlap files (`nav.ts`, `actions.ts`, `supabase-server.ts`, `console-nav.test.ts`) are now 08-B's base; no rebase risk left. [Certain]
9. **`menu_full` copy:** resolved by the designer (5adf673, UX-AC-B20), as were the reorder Details fallback words (API §6). [Certain]
10. **Reorder audit reads the swap one way.** "Move Ginger down" and "Move Lemon up" are the same change and both read "Lemon · position 2 → 1" (API §6). True, but not always the button pressed. [Certain]

## Out of scope (08-B)
Counters and plan templates (Later) · per-item prices, stock or availability windows · staff "out of stock" from Android · item images · moving items between kinds or centers · deleting items · bulk import · changing codes · a nightly timing gate or reconciliation part for menus · any change to `ops_upsert_menu_item`, seeds, mobile or `packages/**`.

## Sizing
≈ 3.5–4 working days after the spec gate [Likely; from 07-A's `ledger.adjust` path, which had the same shape plus ledger rules]: migration + pgTAP 1 · `console-admin` + functions tests 0.5 · web read, page and dialogs 1.5 · audit copy 0.25 · reviews and CI waits 0.5. Steps that are never batched (D-44): the migration, the grants check, the `console-admin` change. Cut first if it slips: audit copy (Q-7 (b)), then reorder by buttons only for flavours (keep the API for all kinds).
