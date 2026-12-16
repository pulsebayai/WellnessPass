# Spec 08-B: Audited menu and flavour configuration
Intent: ./intent.md (approved, owner 16 Dec 2026 ~12:00 IST; 08-B scope fixed by **O-5**) · Status: **draft, reconciled (owner decisions applied)** · Date: 2026-12-16 (reconciled 16 Dec ~19:30 IST)
Drafted by sdlc-architect (technical sections). UX: designer, [`ux-08b.md`](./ux-08b.md), merged below (names reconciled to this spec). Owner decisions: see "Decisions (owner 16 Dec)". Test strategy: tester, next (placeholder below).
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
- **AC-B6 Duplicates.** Adding or renaming to a label that equals, case-insensitively after trimming, the label of another item of the same center and kind, active or inactive, answers 409 `name_taken` with that item's `itemId` and writes nothing (Q-3 (a)). The same label in another kind or another center is allowed.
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
- **AC-B17 Grants.** The four new public functions are SECURITY DEFINER, `search_path ''`, EXECUTE for `service_role` only (none for `public`, `anon`, `authenticated`); the two private helpers likewise. anon's definer set stays exactly `{tv_board(text), tv_settings()}`; authenticated's private EXECUTE set is unchanged.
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
Returns the trimmed label, or null when it breaks any rule of the `menu_items.label` CHECK [Certain: M 0610 l.19–20], so a valid result can never raise 23514 on insert or update. Security invoker (no definer needed).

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
`user_center_ids` returns only non-revoked roles at active centers and nothing while a PIN change is pending [Certain: M 0101 l.127–137]. So a center admin at an inactive or unknown center gets `forbidden` (no oracle); a platform admin gets `center_inactive` / `not_found` (the M 1202 l.174–181 pattern). Security invoker; it runs as the calling definer's owner. The array form follows the "Top-level center filters" rule.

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
  - else `v_clash` := id of the item at `(p_center_id, p_kind)` with `pg_catalog.lower(label) = pg_catalog.lower(v_label)` (oldest `created_at`, then `id`) → if found `{"ok":false,"code":"name_taken","itemId":v_clash}`;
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
- **(5)** center `FOR SHARE`; advisory lock `(8, hashtext(p_center_id::text || ':' || v_item.kind::text))`; re-read `v_item` with `for no key update`. Stored refusals in order: `center_inactive`; `v_item.label = v_label` → `no_change`; `v_item.label <> p_expected_label` → `state_changed`; another item (`id <> p_item_id`) at the same center/kind with `lower(label) = lower(v_label)` → `name_taken {itemId}`.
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
- `sameLabel(a, b)` — `a.toLowerCase() === b.toLowerCase()` (client hint for `name_taken`; SQL `lower()` decides).
- `moveItem(rows: MenuRow[] /* one kind, read order */, itemId: string, dir: 'up' | 'down'): string[]` — returns the new full order of that kind: the active items in read order with `itemId` swapped with its active neighbour, followed by the inactive items in read order (`sort_order, id`). Used by Move up/down; `expectedItemIds` is the same rows' ids in read order. (Inactive items carry no visible position; putting them last is invisible to members and keeps active positions = list positions.)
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
`web/lib/audit-copy.ts` (words from `ux-08b.md` §6): `ACTION_LABELS` + `menu.item_added` "Menu item added", `menu.item_renamed` "Menu item renamed", `menu.reordered` "Menu order changed", `menu.item_deactivated` "Menu item deactivated", `menu.item_reactivated` "Menu item reactivated"; About "Drinks menu"; `CATEGORY_LABELS` + `menu: 'Menu'`; Details from allow-listed keys only (`kind` word, `label`, old → new label, `is_active`, `item_ids`/`labels`/`active` for positions), labels through `maskReasonPhones`, never `code` or ids. **Reorder Details rule:** rank the active items of `before` and `after` (1-based); if exactly two active items changed rank and they swapped adjacent places (every console move), show the one that moved up: "Tea flavor · Lemon · position 2 → 1" (a "Move Ginger down" press is the same change and reads as Lemon moving up). Any other shape (tooling-free, only reachable by a direct API call) shows "{Kind} · " + the new active order, labels joined ", " (designer to confirm the words). `web/lib/audit-query.ts` `AuditCategory` and `CATEGORIES` + `'menu'`; `web/components/console/AuditFilters.tsx` `CATEGORIES` + Menu. No view or index change. Existing audit tests stay green: they iterate their own action list and category map [Certain: `lib/audit-copy.test.ts` l.60–75, l.475–498; `lib/audit-query.test.ts` l.130–141 (`'menu'` is not in its "unknown" list)].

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
| `sdlc/product/architecture.md` | D-66 and the lines below, after the owner gate (08-B holds the architecture lock) |
Not touched: `packages/**`, `apps/mobile/**`, the lockfile, `ops_upsert_menu_item`, `scripts/seed-*.ts`, `.github/workflows/**`, every view and policy.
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
*Placeholder for the tester (after the UX merge).*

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
5. **Case-insensitive compare depends on the database collation** for non-ASCII labels (Tamil text, accents). `lower()` under the Supabase default collation handles Unicode letters [Likely]; the web hint uses `toLowerCase()`; SQL decides.
6. **Character counting.** SQL counts code points, JS `.length` counts UTF-16 units; the web helper uses `[...s].length` so emoji or rare scripts are not refused early. [Certain]
7. **Tooling bypass.** `ops_upsert_menu_item` stays unaudited and ignores the class-8 lock, the 50 cap and the label rules beyond the CHECK. Accepted: service-role only, run by the owner or Claude on dev (production-gate hook). [Certain]
8. **08-A merged** (#122, main 5893c09, merged into this branch at 4785c04): the overlap files (`nav.ts`, `actions.ts`, `supabase-server.ts`, `console-nav.test.ts`) are now 08-B's base; no rebase risk left. [Certain]
9. **`menu_full` has no UX copy yet.** `ux-08b.md` was written with UX-B8 "no cap"; DB7 sets 50. The designer adds the `menu_full` copy (and confirms the reorder Details fallback words, API §6) before the tester writes the copy assertions. [Certain]
10. **Reorder audit reads the swap one way.** "Move Ginger down" and "Move Lemon up" are the same change and both read "Lemon · position 2 → 1" (API §6). True, but not always the button pressed. [Certain]

## Out of scope (08-B)
Counters and plan templates (Later) · per-item prices, stock or availability windows · staff "out of stock" from Android · item images · moving items between kinds or centers · deleting items · bulk import · changing codes · a nightly timing gate or reconciliation part for menus · any change to `ops_upsert_menu_item`, seeds, mobile or `packages/**`.

## Sizing
≈ 3.5–4 working days after the spec gate [Likely; from 07-A's `ledger.adjust` path, which had the same shape plus ledger rules]: migration + pgTAP 1 · `console-admin` + functions tests 0.5 · web read, page and dialogs 1.5 · audit copy 0.25 · reviews and CI waits 0.5. Steps that are never batched (D-44): the migration, the grants check, the `console-admin` change. Cut first if it slips: audit copy (Q-7 (b)), then reorder by buttons only for flavours (keep the API for all kinds).
