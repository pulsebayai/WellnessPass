# Spec: Shake ice ("With ice" / "Without ice")
Intent: ./intent.md (approved, owner 22 Dec 2026 12:19 IST; Q-1..Q-8 binding) · UX: ./ux.md (designer, draft 22 Dec) · Status: **approved (owner, 22 Dec 2026 18:26 IST, "approve 10 spec with recommendations": designer Q-1..Q-4 (a) — heading "Shake ice", single ice item shown preselected, no ice on cancel sheet, ice on waiting-for-tea card; O-1 all 14 extra existing-test edits incl. the tester's five; O-2..O-7 (a); D-68)** — was draft (architect technical sections, 22 Dec 2026; facts read on `feat/10-shake-ice` at 33101b9 = main da660fa with 09 and 13 merged) · Release: R1.1 (batch R1.1-B, before 12)
Roles: the architect wrote every section except "UX flows & screens" (designer, `ux.md`) and "Test strategy" (tester, after merge). Exact on-screen strings are the designer's (ux.md §6); this spec fixes data, contracts, grants, codes and the test-edit list.
Locks: 10 takes the **schema lock and the architecture lock** from 09 at 09's close-out (owner Q-8: architecture-lock order 09 → 10 → 12 → 11; the orchestrator records it in roadmap.md on main). No migration and no architecture.md edit is made before that.

## Summary of the design
- **DB (two migration files, schema lock):** M1 adds enum value `shake_ice` to `menu_item_kind` (own file, committed before use; D-63 precedent). M2 adds `orders.ice_id/ice_code/ice_label` (nullable, FK to the centre's menu item), widens `orders_shape` (tea: no ice; shake: ice all-null or all-set), checks the ice item's kind in `orders_before_insert`, freezes the ice columns in `orders_before_update`, replaces `member_check_in` and `queue_create_guest_visit` with one new trailing argument `p_ice_id uuid default null`, exempts `shake_ice` from `last_active_item` in `admin_set_menu_item_active`, and appends `ice_label` to `staff_queue`, `staff_unserved_visits` and `my_visits`.
- **Rule "offered ⇒ required":** a centre *offers* ice while it has ≥ 1 active `shake_ice` item. Then every new shake order (member or guest) must carry one active ice item of that centre; otherwise ice must be absent. Checked inside the two definer functions under the centre `FOR SHARE` lock; a violation answers the existing stored code `menu_item_unavailable` (designer note 1), so old app bundles show "That choice isn't available now. Choose another." and re-read the menu. The shape (all-or-nothing, tea never) and the kind/centre are DB constraints/triggers.
- **Additive answers:** the 200 body's `shake` object and the audit row's `after` gain ice keys **only when ice was chosen**, so every no-ice check-in and guest create answers and audits byte-identically to today (all existing body/audit pins stay green).
- **Functions:** `member-checkin` accepts optional `iceId`; `queue-action` `guest` accepts optional `iceId` (7 or 8 keys); `console-admin` accepts kind `shake_ice`. Missing `iceId` = null (Q-6).
- **Clients:** mobile JS only (EAS Update): ice group on Order and Guest sheet, `{shake} · {ice}` on the staff shake card, waiting-for-tea card and member Shake card. Console: fourth Drinks-menu section "Shake ice", left out of the missing-kinds notice. TV, `tv_board`, console Queue monitor and daily counts: unchanged.
- **No backfill** (Q-5): no centre offers ice until an admin adds items in the console; until then every screen and answer is as today.

## User stories & acceptance criteria (technical; UX-ACs are the designer's, ux.md §7)
Stories: (S1) as a member I choose how my shake is served so staff do not ask at the counter; (S2) as staff I add a guest with the same choice; (S3) as staff I see the choice on the shake cards; (S4) as an admin I offer, rename, reorder and withdraw ice options per centre, audited; (S5) as the owner I know a shake at an ice centre always records its ice choice and old orders never change.

Fixture terms: **Ice-2** = centre with active `shake_ice` items "With ice", "Without ice"; **Ice-1** = one active ice item; **No-ice** = no active `shake_ice` item (every existing fixture centre).

**Database**
- **AC-1 (enum).** After M1, `enum_range(null::public.menu_item_kind)` = `{tea_flavor,tea_temperature,shake,shake_ice}` (enum order); USAGE on the type unchanged (authenticated, service_role). M1 re-applied over a type that holds the value is a no-op.
- **AC-2 (columns).** After M2, `public.orders` has `ice_id uuid null`, `ice_code text null`, `ice_label text null` (appended, attnum after every existing column), FK `orders_ice_fk (ice_id, center_id) → menu_items (id, center_id) ON DELETE RESTRICT`; table grants, RLS policies and indexes on `orders` unchanged; existing rows have all three null.
- **AC-3 (shape).** `orders_shape` (same name) refuses with 23514: a tea order with any ice column set; a shake order with only one or two of the three set. It accepts a shake with all three null or all three set. All 04 shape cases still hold (0024 l.238–266 green unedited).
- **AC-4 (kind).** `orders_before_insert` refuses (23514 `orders: item kind`) a shake order whose `ice_id` names a menu item of another kind or another centre (the FK already refuses another centre: 23503). Tea rules unchanged.
- **AC-5 (frozen).** An UPDATE that changes `ice_id`, `ice_code` or `ice_label` raises 42501 (`orders: only state, state_changed_at and queued_at may change`); state transitions unchanged.
- **AC-6 (check-in, No-ice).** At a No-ice centre, `member_check_in` without `p_ice_id` (9 positional args, or named without it) behaves byte-identically to today: same codes, same 200 body keys and values, same audit `after` keys; the shake order has null ice columns. With a non-null `p_ice_id` → stored `{ok:false, code:'menu_item_unavailable'}`, nothing written but the idempotency row.
- **AC-7 (check-in, Ice-2).** With `p_ice_id` = an active ice item of the centre → 200; the shake order stores that item's id, code and label; the 200 body's `shake` object additionally holds `iceId` and `iceLabel`; the `visit.checked_in` audit `after` additionally holds `ice_code` (no label, D-23 codes-only pattern). With `p_ice_id` null, an inactive ice item, an ice item of another centre, or a non-ice item id → stored `menu_item_unavailable`; no visit, order, ledger or audit row.
- **AC-8 (check-in, Ice-1).** As AC-7 with the single item; the server never picks ice for the client (preselection is the app's, ux.md §1.3); null → `menu_item_unavailable`.
- **AC-9 (guest).** `queue_create_guest_visit` follows AC-6..AC-8 exactly (same refusals, same ice columns on the guest's shake order, `shake.iceId`/`shake.iceLabel` in the 200 only with ice, `ice_code` in the `visit.guest_created` audit `after` only with ice); authZ, token, lock order and every other code unchanged.
- **AC-10 (order of checks).** The ice check runs in the existing "menu" step after the claim and after the state-dependent codes (center_inactive, membership_paused, active_visit_exists, no_credits for members; center_inactive for guests); so those codes win over an ice problem, and an ice problem is stored like every `menu_item_unavailable`.
- **AC-11 (snapshot, D-46).** After an admin renames, reorders or deactivates an ice item, earlier orders keep their `ice_code`/`ice_label`; `staff_queue`, `staff_unserved_visits` and `my_visits` show the snapshot.
- **AC-12 (last item).** `admin_set_menu_item_active(…, p_active => false)` on the only active `shake_ice` item of a centre → 200, item inactive, one `menu.item_deactivated` audit row; for the other three kinds `last_active_item` is unchanged. Add, rename, reorder, cap 50 (`menu_full`), `name_taken`, `state_changed`, class-8 lock and audit shape apply to `shake_ice` exactly as to the other kinds (no other function body changes).
- **AC-13 (views).** `staff_queue` and `staff_unserved_visits` have 25 columns: the 24 current ones unchanged in name, type and order, then `ice_label text` (the shake order's `ice_label`); `my_visits` has its 17 current columns unchanged, then `ice_label text`. `security_invoker = true` and the view grants (SELECT authenticated + service_role; nothing for anon) unchanged; row sets unchanged.
- **AC-14 (grants).** Exactly one overload each of `public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)` and `public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)`: plpgsql, SECURITY DEFINER, `search_path=""`, returns jsonb, last argument `p_ice_id` with default null, EXECUTE service_role only (none for PUBLIC, anon, authenticated). The old signatures no longer exist. The anon definer set stays exactly `{tv_board(text), tv_center(text), tv_settings()}`.
- **AC-15 (concurrency).** Lock order unchanged (check-in: key → membership → centre FOR SHARE → (stale close) → token class 4; guest: key → centre FOR SHARE → class 4). An admin deactivating the last ice item and a check-in with that item interleave as the 08-B shake case does: either the check-in reads the item active and commits with it, or reads it inactive and answers `menu_item_unavailable`; never a 500, never a shake without ice at a centre whose ice was offered *at the check-in's menu read*.
- **AC-16 (down).** The M2 down refuses (55000) while any `orders.ice_id is not null`; otherwise it restores the 09 catalog (functions, triggers, constraint, views verbatim with grants; columns dropped); M1 down is a no-op (enum values cannot be dropped).

**Edge Functions and domain**
- **AC-17 (`member-checkin`).** Body gains optional `iceId`: absent or null → no ice; a UUID → forwarded as `p_ice_id`; anything else → 400 `invalid_request` before any SQL. The RPC call carries `p_ice_id` only when `iceId` is a UUID. Status mapping unchanged (`menu_item_unavailable` → 409, as today). Request hash = body as sent (D-48), so a body with `iceId: null` and one without it hash differently; each client is consistent.
- **AC-18 (`queue-action` guest).** `validateQueueRequest` accepts the 7 current guest keys with or without an 8th key `iceId` (null or UUID; anything else → `invalid_request`); every other action keeps its exact key set; the 07-B "extra key" refusals (visitId, orderId, reason, refund, centerSlug, scanToSubmitMs, name) unchanged. The RPC call carries `p_ice_id` only when `iceId` is a UUID.
- **AC-19 (`console-admin`).** `menu.add` and `menu.reorder` accept `kind: "shake_ice"`; every other kind check unchanged.
- **AC-20 (domain).** `MENU_ITEM_KINDS` = `['tea_flavor','tea_temperature','shake','shake_ice']`; `STAFF_QUEUE_COLUMNS` = the 21 current names + `'ice_label'` last; `validateOrderSelection` rules and results unchanged (ice is not a domain rule: it depends on the centre's menu, checked by SQL); `OrderSelection` and the guest `QueueRequest` gain optional `iceId?: string | null`; `scripts/sync-domain.sh` copies stay byte-equal.

**Clients**
- **AC-21 (mobile requests).** The updated app always sends `iceId` in the check-in and guest bodies: the chosen item's id, or `null` when the centre offers no ice (D-48 "send every key").
- **AC-22 (mobile reads).** The staff queue and Not served reads select `STAFF_QUEUE_COLUMNS` (now with `ice_label`); the visit status read keeps `select=*` and reads `ice_label`; `ice_label` null/absent renders exactly as today (ux.md §3, §4).
- **AC-23 (no native change).** `mobile-native-unchanged` green; no change to `apps/mobile/package.json`, `app.json`/`app.config.*`, `eas.json`, the lockfile or native folders.
- **AC-24 (console).** `/console/menu` shows four sections in enum order; the missing-kinds notice ignores `shake_ice`; audit Details shows kind word "Shake ice" (copy: ux.md §5, I13–I18).
- **AC-25 (unchanged surfaces).** `tv_board`, `tv_settings`, `tv_center` bodies and grants unchanged (0050 md5 pins for them green); the console Queue monitor and daily counts code unchanged; nightly reconciliation parts 1–7 unchanged and green.

## Functional requirements (technical)
- **FR-1** Migrations M1 and M2 and their downs exactly as in "Data model changes".
- **FR-2** `@wp/domain` (`packages/domain/src/checkin.ts`, `queue.ts`) per API; `scripts/sync-domain.sh` re-run (copies to `supabase/functions/_shared/`).
- **FR-3** `member-checkin`, `queue-action`, `console-admin` per API; redeployed after `db push`.
- **FR-4** Mobile: `OrderScreen.tsx`, `GuestVisitSheet.tsx`, `QueueOrderCard.tsx`, `WaitingForTeaCard.tsx`, `VisitStatusScreen.tsx`, `lib/checkin.ts` (payload type), `lib/supabase.ts` (row types), `lib/queue.ts` (only if it holds its own column list or row mapping) per ux.md; "offered" = the menu read (`lib/menu.ts`, unchanged) holds ≥ 1 `shake_ice` item.
- **FR-5** Web: `lib/menu-copy.ts` (`MENU_KIND_WORDS.shake_ice`), `components/console/MenuEditor.tsx` (fourth section via `MENU_ITEM_KINDS`, help text, empty states, missing-kinds filter excludes `shake_ice`, no last-active disabling for `shake_ice`, I18 paragraph), `lib/audit-copy.ts` (kind word), `app/console/actions.ts` (no code change expected: `isMenuKind` reads `MENU_ITEM_KINDS`; listed for the type widening only).
- **FR-6** No change to `scripts/menu-default.ts` (Q-5); fixture change per O-6 (a): `e2e-center-ice` with `MENU_DEFAULT` + two ice items, no membership, role or ledger row.

## Non-functional requirements
- **Performance.** Check-in and guest create add at most one primary-key read (`menu_items` by id) or one `exists` probe on index `menu_items_center_kind (center_id, kind, sort_order)`; both < 1 ms. **T7 (`member_check_in` DB p95 ≤ 50 ms) and T8 (`member-checkin` HTTP p95 ≤ 1.5 s) unchanged in limit and method**: T7's 9-positional-argument call (`scripts/tests/volume-timing.test.sh` l.831) resolves to the new function through the default and `vol-a` offers no ice, so it measures the same path plus one index probe. T10/T14 (`staff_queue`): one more column from the already-joined shake order, no new join. T12, T15, T16, T17 unchanged. No new nightly gate.
- **Integrity.** Ice columns are a snapshot (D-46), immutable after insert (trigger), shape-checked (CHECK), kind/centre-checked (trigger + FK); "offered ⇒ required" is checked in the two definer functions (see Risks R-2 for why not in a constraint).
- **Security / privacy.** No new grant, policy, function exposed to clients or anon read. Ice labels are menu text, not personal data; the audit stores the code only. Members see their own orders' ice label (existing RLS on `orders` / `my_visits`); staff see their centres' (D-56).
- **Accessibility.** Text, never colour or icon (ux.md rule 13); touch targets unchanged.
- **Compatibility.** Hermes/APK 1.1.0 unchanged (JS only). Old bundles keep working at No-ice centres (see Backward compatibility).
- **Cost.** One E2E APK cold build (mobile + `packages/**` change), ≈ 40 min once.

## UX flows & screens
(designer: see ux.md)

## Data model changes
Schema lock: 10 (R1.1 order 09 → 10 → 12 → 11), taken at 09's close-out. Two files; version numbers are fixed here so later features order after them.

### M1 `supabase/migrations/20261222000001_shake_ice_kind.sql` (exact)
```sql
-- 10-M1: menu item kind 'shake_ice' (10 spec, intent Q-1 (a), owner 22 Dec 2026). Own file: the value must be committed
-- before M2 uses it (trigger and function bodies). No data, no grant change (USAGE on the type is unchanged).
-- `if not exists`: the M1 down cannot drop the value, so 02_app_role.test.sh (downs, then `supabase migration up`)
-- re-applies this file over a type that still holds 'shake_ice' (07-M1 A-R1 precedent).
alter type public.menu_item_kind add value if not exists 'shake_ice';
```

### M2 `supabase/migrations/20261222000002_shake_ice_orders.sql` (contents, in this order)
Header comment: feature, spec, D-68 (proposed), lock order unchanged, no sequence (A-37: nothing to revoke), no new advisory class, no new helper.

**Part 1 — columns, FK, shape**
```sql
alter table public.orders
  add column ice_id uuid,
  add column ice_code text,
  add column ice_label text,
  add constraint orders_ice_fk foreign key (ice_id, center_id)
    references public.menu_items (id, center_id) on delete restrict;
alter table public.orders drop constraint orders_shape;
alter table public.orders add constraint orders_shape check (case kind
    when 'tea' then temperature_id is not null and temperature_code is not null and temperature_label is not null
                    and ice_id is null and ice_code is null and ice_label is null
                    and state in ('queued','preparing','served','completed','cancelled')
    when 'shake' then temperature_id is null and temperature_code is null and temperature_label is null and not surprise
                    and (ice_id is null) = (ice_code is null) and (ice_id is null) = (ice_label is null)
                    and state in ('locked','queued','preparing','served','cancelled') end);
```
No index on `orders.ice_id` (as `temperature_id`: menu rows are never deleted and their keys are immutable, so the FK's reverse check never runs). The re-added CHECK validates existing rows (all ice null → pass); `orders` is small on every environment.

**Part 2 — `private.orders_before_insert()`**: `create or replace`, the 07-B body (20261215000001 l.50–86) verbatim with exactly these edits: declare `v_ice_kind public.menu_item_kind;`; after the temperature lookup add
```sql
  if new.ice_id is not null then
    select mi.kind into v_ice_kind from public.menu_items mi
     where mi.id = new.ice_id and mi.center_id = new.center_id;
  end if;
```
and replace the shake branch of the kind test `or (new.kind = 'shake' and v_item_kind is distinct from 'shake')` with
```sql
     or (new.kind = 'shake' and (v_item_kind is distinct from 'shake'
                                 or (new.ice_id is not null and v_ice_kind is distinct from 'shake_ice')))
```
Same attributes (plpgsql, invoker, `search_path ''`); re-state `revoke execute … from public, anon, authenticated, service_role`.

**Part 3 — `private.orders_before_update()`**: `create or replace`, the 05 body (20261210000001 l.103–137) verbatim except the identity tuples on both sides of `is distinct from` gain `new.ice_id, new.ice_code, new.ice_label` / `old.ice_id, old.ice_code, old.ice_label` right after the temperature columns; message unchanged. Re-state the revoke.

**Part 4 — `public.member_check_in`**: `drop function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer);` then `create function public.member_check_in(…, p_scan_to_submit_ms integer, p_ice_id uuid default null)` with the 05 body (20261210000002 l.723–911) verbatim except:
1. declare `v_ice_code text; v_ice_label text;`
2. in the menu block, after the shake `select`, insert
```sql
  if p_ice_id is not null then
    select i.code, i.label into v_ice_code, v_ice_label from public.menu_items i
     where i.id = p_ice_id and i.center_id = v_center.id and i.kind = 'shake_ice' and i.is_active;
  end if;
```
and extend the refusal test to
```sql
  if v_tea_id is null or v_temp_code is null or v_shake_code is null
     or (p_ice_id is not null and v_ice_code is null)
     or (p_ice_id is null and exists (select 1 from public.menu_items i
                                       where i.center_id = v_center.id and i.kind = 'shake_ice' and i.is_active)) then
```
(body of the `if` unchanged: stored `menu_item_unavailable`).
3. the shake order insert lists `…, surprise, ice_id, ice_code, ice_label)` and values `…, false, p_ice_id, v_ice_code, v_ice_label)`.
4. the audit `after` expression becomes `jsonb_build_object(…unchanged…) || case when p_ice_id is null then '{}'::jsonb else jsonb_build_object('ice_code', v_ice_code) end`.
5. the 200 body's `'shake', jsonb_build_object('orderId', …, 'label', v_shake_label)` becomes that object `|| case when p_ice_id is null then '{}'::jsonb else jsonb_build_object('iceId', p_ice_id, 'iceLabel', v_ice_label) end`.
Header comment of the function block: signature change (drop + create, so no overload), default keeps 9-argument callers (T7, pgTAP) working, conditional keys keep no-ice answers byte-identical. Grants:
```sql
revoke execute on function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)
  to service_role;
```

**Part 5 — `public.queue_create_guest_visit`**: `drop function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid);` then `create function` with `…, p_shake_id uuid, p_ice_id uuid default null` and the 07-B body (20261215000002 l.21–147) verbatim except edits 1–5 of Part 4 applied identically (insert values use `null` user as today; audit action `visit.guest_created`). Grants as Part 4 for `(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)`.

**Part 6 — `public.admin_set_menu_item_active`**: `create or replace` (same signature, attributes, grants re-stated), the 08-B body (20261217000001 l.272–372) verbatim except the `last_active_item` branch condition gains one line:
```sql
  elsif not p_active
        and v_item.kind <> 'shake_ice'
        and not exists (select 1 from public.menu_items mi
                         where mi.center_id = p_center_id and mi.kind = v_item.kind and mi.id <> p_item_id
                           and mi.is_active) then
```
The body keeps `for no key update`, class 8 and no class 4 (0055 lock-text pins green). The other three admin menu functions are not touched.

**Part 7 — views** (`create or replace`, columns appended only; `security_invoker` and grants re-stated):
- `public.staff_queue` and `public.staff_unserved_visits`: the 07-B text (20261215000002 l.453–491) verbatim plus `, s.ice_label as ice_label` after `v.kind as visit_kind`.
- `public.my_visits`: the 07-A text (20261212000002 l.422–434) verbatim plus `, s.ice_label as ice_label` after the `refunded` column.
```sql
revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;
revoke all on public.my_visits from anon, authenticated, service_role;
grant select on public.my_visits to authenticated, service_role;
```
`private.queue_visit_extras`, `console_audit_events`, `ledger_history`, `tv_board`, `tv_center`, `tv_settings`, `close_stale_visits`, `day_close_visit`, `close_visit`, `visits_check_complete`, `credit_ledger_reserved_types`, `ops_upsert_menu_item` and every RLS policy: **not touched**.

### Grants summary after M2
| Object | PUBLIC | anon | authenticated | service_role |
|---|---|---|---|---|
| `member_check_in(…, integer, uuid)` (new signature) | — | — | — | EXECUTE |
| `queue_create_guest_visit(…, uuid, uuid)` (new signature) | — | — | — | EXECUTE |
| `admin_set_menu_item_active` (unchanged signature) | — | — | — | EXECUTE |
| `orders_before_insert`, `orders_before_update` (trigger fns) | — | — | — | — |
| `staff_queue`, `staff_unserved_visits`, `my_visits` | — | — | SELECT | SELECT |
| `orders` (new columns covered by the unchanged table grant) | — | — | SELECT | SELECT |

### Down scripts (dev/staging only; never prod)
- `down/20261222000002_shake_ice_orders.down.sql` (run first):
  1. Guard: `do $$ begin if exists (select 1 from public.orders where ice_id is not null) then raise exception '10-M2 down refused: orders hold ice choices; fix forward (05 F1)' using errcode = '55000'; end if; end $$;`
  2. `drop view public.my_visits, public.staff_unserved_visits, public.staff_queue;` then recreate each verbatim from 07-A (my_visits, 20261212000002 l.422–434) and 07-B (both staff views, 20261215000002 l.453–491) with their grants (create or replace cannot remove a column; no object depends on the three views, checked by 07b_down).
  3. `drop function public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid);` + 07-B function verbatim with grants. Same for `member_check_in` (10 args dropped, the 05 9-arg body and grants restored verbatim).
  4. `admin_set_menu_item_active` 08-B body verbatim with grants; `orders_before_update` 05 body; `orders_before_insert` 07-B body (with their revokes).
  5. `alter table public.orders drop constraint orders_shape;` + the 04 `orders_shape` text verbatim (20261206000001 l.69–73); `alter table public.orders drop constraint orders_ice_fk, drop column ice_label, drop column ice_code, drop column ice_id;`
  Effect: `shake_ice` menu items stay (never deleted, D-38); after the down the restored 08-B function applies `last_active_item` to them again and check-in ignores them (ice cannot be ordered). One-way once an environment holds an ice order (guard). Emergency stop without a down: deactivate every ice item in the console (no schema change).
- `down/20261222000001_shake_ice_kind.down.sql`: comment (Postgres cannot drop an enum value; it stays unused; M1 re-applies as a no-op) + `select 1;`.
- **Down test (owner decision O-4):** recommended `supabase/tests/migrations/10_down.test.sh` (tester; 08b/09 pattern): local-only guard; `db reset --version 20261221000001`; fingerprint F09; up M1+M2 (`psql -1 -f` each) + `migration repair --status applied`; catalog diff = exactly the objects above; an ice check-in on a throwaway centre, then down refused (55000) with rows unchanged; a fresh reset to the up state without ice orders, down M2 + M1 → catalog = F09 except the retained enum value; re-up; `repair --status reverted` + `db reset --version 20261222000002` → F10; final full reset with an object check by **name** (not signature, so 11/12 do not have to edit it). CI: one step in `ci.yml` job `db` after `09_down`, then the cron re-disable pattern, plus its TAP→JUnit line (builder; CI change: single step, never batched).

### Environments, deploy, nightly, release
- **Deploy order** (per environment): `db push` (M1, M2) → functions (`member-checkin`, `queue-action` with `--no-verify-jwt`; `console-admin`) → web → EAS Update. Order matters only for the reads: new mobile JS selecting `ice_label` from `staff_queue` before `db push` would get 400 (column missing), which deploy.yml's order prevents. Functions before DB are safe at No-ice centres because they omit `p_ice_id` when `iceId` is null (AC-17/18).
- **Nightly:** (a) history/drift: arrives by `db push`, no drift. (b) T7/T8 unchanged; no new gate. Reconciliation unchanged (part 7 guest checks count orders, not their columns).
- **Prod smoke:** no new row (no new public function name; `rpc/member_check_in` and `rpc/queue_create_guest_visit` were never anon-callable and the 07-B guest row stays as is with the new name resolution: anon → 4xx). The existing rows stay green.
- **Release checklist rows (R1.1, staging):** the owner adds "With ice" and "Without ice" to the staging test centre in `/console/menu` and orders a shake with each on a real phone (member) and as a guest (staff), sees `Vanilla · With ice` on the staff card and the member card at 320 dp / 200 % font; deactivates one ice item → the remaining one is preselected; deactivates both → no ice group. Metric 1 query (read-only, staging after the checklist):
  `select count(*) filter (where o.ice_id is null) as shakes_without_ice, count(*) as shakes from public.orders o where o.kind = 'shake' and o.created_at >= '<release start>' and o.center_id = '<staging test centre id>';` — expected `shakes_without_ice` = number of shakes ordered while no ice item was active (the owner notes those steps).

## API / interfaces
### `member-checkin` (body; everything else unchanged)
```
{ idempotencyKey, centerSlug, teaFlavorId, surprise, temperatureId, shakeId, scanToSubmitMs?, iceId? }
iceId: absent | null → no ice; UUID → p_ice_id; other → 400 invalid_request
200: shake = { orderId, state:'locked', shakeId, label [, iceId, iceLabel] }   (ice keys only when ice was chosen)
refusal for ice: { ok:false, code:'menu_item_unavailable' } (existing status and copy)
```
Implementation: `const iceId = optUuid(p.iceId)`; `undefined` joins the existing `invalid_request` test; the RPC args object gets `p_ice_id: iceId` only when `iceId !== null` (spread). `validateOrderSelection` call unchanged.

### `queue-action` action `guest`
```
{ action:'guest', idempotencyKey, centerId, teaFlavorId, surprise, temperatureId, shakeId [, iceId] }
```
`@wp/domain` `queue.ts`: `KEYS.guest` unchanged; new `const OPTIONAL_KEYS: Partial<Record<QueueAction, readonly string[]>> = { guest: ['iceId'] }`; the key test becomes "every required key present, and every present key is required or optional for this action"; guest branch adds `if (hasOwn(b, 'iceId') && !(b.iceId === null || isUuid(b.iceId))) return bad;`. `QueueRequest` guest variant gains `iceId?: string | null`. `queue-action/index.ts` passes `...(q.iceId ? { p_ice_id: q.iceId } : {})`. Codes and statuses unchanged.

### `console-admin`
`MENU_KINDS` local copy (index.ts l.117) = `['tea_flavor', 'tea_temperature', 'shake', 'shake_ice']`; comment l.115 updated. Responses unchanged; `last_active_item` simply never comes back for `shake_ice`.

### `@wp/domain`
- `checkin.ts`: `MENU_ITEM_KINDS = ['tea_flavor', 'tea_temperature', 'shake', 'shake_ice'] as const`; `OrderSelection` gains `iceId?: string | null` (ignored by `validateOrderSelection`, whose rules, order and results are unchanged; doc comment says ice is checked by SQL against the centre's menu). No new export (the 04 export-list test stays green).
- `queue.ts`: `STAFF_QUEUE_COLUMNS` + `'ice_label'` last (comment: "10: + ice_label, D-68; the view has 25"); guest key rule above.
- `scripts/sync-domain.sh` run; `_shared/checkin.ts` and `_shared/queue.ts` byte-equal to the package files.

### Mobile (JS only)
- Check-in payload type (`lib/checkin.ts` `CheckInPayload`): `iceId?: string | null` (optional in the type, so `checkin.test.ts:144/156` and `supabaseTimeout.test.ts:131–137` need no edit; architect ruling 22 Dec). The Order screen still always sets it (chosen id or `null`, AC-21). Guest body: `iceId` always sent.
- `StaffQueueRow` / `MyVisitRow` types (`lib/supabase.ts`): `ice_label?: string | null` (optional in the type, as the 05 appended columns).
- Display strings and preselection: ux.md §1–§4. Drinks-line builders in `QueueOrderCard.tsx` (l.395–400) and `WaitingForTeaCard.tsx` (l.71, 80) and `VisitStatusScreen.tsx` (l.112–113) append ` · {ice_label}` / `, {ice_label lower-cased}` only when `ice_label` is a non-empty string.
- `menu_item_unavailable` handling is the existing path (copy + re-read); no new code in `errorCopy`.
- **Testability IDs** (adopted from ux.md §8 / Test strategy §8; builder adds exactly these, no ARIA props): `order-ice-group` (Shake ice `ChoiceGroup`, `OrderScreen`), `order-ice-error` (its `ErrorLine` Text, I4), `guest-ice-group` (Shake ice `ChoiceGroup`, `GuestVisitSheet`), `guest-ice-error` (its `ErrorLine` Text, I7). Staff cards and the member Shake card get no new ID.

### Web console
`MENU_KIND_WORDS.shake_ice = { heading: 'Shake ice', singular: 'ice option', plural: 'ice options' }`; audit-copy `MENU_KIND_WORDS.shake_ice = 'Shake ice'`; `MenuEditor` per ux.md §5 (missing-kinds: `MENU_ITEM_KINDS.filter((k) => k !== 'shake_ice' && …)`; last-active disabling skipped for `shake_ice`). Server actions unchanged in logic (`isMenuKind` follows `MENU_ITEM_KINDS`; D-30 unchanged). Testability IDs: `menu-empty-shake_ice` (dashed empty card, existing `menu-empty-{kind}` pattern; I16/I17) and `menu-last-ice-note` (the I18 `<p>` in the Deactivate dialog).

## Existing code affected
Source (builder):
| File | Change |
|---|---|
| `supabase/migrations/20261222000001_shake_ice_kind.sql`, `…000002_shake_ice_orders.sql` | new (above) |
| `supabase/migrations/down/20261222000001_…down.sql`, `…000002_…down.sql` | new (above) |
| `packages/domain/src/checkin.ts`, `queue.ts` | kinds, `OrderSelection.iceId`, `STAFF_QUEUE_COLUMNS`, guest optional key |
| `supabase/functions/_shared/checkin.ts`, `queue.ts` | sync copies |
| `supabase/functions/member-checkin/index.ts` | `iceId` parse + conditional `p_ice_id` (l.167–185) |
| `supabase/functions/queue-action/index.ts` | header comment l.8–9; guest rpc args (l.156–163) |
| `supabase/functions/console-admin/index.ts` | `MENU_KINDS` l.115–119 |
| `apps/mobile/src/components/checkin/OrderScreen.tsx` | ice group, summary, error, payload |
| `apps/mobile/src/components/queue/GuestVisitSheet.tsx` | ice group, summary, error, body, result line |
| `apps/mobile/src/components/queue/QueueOrderCard.tsx`, `WaitingForTeaCard.tsx` | drinks line + spoken label |
| `apps/mobile/src/components/VisitStatusScreen.tsx` | Shake card line + label |
| `apps/mobile/src/lib/checkin.ts`, `lib/supabase.ts` (+ `lib/queue.ts` if it maps columns) | types |
| `apps/web/lib/menu-copy.ts`, `lib/audit-copy.ts`, `components/console/MenuEditor.tsx` | kind words, section, notice filter, last-active rule, copy |
| `.github/workflows/ci.yml` | one `10_down` step (only if O-4 (a)) |
| `scripts/seed-fixtures.ts` | O-6 (a): centre `e2e-center-ice` + default menu + two ice items (no membership, role or ledger row) |
Not changed (checked): `tv_board`/`tv_center`/`tv_settings` and `apps/web/app/tv/**`; console Queue monitor/counts (`lib/queue-monitor-*`); `scripts/menu-default.ts`, `seed-center-menu.ts`, `ops_upsert_menu_item`; `apps/mobile/src/lib/menu.ts`; `CancelSheet.tsx`; `errorCopy.ts`; any RLS policy or `private` helper.

### Existing tests that change — approved by the owner at the intent gate (Q-7)
Line numbers as verified by the tester (Test strategy §5, the definitive list).
- `packages/domain/src/checkin.test.ts:109` (+ `'shake_ice'`).
- `apps/web/lib/menu-copy.test.ts:30` (KINDS) and `:42–43` (key set).
- `apps/web/e2e/menu.spec.ts:89` (four headings).
- `supabase/tests/0028_grants_04.test.sql:181, 204` (10-arg signature; overload count 1 unchanged).
- `supabase/tests/0037_grants_05.test.sql:393–397` (10-arg signature).
- `supabase/tests/0052_grants_07b.test.sql:52, 54, 55` (guest signature strings → 9-arg; the expected string l.56 unchanged).

### Existing tests that change — **NOT** on the approved list (pending owner OK, decision O-1)
All are value swaps (V) or the new behaviour by design (B); none is loosened.
1. `supabase/tests/0028_grants_04.test.sql:197` — `proargnames` + `p_ice_id` — V.
2. `supabase/tests/0037_grants_05.test.sql:403` — attribute guard by signature — V.
3. `supabase/tests/0050_characterization_07b.test.sql:642` (diag) and `:654–655` (signature, new `md5=` literal, `args=…,int4,uuid`) — V; md5 from the first red run's diag line, the verifier checks it equals md5 of the M2 body.
4. `supabase/tests/0038_reads_05.test.sql:97` (`cols05` + `'ice_label:text'`), `:105`, `:107` ("24" → "25") — V.
5. `supabase/tests/0052_grants_07b.test.sql:92–93` — `visit_kind` keeps attnum 24 but is no longer last on the two staff views (expected string per row; `console_audit_events` stays last); the "ice_label is last" pin goes in the new file — V.
6. `supabase/tests/0029_menu_reads_04.test.sql:171–174` — `my_visits` array + `'ice_label:text'`, description — V.
7. `supabase/tests/migrations/07b_down.test.sh:463` — final full-reset check by name instead of `$GUEST_FN` — V (`GUEST_FN` at l.83 stays).
8. `packages/domain/src/queue.test.ts:153–154` (comment), `:157` (name), `:179` (+ `'ice_label'` after `visit_kind`) — V.
9. `apps/web/lib/menu-copy.test.ts:16` (local kind type + `'shake_ice'`) and `:31–35` (`WORDS` + the I15 entry), needed for `:42–43` to typecheck — V.
10. `apps/web/lib/menu-editor.test.ts:134, 137` — four headings — V.
11. `apps/web/lib/menu-page.test.ts:88` — `sections` + `'Shake ice'` — V.
12. `apps/web/e2e/menu-a11y.spec.ts:56–68` (`expectedStops` + the Shake ice section's stops) and `:111–128` (TAB walk; after Shakes the next stop is `Add ice option`, not the Audit log link) — B.
13. `apps/mobile/src/components/checkin/OrderScreen.test.tsx:26` (contract comment), `:273–281` (`SentBody` type + `iceId?: string | null`), `:525–533` and `:563–571` (exact body `toEqual` gains `iceId: null`, AC-21) — B.
14. `apps/mobile/src/components/queue/GuestVisitSheet.test.tsx:10` (comment), `:175` (`BODY_KEYS` + `'iceId'`), `:624–632` (exact body gains `iceId: null`) — B (O-2 (a)).
Unchanged on purpose (checked by the tester, Test strategy §5 "Not changed"): 0024 shape cases; 0026; 0049; 0050 (1), (3), (4); 0053–0056; the pre-10 down tests; seed-fixtures/seed-center-menu/seed-volume kind lists (menu-default unchanged); `console-actions-menu.test.ts:179`, `menu-dialogs.test.ts:172`, web test-utils `KINDS`; `audit-menu.test.ts:165–175`; mobile `checkin.test.ts:144/156` and `supabaseTimeout.test.ts:131–137` (because `CheckInPayload.iceId` is optional), `visits.test.ts`, `queue.test.ts` (mobile); the T7/pgTAP/Deno 9- and 8-argument positional calls (default); `smoke.spec.ts:363–379`; Maestro `checkin.js`/`queue.js` existing actions. `OrderScreen.test.tsx` is **not** unchanged (item 13).
If any further pinned line turns up, it comes back to the architect and owner before the `test:` commit.

## Backward compatibility
- **Old mobile bundles** (not yet on the EAS Update): send no `iceId`; at No-ice centres everything works as today; at an Ice centre check-in and guest create answer `menu_item_unavailable` ("That choice isn't available now. Choose another.") until the update arrives (Q-6). Old staff bundles select the 21 old columns and never show ice; at an Ice centre the barista would not see the choice → the owner adds ice items only after every staging/prod phone has the update (release checklist row). Prod has no members and no centre yet.
- **APK:** JS only, runtime `appVersion` 1.1.0; no new build. One cold E2E APK build in CI.
- **DB callers:** 9-argument positional/named calls (T7, pgTAP, Deno direct SQL) resolve to the new functions through `default null`. PostgREST named calls without `p_ice_id` resolve the same way.
- **Answers:** no-ice answers and audit rows are byte-identical; ice keys appear only with ice.
- **Feature 11 overlap:** 11 rewrites `staff_queue` and the staff cards and rebases on 10 (append after `ice_label`; keep I9/I10). 12 is unaffected (no shared object). 11 also edits the 0038/0052 column pins again.

## Proposed architecture changes (for architecture.md; applied in the 10 `arch:` commit after the owner spec gate and after 10 holds the architecture lock, not now)
1. **Core entities:** Order "(tea, shake; menu labels snapshotted, incl. the shake's optional ice choice `ice_*` (10, D-68); …)"; MenuItem "(per center: tea flavor, tea temperature, shake, shake ice (10, optional per center); …)".
2. **New D-68** (decision log): "Shake ice (10): menu kind `shake_ice` (own enum migration); orders carry `ice_id/ice_code/ice_label` (nullable snapshot, FK to the center's item, immutable, CHECK: tea never, shake all-or-nothing, trigger: kind `shake_ice`); a center *offers* ice while it has ≥ 1 active `shake_ice` item, and then `member_check_in` and `queue_create_guest_visit` require one active ice item of that center (`p_ice_id`, trailing, default null) and otherwise refuse ice; any violation = stored `menu_item_unavailable`; checked in the definer under the center FOR SHARE lock, not by a constraint (the offer changes over time); 200 `shake.iceId/iceLabel` and audit `ice_code` only when chosen; `staff_queue`/`staff_unserved_visits`/`my_visits` gain `ice_label`; `shake_ice` is exempt from `last_active_item` (deactivating the last = ice not offered); no backfill; TV unchanged" · Reason: owner demo feedback 21 Dec item 1 and intent Q-1..Q-6 (22 Dec) · Rejected: reuse `temperature_*` for shakes (changes a column's meaning, breaks 0024), a boolean `with_ice` (centers cannot name options), a generic `shake_option` kind (invites a second option the order cannot hold), required ice everywhere (blocks new centers and every fixture) · Accepted risks: R-1..R-4 below · Feature 10.
3. **D-46 amendment:** "**Amended 2026-12-2x (10, D-68):** the shake's ice choice is snapshotted like the other labels; renames/deactivations never change orders."
4. **D-66 amendment:** "**Amended 2026-12-2x (10, D-68):** four kinds; `shake_ice` is optional per center and exempt from `last_active_item`; the console's missing-kinds notice ignores it; everything else (cap, names, lock, audit) applies unchanged." Also replace "of all three kinds" in D-66 by "of every kind".
5. **D-56 amendment:** `staff_queue`/`staff_unserved_visits` gain `ice_label` (25th column); `STAFF_QUEUE_COLUMNS` + `ice_label`.
6. **Cross-cutting, Credits/lock-order bullet:** no change (lock order unchanged; add nothing). **Order states:** no change.
7. **Release & regression policy 3(c):** "from 10 (R1.1): the owner adds ice options to the staging test center only after every test phone has the EAS update, orders with and without ice as member and guest, checks the staff and member cards at 320 dp / 200 % font, and runs the read-only ice count query (10 spec)."
8. **Header:** dated entry for 10 (lock holder, D-68, D-46/D-56/D-66 amended).

## Risks
1. **R-1 Old bundles at an ice centre (medium, staging only now).** A phone without the update cannot order at a centre that offers ice (refused "choose another", loops) and an old staff bundle hides the choice. Mitigation: ice items added only after the update reaches every device (checklist); prod has no members.
2. **R-2 "Required while offered" is not a DB constraint (low).** It depends on other rows that change over time, so a CHECK cannot hold it and a trigger would race the same way. It is enforced in the only two order writers (definers, service_role only), and the window is the 08-B one: an admin activating the first ice item concurrently with a check-in's menu read may let that one shake commit without ice (READ COMMITTED; the menu read is not locked, by D-66 design, to keep `FOR KEY SHARE` cheap). Visible in the audit (no `ice_code`). Accepted unless the owner wants a trigger backstop (O-5).
3. **R-3 Pinned-test churn (medium).** 14 items outside the approved list (O-1). All are value swaps forced by a signature, body or appended column; refusing them means no ice on the staff card or no DB enforcement.
4. **R-4 E2E fixture choice (medium).** Putting ice on `e2e-center` would change every Maestro "Vanilla" assertion (designer note 3). Use the separate centre `e2e-center-ice` with a pool member (O-6 (a)).
5. **R-5 Feature 11 conflict (low).** Same view and card files; 10 merges first, 11 rebases.
6. **R-6 Down is one-way once ice orders exist (low).** Guarded; emergency stop = deactivate ice items (no schema change).
7. **R-7 Check-in latency (low).** One indexed probe; T7 watches it.

## Out of scope
Other shake options (sugar, size, milk), ice for tea, ice on the TV / Queue monitor / daily counts / Cancel sheet, an "out of ice" toggle on the phone, per-item prices or credits, changing past orders, seeding ice on existing centres (Q-5), a nightly reconciliation part for ice.

## Owner decisions needed (spec gate)
- **O-1 Pinned tests beyond the approved list** (the 14 items under "NOT on the approved list"). **Recommend approve** (value swaps; none weakened).
- **O-2 Guest body `iceId`:** (a) the updated app always sends `iceId` (null when no ice), per D-48 "send every key"; one test line (`GuestVisitSheet.test.tsx:175`). (b) send it only when chosen; no test edit, but two body shapes from one app version. **Recommend (a).**
- **O-3 Ice keys in answers and audit:** (a) only when ice was chosen (no edit to ~8 pinned body/audit key sets; consistent with the designer's "nothing added if the 200 has no ice label"); (b) always present (`iceId: null`, `ice_code: null`): uniform contract, ~8 more pinned edits (0026, 0049 ×2, 0050, two Deno files, audit key sets). **Recommend (a).**
- **O-4 Down test:** (a) `10_down.test.sh` + one CI step (as 06–09); (b) none. **Recommend (a).**
- **O-5 Trigger backstop for "required while offered":** (a) no, definers only (R-2); (b) also in `orders_before_insert` (a race then answers 500 instead of committing without ice). **Recommend (a).**
- **O-6 E2E fixtures for the Maestro ice flow** (architect ruling 22 Dec: the tester's version, Test strategy §6): (a) a third fixture centre `e2e-center-ice` ("E2E Center Ice", Asia/Kolkata) in `seed-fixtures.ts` = `MENU_DEFAULT` + two `shake_ice` items ("With ice", "Without ice") through `ops_upsert_menu_item`, with **no fixture membership, role or ledger row**; fixture member `+91 90000 00001` gets nothing there. The new Maestro flow orders as a **pool member** (`+91 90000 6xxxx–9xxxx`) that `scripts/checkin.js` attaches and grants at that centre (actor: fixture platform admin `…0004`; additive test-helper change). Staff cards and guest ice: jest + Deno only. Existing fixture centres' menus are untouched; the seed-fixtures centre tests filter by slug and stay green; new seed cases are additive. A script receiving service keys → single step, never batched. (b) No fixture change: Maestro does not cover ice. **Recommend (a).**
- **O-7 D-number:** record the rule as new **D-68** plus D-46/D-56/D-66 amendments. **Recommend yes.**

## Test strategy
Tester, 22 Dec 2026, read on `feat/10-shake-ice` at 76ad2e8. Every test below is written and pushed red before the builder's step (fast lane, D-44); migrations, grants, the seed script and the CI step are single steps, never batched. Hygiene (docs/test-data.md): menu labels "With ice" / "Without ice" / "Lots of ice" are menu text, not person data; every centre a test creates is `e2e-tmp-*` or the new fixture centre; every member who orders comes from the pool `+91 90000 6xxxx–9xxxx`; no test writes to a fixture wallet; no existing fixture centre's menu is changed (e2e-center / e2e-center-b stay No-ice). Prod smoke stays read-only; 10 adds no smoke row (spec "Prod smoke").

### 1. AC → test map
New files are marked **new**; "+" = new cases appended to an existing file (additive, no existing line changed). Smoke-safe = may run against prod (read-only, anon/token-less); "no" = writes or needs fixtures.

| AC | Type | File | What it proves | Smoke-safe |
|---|---|---|---|---|
| AC-1 enum | pgTAP | **new** `supabase/tests/0057_shake_ice_schema.test.sql` | `enum_range` = 4 values in order; USAGE for authenticated and service_role unchanged by M1 (PUBLIC USAGE, the Postgres default for types, is kept: M1 changes no grant, so anon also has USAGE through PUBLIC; reviewer N-2) | no (CI) |
| AC-1 re-apply | script | **new** `supabase/tests/migrations/10_down.test.sh` | M1 re-applied over a type holding the value = no-op | no (local only) |
| AC-2 columns, FK | pgTAP | 0057 | `ice_id/ice_code/ice_label` appended (attnum > every 09 column), nullable, types; `orders_ice_fk (ice_id, center_id) → menu_items(id, center_id)` ON DELETE RESTRICT; orders grants/policies/index set = 09 (by name); existing rows all-null | no |
| AC-3 shape | pgTAP | 0057 | tea with any ice column → 23514; shake with 1 or 2 of 3 → 23514 (all 6 partial combinations); shake all-null / all-set → ok; 0024 l.238–266 unedited and green | no |
| AC-4 kind | pgTAP | 0057 | shake `ice_id` → a `shake`/`tea_temperature`/`tea_flavor` item → `23514 orders: item kind`; other centre's ice item → 23503 | no |
| AC-5 frozen | pgTAP | 0057 | UPDATE of each ice column (owner, state unchanged) → 42501 identity message; a state transition on an ice order still works | no |
| AC-6 No-ice | pgTAP | **new** `0058_shake_ice_functions.test.sql`; existing 0026, 0050 (1) green unedited | 9-positional and named-without call: same body keys/values and audit `after` keys as 0050 (1); shake ice columns null; non-null `p_ice_id` → stored `menu_item_unavailable`, Δ only idempotency_keys +1 (replay returns the stored answer) | no |
| AC-7 Ice-2 | pgTAP | 0058 | active ice → 200, order stores id/code/label; body `shake` = 09 keys + `iceId`, `iceLabel`; audit `after` = 09 keys + `ice_code` (no label); null / inactive / other-centre / tea-temperature / shake / random-uuid `p_ice_id` → stored `menu_item_unavailable`, Δ visits/orders/ledger/audit = 0 | no |
| AC-8 Ice-1 | pgTAP | 0058 | single active item: chosen → 200; null → `menu_item_unavailable` (server never picks) | no |
| AC-9 guest | pgTAP | 0058 | AC-6..AC-8 matrix repeated for `queue_create_guest_visit` (8-positional call; `visit.guest_created` audit gains `ice_code` only with ice; guest shake row user null + ice columns) | no |
| AC-10 order of checks | pgTAP | 0058 | member: centre inactive / paused / active visit / 0 credits + bad ice → the state code wins (no ice code); guest: inactive centre + bad ice → `forbidden` (authorisation runs first: no active staff/center_admin role at an inactive centre, as 0049 fb4; reviewer N-2); ice refusal stored (same key replays it) | no |
| AC-11 snapshot | pgTAP | 0058 | after `admin_rename_menu_item`, `admin_reorder_menu_items`, `admin_set_menu_item_active(false)` on the ice item: the order's `ice_code/ice_label` unchanged; `staff_queue`, `staff_unserved_visits` (cancelled member visit) and `my_visits` show the snapshot | no |
| AC-12 last item | pgTAP | **new** `0059_admin_menu_ice.test.sql`; 0053/0054/0055 green unedited | deactivate the only active `shake_ice` → ok, 1 `menu.item_deactivated` row; other kinds still `last_active_item`; add/rename/reorder/reactivate/`menu_full` (51st)/`name_taken` (case fold)/`state_changed` on `shake_ice`; class-8 key per kind (`shake_ice` disjoint from `shake`) | no |
| AC-13 views | pgTAP | 0059 (+ edited 0038, 0029, 0052, see §5) | 25 / 18 columns, `ice_label text` last; `security_invoker`; grants = 09; row sets unchanged for no-ice data | no |
| AC-14 grants | pgTAP | **new** `0060_grants_10.test.sql` (+ edited 0028, 0037, 0052) | exactly one overload each, 10/9-arg signatures, `proargnames` ending `p_ice_id`, default null (`pronargdefaults = 1`), plpgsql, definer, `search_path=""`, jsonb, EXECUTE service_role only; old signatures `to_regprocedure` null; anon definer set = `{tv_board(text), tv_center(text), tv_settings()}`; trigger fns no EXECUTE for anyone | no |
| AC-15 concurrency | Deno | + `supabase/tests/functions/menu-concurrency.test.ts` (new cases) | two sessions: admin deactivates the last ice item ∥ check-in with it (both orders of commit) → 200 with ice or `menu_item_unavailable`, never 500; same for guest; class-4 / class-8 lock waits as 08-B | no |
| AC-16 down | script | `10_down.test.sh` | see §2 | no |
| AC-17 member-checkin | Deno | + `supabase/tests/functions/member-checkin.test.ts` | `iceId` absent / null → 200 at No-ice (body byte-equal to today); UUID at Ice-2 → 200 with `shake.iceId/iceLabel`; `iceId` = "x", 1, true, {}, [] → 400 `invalid_request` before SQL (no idempotency row); missing at Ice-2 → 409 `menu_item_unavailable`; same key + body with/without `iceId:null` → different hash → 409 conflict code as today | no |
| AC-18 queue-action guest | Vitest + Deno | + `packages/domain/src/queue.test.ts`; + `supabase/tests/functions/queue-action-guest.test.ts` | 7 keys ok, 8 with `iceId` null/UUID ok, bad `iceId` → `invalid_request`; `iceId` on advance/tea_done/cancel/refund → `invalid_request`; the 07-B extra-key list still refused; HTTP 200 with ice at Ice-2, 409 without | no |
| AC-19 console-admin | Deno + Vitest | + `supabase/tests/functions/console-admin-menu.test.ts`; + `apps/web/lib/console-actions-menu.test.ts` | `menu.add`/`menu.reorder` with `kind:"shake_ice"` → ok and audited; deactivate last ice → ok (no `last_active_item`); server action forwards `shake_ice` | no |
| AC-20 domain | Vitest | edited `checkin.test.ts:110`, `queue.test.ts:156–181`; + cases in both | kinds, `STAFF_QUEUE_COLUMNS` (22), `validateOrderSelection` results unchanged with an extra `iceId`; export list unchanged; sync copies byte-equal (existing `sync-domain` check) | yes (pure) |
| AC-21 mobile requests | jest-expo | + `OrderScreen.test.tsx`, + `GuestVisitSheet.test.tsx` (edited lines §5) | body always carries `iceId` (chosen id, or null at No-ice); "Try again" resends the same body | yes (unit) |
| AC-22 mobile reads | jest-expo | + `apps/mobile/src/lib/queue.test.ts` (existing select check follows `STAFF_QUEUE_COLUMNS`), + `visits.test.ts` | select includes `ice_label`; `select=*` kept for `my_visits`; null/absent `ice_label` renders as today | yes |
| AC-23 no native change | CI | existing `mobile-native-unchanged` job | — | yes |
| AC-24 console | Vitest + Playwright | + `menu-editor.test.ts`, + `menu-copy.test.ts`, + `audit-menu.test.ts`; + `apps/web/e2e/menu.spec.ts` (new `(L)` cases, throwaway centre) | 4 sections, I14 help, I16/I17 empty cards (no lime, no "!"), notice ignores `shake_ice`, no last-active disabling + I18 paragraph, audit kind word "Shake ice" | no (L cases write) |
| AC-25 unchanged | pgTAP + Playwright | 0050 (2) rows 7–8 + 0056 (tv) green unedited; queue-monitor/tv specs green; nightly reconciliation unchanged | — | tv smoke rows yes |

UX-ACs (ux.md §7): UX-AC-1–10, 22, 23 → **new** cases in `apps/mobile/src/components/checkin/OrderScreen.test.tsx` (Ice-2/Ice-1/No-ice menus as doubles; focus order, I3/I4, preselect only at open, re-read add/remove, locked tiles; 320 dp / fontScale 2 layout = `ChoiceGroup` full-width + no `numberOfLines`) and the member Maestro flow (§3) for UX-AC-1, 7, 16 on a real build. UX-AC-11–13 → `GuestVisitSheet.test.tsx` (+ Deno result line from the 200). UX-AC-14, 15, 24 → `QueueOrderCard.test.tsx`, `WaitingForTeaCard.test.tsx` (byte-identical text and labels when `ice_label` null/absent). UX-AC-16, 17 → `VisitStatusScreen.test.tsx` (+ pgTAP AC-11 for the snapshot itself). UX-AC-18–21, 25 → `menu-editor.test.ts`, `menu.spec.ts` (L), `menu-a11y.spec.ts` (TAB walk incl. the ice section, see §5 item 15). UX-AC-26 → contrast inherited (`theme-contrast.test.ts` unchanged) + a no-colour/no-icon assertion on the ice text nodes. Manual on staging (release checklist): UX-AC-22 TalkBack, UX-AC-23/24 on a real phone at 320 dp / 200 %.

### 2. Migration tests
- **M1 enum in its own file:** 0057 checks the value and order; `10_down.test.sh` applies M1 and M2 with separate `psql -1 -f` (proves M1 commits before M2 uses the value) and re-applies M1 after its no-op down.
- **M2 shape/trigger/FK/views:** 0057 (columns, CHECK, FK, insert/update triggers), 0059 (views), 0060 (grants, signatures, trigger-fn EXECUTE).
- **`10_down.test.sh`** (O-4 (a); 08b/09 pattern; local-only guard first; TAP plan fixed): reset `--version 20261221000001` → fingerprint F09 → up M1 + M2 + `repair --status applied` → catalog diff = exactly the spec objects (3 columns, FK, CHECK text, 2 trigger fns, 2 replaced fns, `admin_set_menu_item_active` body, 3 views) → on a throwaway centre (`e2e-tmp-down10`) with two ice items, one pool member check-in with ice → **M2 down refused 55000, row counts and catalog unchanged** → fresh reset to the up state with no ice order → down M2 then M1 → catalog = F09 except the retained enum value → re-up → `repair --status reverted` + `db reset --version 20261222000002` → F10 → final full reset, checked **by name** (`proname`, column names), so 11/12 never edit it. CI step after `09_down` + the cron re-disable pattern + TAP→JUnit line (builder, single CI step).

### 3. The ice rule, both writers
One matrix, run for `member_check_in` and `queue_create_guest_visit` (0058, shared `pg_temp` driver): centre states No-ice (0 items), No-ice (only inactive ice items), Ice-1, Ice-2 × `p_ice_id` ∈ {omitted, null, active ice of the centre, inactive ice of the centre, active ice of another centre, the centre's shake item, the centre's tea temperature, a random UUID}. Expected: offered ⇒ exactly "active ice of the centre" → 200, everything else → `menu_item_unavailable`; not offered ⇒ omitted/null → 200, any non-null → `menu_item_unavailable`. Every refusal: stored (replay = same answer), Δ visits/orders/ledger/audit = 0. Then AC-10 precedence rows. Deno repeats the HTTP shape at one centre per state (member-checkin, queue-action guest), not the whole matrix.

### 4. Backward compatibility
- 9-argument (member) and 8-argument (guest) positional calls everywhere stay unedited and green: 0023, 0026, 0035:149, 0044:255, 0049:74, 0050, 0051:103, 0054:387/476, `admin-sql-concurrency.test.ts:3485`, `05_down` (pre-10 versions), T7 `volume-timing.test.sh` l.831/1066.
- Old bodies without `iceId`: every existing Deno `member-checkin` / `queue-action-guest` case, Maestro `scripts/checkin.js` (`checkin` action) and the 07-B guest flows keep passing unedited at No-ice centres; new cases prove an old body at an Ice centre → 409 `menu_item_unavailable` (Q-6, R-1).
- No-ice answers byte-identical: 0050 (1) body/audit pins, 0026, 0049:342/371 and the Deno key-set pins stay unedited (O-3 (a)). If the owner picks O-3 (b), ~8 more pins change and come back for approval.

### 5. Existing tests that change (definitive, deduplicated; sweep of every test path for the enum values, the two signatures, `proargnames`, `md5(prosrc)`, view column lists, `STAFF_QUEUE_COLUMNS`, kind lists/`Record<Kind>`, exact request bodies and TAB walks)
V = value swap (same assertion, new expected value); B = behaviour change (the assertion now expects the new behaviour). None is loosened.

Approved at the intent gate (Q-7):
1. `packages/domain/src/checkin.test.ts:109` (spec said 110; the `MENU_ITEM_KINDS` line is 109) + `'shake_ice'` — V.
2. `apps/web/lib/menu-copy.test.ts:30` (KINDS) and `:42–43` (key set) — V. Needs, to typecheck, `:16` (local `MenuItemKind` type + `'shake_ice'`) and `:31–35` (`WORDS` + the I15 entry) — V (`:16` not named in the intent).
3. `apps/web/e2e/menu.spec.ts:89` four headings — V.
4. `supabase/tests/0028_grants_04.test.sql:181, 204` 10-arg signature — V. **Plus `:197`** (`proargnames` → `…,p_scan_to_submit_ms,p_ice_id}`) — V, **missed by intent and architect**.
5. `supabase/tests/0037_grants_05.test.sql:393–397` — V.
6. `supabase/tests/0052_grants_07b.test.sql:52, 54, 55` 9-arg guest signature — V.

Architect's list (O-1), verified, line numbers corrected:
7. `0037_grants_05.test.sql:403` — V.
8. `0050_characterization_07b.test.sql:642` (diag), `:654–655` (signature, new `md5=` literal, `args=…,int4,uuid`) — V. The md5 comes from the first red run's diag line; the verifier checks it equals md5 of the M2 body.
9. `0038_reads_05.test.sql:97` (not 98: `cols05` + `'ice_label:text'`), `:105`, `:107` ("24" → "25") — V.
10. `0052_grants_07b.test.sql:92–93` (not 93–94): expected `last=true` → `last=false` for staff_queue / staff_unserved_visits (`console_audit_events` row stays `last=true`: needs the expected string per row, e.g. a 4th column in the `values` list), description drops "the last" — V. Prefer: keep the attnum pin and add the "ice_label is last" pin in 0059.
11. `0029_menu_reads_04.test.sql:171–174` (not 170–173): `my_visits` array + `'ice_label:text'`, description — V.
12. `supabase/tests/migrations/07b_down.test.sh:463` (`to_regprocedure('$GUEST_FN')` in the final full-reset check) → by name — V (the check stays "07-B objects present").
13. `packages/domain/src/queue.test.ts:157` (name), `:179` (+ `'ice_label'` after `visit_kind`), comment `:153–154` — V.
14. `apps/web/lib/menu-editor.test.ts:134, 137` four headings — V.
15. `apps/web/lib/menu-page.test.ts:88` `sections` + `'Shake ice'` — V (also strengthens the "no section" checks at :188/:205).
16. `apps/mobile/src/components/queue/GuestVisitSheet.test.tsx:175` (`BODY_KEYS` + `'iceId'`), comment `:10` — B (O-2 (a)). **Plus `:624–632`** (exact `toEqual` body gains `iceId: null`) — B, **missed by the architect**.

Further lines found by the sweep (not on either list; need owner OK):
17. `apps/mobile/src/components/checkin/OrderScreen.test.tsx:525–533` and `:563–571` — exact `toEqual` of the member-checkin body gains `iceId: null` (AC-21 "always sends") — B; plus the `SentBody` type `:273–281` (add `iceId`) (`iceId?: string | null`) and the contract comment `:26` — V.
18. `apps/web/e2e/menu-a11y.spec.ts:111–128` (UX-AC-B16 TAB walk; `:126` expects the Audit log link next): after the Shakes section the next stop is now `Add ice option` (and the ice section's rows), not the Audit log link. Change: `expectedStops` (`:56–68`) appends the Shake ice section's stops (Add ice option + any inactive/active ice rows read from the page as for the other kinds) — B (the section exists by design). Alternative without editing: none; the walk pins the whole page.
19. `0028:197` — listed in item 4.

Not changed (checked): 0024 shape cases; 0026; 0033; 0035; 0036:476/686; 0042/0046 audit-action scans; 0048 (M4 catalog by name); 0049 (incl. :864); 0050 (1), (3), (4 ⊆); 0053–0056; `04_down` (pre-10 states), `05_down`, `06_down`, `07_down`, `08b_down`, `09_down` (versions or names); `seed-fixtures.test.ts:271`, `seed-center-menu.test.ts:34`, `seed-volume-guard.test.ts:596` (menu-default unchanged); `console-admin-menu.test.ts:36` (slug filter); `console-actions-menu.test.ts:179`, `menu-dialogs.test.ts:172`, web `test-utils` `KINDS`/`Kind` (three kinds; new cases use their own `shake_ice` constants); `audit-menu.test.ts:165–175` (existing kinds; a new case adds `shake_ice`); mobile `checkin.test.ts` (`arrayContaining`, `toEqual({...PAYLOAD})` passes through), `visits.test.ts` (`select=*`), `queue.test.ts` (compares to `STAFF_QUEUE_COLUMNS` itself); `smoke.spec.ts:363–379` (anon guest RPC still refused). **Condition:** mobile `checkin.test.ts:144/156` and `supabaseTimeout.test.ts:131–137` build `CheckInPayload` objects without `iceId`; they typecheck only if the type is `iceId?: string | null` (optional; the screen still always sets it). The spec's API section says `iceId: string | null` (required) — see Contradictions.

### 6. Fixtures (O-6)
Recommend O-6 (a) **modified**: new fixture centre `e2e-center-ice` ("E2E Center Ice") in `seed-fixtures.ts` = `MENU_DEFAULT` + two `shake_ice` items ("With ice", "Without ice") through `ops_upsert_menu_item`, **no fixture membership, no role, no ledger row**. The Maestro flow **new** `apps/mobile/.maestro/checkin-ice.yaml` creates a pool member (`create_pool`), attaches and grants at `e2e-center-ice` through the existing `scripts/checkin.js` actions (actor platform admin …0004; checkin.js's actor map gains the centre — additive test-helper change), opens `wellnesspass://checkin/e2e-center-ice`, asserts the `Shake ice` group (UX-AC-1), the I4 error, `Vanilla · With ice` in the summary (UX-AC-7) and on the visit Shake card (UX-AC-16). Reason: …0001 is read-only (D-38 rule "tests never write to fixture wallets"; checkin.js refuses non-pool phones), and a third …0001 membership would add a centre to `member-wallet.yaml` and the seed-fixtures AC-29 cases. Seed tests: + `seed-fixtures.test.ts` cases (ice centre exists, active, Asia/Kolkata, menu = MENU_DEFAULT + the 2 ice items, re-seed idempotent, 0 audit/ledger rows); the existing centre cases filter by slug and stay green. Staff cards and guest ice: jest + Deno only (no Maestro staff ice flow). Every other test that needs an Ice centre builds its own (`e2e-tmp-*` via pgTAP helpers / Deno `ops_upsert_menu_item` on a throwaway centre); no existing fixture centre's menu is touched. Seed change = a service-key script → single step.

### 7. Nightly
T7/T8 unchanged (vol-a offers no ice; 9-arg call resolves through the default). T10/T14/T15/T16/T17 unchanged. Reconciliation: **no change needed** — part 7 counts orders per guest visit, not columns, and ice integrity is held by the CHECK/FK/trigger. Optional (owner): a read-only part 8 "every shake with `ice_id` has a `shake_ice` item of its centre and `ice_code` = that item's code" would only re-test constraints; not proposed. Metric 1 stays the staging release query (spec "Release checklist rows").

### 8. Testability IDs for the builder (owner rule 10 Dec)
| ID | Element | Screen |
|---|---|---|
| `order-ice-group` | the `ChoiceGroup` radiogroup for Shake ice | `OrderScreen` |
| `order-ice-error` | the `ErrorLine` Text under the ice group (I4) | `OrderScreen` |
| `guest-ice-group` | the `ChoiceGroup` radiogroup for Shake ice | `GuestVisitSheet` |
| `guest-ice-error` | the `ErrorLine` Text under the ice group (I7) | `GuestVisitSheet` |
| `menu-empty-shake_ice` | the dashed empty card (existing `menu-empty-{kind}` pattern; I16/I17 text) | `/console/menu` |
| `menu-last-ice-note` | the I18 `<p>` in the Deactivate dialog | `/console/menu` |
Staff cards and the member Shake card: no new IDs (existing `order-summary-shake` and card IDs carry the text; ux rule 0.5).

## Architect rulings on the Test strategy contradictions (22 Dec)
1. **`CheckInPayload.iceId` is optional** (`iceId?: string | null`); the Order screen still always sends it (AC-21). So mobile `checkin.test.ts:144/156` and `supabaseTimeout.test.ts:131–137` stay unedited. API → Mobile updated.
2. **Fixtures:** the tester's version (§6) is adopted: `e2e-center-ice` with the default menu + two ice items and no fixture membership, role or ledger row; the Maestro flow orders as a pool member attached and granted through `checkin.js` (actor `…0004`); fixture member `…0001` gets nothing there. O-6 and FR-6 updated.
3. **UX-AC-3:** with no ice offered the order sends `iceId: null` (AC-21); ux.md UX-AC-3 updated to say so.
4. **`OrderScreen.test.tsx` pins the exact body**, so it changes (O-1 item 13); removed from "unchanged on purpose".
5. **Testability IDs:** the six IDs of Test strategy §8 (ux.md §8) are part of API / interfaces (Mobile, Web console).
6. The tester's extra edits (`0028:197`, `OrderScreen.test.tsx:26, 273–281, 525–533, 563–571`, `GuestVisitSheet.test.tsx:624–632`, `menu-a11y.spec.ts:56–68, 111–128`, `menu-copy.test.ts:16, 31–35`) and corrected line numbers are folded into "Existing code affected" as pending owner OK (O-1, now 14 items).
