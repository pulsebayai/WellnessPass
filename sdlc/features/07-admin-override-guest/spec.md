# Spec: Credit adjustment, audit view and guest visit
Intent: ./intent.md (approved, owner 12 Dec 2026 11:05 IST; O-1..O-10 as recommended) · Status: approved (owner, 12 Dec 2026, 11:32 IST; A-1..A-9 decided as recorded under "Open questions") · Date: 2026-12-12
Drafted by sdlc-architect (technical sections). UX by sdlc-designer, merged by the orchestrator. Test strategy by sdlc-tester after the gate merge.
Locks: 07 holds the schema lock and the architecture lock (roadmap.md l.2, l.12). architecture.md is **not** edited by this draft. Its changes are listed under "Proposed architecture changes" and are applied after the spec gate.
Milestones (O-8 (b)):
- **07-A** = migrations M1–M3, `console-admin` action `ledger.adjust`, the console Adjust dialog, the `/console/audit` page, the nightly T17 and reconciliation part 6. 07-A has **no change under `apps/mobile/**` or `packages/**`**, so the Android E2E fingerprint is unchanged (O-7 (a)). 07-A is specified in full here.
- **07-B** = the guest visit (migrations M4–M5, `queue-action` action `guest`, mobile guest button and the "Guest" label, the domain labels moved from web into `@wp/domain`, reconciliation split per O-10). 07-B is specified here far enough to show that 07-A's schema does not block it. Details marked **[07-B addendum]** are written into this spec before the 07-B plan. Owner 11:38 (supersedes O-8 (b) lending): 08 is paused until 07 (07-A and 07-B) is finished, so 07 keeps both locks through 07-B and 07-B's migrations follow 07-A's directly.

Evidence tags: [Certain] (file:line) · [Likely] · [Uncertain]. "M 0412" means `supabase/migrations/20261204000001_memberships_ledger.sql`. "M 0610" means `…20261206000001_visits_orders.sql`. "M 1001" means `…20261210000001_queue_states.sql`. "M 1002" means `…20261210000002_queue_functions.sql`. "M 1003" means `…20261210000003_close_stale_visits_job.sql`. "M 1101" means `…20261211000001_staff_queue_extras.sql`. "M 0102" means `…20261201000002_audit_idempotency.sql`. "M 0402" means `…20261204000002_member_functions.sql`.

## User stories & acceptance criteria
**A** = Milestone 07-A. **B** = Milestone 07-B. UX-AC-* belong to the designer.
- "Nothing written" means no new row in `credit_ledger`, `credit_ledger_notes`, `visits`, `orders` or `audit_events`. For codes returned after the claim, only the idempotency row is written (A-11 pattern, 02).
- "CA@A" is an actor with an active `center_admin` role at active center A. "PA" is an active platform admin. "S@A" is staff at A.
- Members used by tests come from the never-deleted pool `+91 90000 6xxxx–9xxxx`. Fixture wallets are never written (architecture.md, Release policy).

### 07-A: credit adjustment (ADM-04, O-1, O-2 (b))
- **AC-1 Adjust up [A].** Given CA@A and a membership M at A (active or paused), when they call `console-admin` `{action:'ledger.adjust', idempotencyKey, centerId:A, membershipId:M, quantity:n, reason, visitId:null}` with n an integer in 1–100 and a reason whose trimmed length is 3–200, then one transaction writes:
  - one `credit_ledger` row `entry_type='adjustment'`, `quantity=n`, `visit_id` null;
  - one `credit_ledger_notes` row with the trimmed reason, `actor_id`, `actor_role='center_admin'` and `request_id`;
  - exactly one `audit_events` row `credit.adjusted` (`object_type='ledger_entry'`, `object_id` = the entry, `center_id`=A, the reason, `before={balance}`, `after={membership_id, entry_type, quantity, visit_id, token_no, balance_after}`).

  The response is 200 `{ok:true, entryId, balance, visitId:null}`. The balance is the SUM after the insert. A PA gets the same result, with `actor_role='platform_admin'`.
- **AC-2 Adjust down [A].** As AC-1 with n in −100…−1. If balance + n ≥ 0, the entry is written as in AC-1. Otherwise the response is 409 `would_go_negative` `{balance}`; it is stored and nothing is written (O-1: never below 0).
- **AC-3 Adjustment for a visit [A] (O-2 (b)).** `visitId` = V, a visit of M whose status is `completed` (shake served) or `cancelled`, which has its −1 debit (always true for a member visit, D-45) and has no `refund` and no `adjustment` yet. `quantity` must be exactly +1 (A-1). Then:
  - the AC-1 rows are written with `visit_id=V`, and `after.token_no` holds V's token;
  - the response includes `visitId:V`;
  - `ledger_history.visit_token_no` is V's token;
  - `refunded` is `true` for V in `staff_queue`, `staff_unserved_visits` and `my_visits` (A-5);
  - a later staff `refund` of V and a second adjustment naming V each get 409 `already_refunded` `{entryId}` with the adjustment's id;
  - a later staff `cancel` of V (with or without refund) gets 409 `visit_not_active`, because V is no longer active and `queue_cancel_visit` is unchanged [Certain: M 1002 l.447–449] (T-9).

  Refusals:
  - V is `active`: 409 `not_refundable` `{visitStatus:'active'}`, stored. Active visits are cancelled and refunded through the queue (05).
  - V is unknown, or belongs to another membership: 400 `invalid_visit`, before the claim, not stored.
  - `quantity ≠ 1` with a `visitId`: 400 `invalid_quantity`.
  - V already credited back: 409 `already_refunded` `{entryId}`, stored.
- **AC-4 Refusals and authZ [A].** Each of these writes nothing:

  | Case | Response |
  |---|---|
  | missing, malformed, expired or signed-out bearer | 401 `unauthorized` |
  | pending PIN change | 403 `pin_change_required` |
  | staff-only actor, member, CA of another center (CB), CA whose only center is inactive | 403 `forbidden` |
  | own membership (D-41), for CA and PA | 403 `forbidden` |
  | membership unknown, or not at `centerId` (stale page, D-30) | 404 `not_found` |
  | PA at an inactive center | 409 `center_inactive`, before the claim |
  | the center was deactivated while the call was in flight | 409 `center_inactive`, stored |
  | quantity null, 0, not an integer or outside ±100 | 400 `invalid_quantity` |
  | reason null, or trimmed length outside 3–200 | 400 `reason_required` |
  | `centerId`/`membershipId` not a UUID, `visitId` neither null nor a UUID | 400 `invalid_request` |
  | more than 120 calls per 60 s | 429 `rate_limited` |
- **AC-5 Idempotent [A].** The same key and the same body sent 5×, sequentially and concurrently, give one entry, one notes row, one audit row and identical responses. The same key with a different body gives 409 `idempotency_conflict`, and nothing is written.
- **AC-6 Races [A].** 20 iterations each, through `admin-sql-concurrency`:
  - (a) A staff `refund` of cancelled visit V races an admin adjustment naming V: exactly one credit-back row exists for V, and the other call gets `already_refunded`.
  - (b) Two −adjustments whose sum exceeds the balance: the balance never goes below 0, and the loser gets `would_go_negative`.
  - (c) An adjustment naming V races `close_stale_visits` / `member_check_in` lazy close of V: the adjustment either sees V `active` (`not_refundable`) or `cancelled` (written). It never deadlocks.
- **AC-7 Ledger backstop [A] (DB-enforced; as table owner with the function bypassed).**
  - **CHECK `credit_ledger_shape` (23514):** an `adjustment` with `quantity` outside −100…100; with a `subscription_id`, a `voids_entry_id` or an `order_ref`; or with a `visit_id` and `quantity ≠ 1`.
  - **Trigger `credit_ledger_reserved_types` (22023 `credit_ledger: entry type reserved`):** an `adjustment` at an inactive center; or with a `visit_id` whose visit is `active`, belongs to another membership, or has no −1 debit of that membership.
  - **Index `credit_ledger_one_credit_back_per_visit` (23505):** a second `refund` or `adjustment` naming the same visit, in any combination.
  - **Deferred trigger `credit_ledger_adjustment_complete` (23514 at commit):** an adjustment without a notes row that has a reason and `actor_role` in (center_admin, platform_admin) and `actor_id ≠` the entry's `user_id` (D-41); or without a `credit.adjusted` audit row naming it.
  - The 03 rules still fire first (membership lock, balance ≥ 0, `credit_ledger_before_insert` before `credit_ledger_reserved_types`, N1) [Certain: M 0412 l.236–259].
- **AC-8 Member view [A] (D-36, O-7 (a)).** The member reads the entry in `ledger_history` (type, quantity, `visit_token_no`), with no reason and no actor. `my_memberships.balance` reflects it. Android 1.1.0 shows the existing "Other entry" label with the signed amount [Certain: `packages/domain/src/ledgerCopy.ts` l.16–18]. No mobile or `packages/**` change in 07-A.
- **AC-9 Console write path [A] (D-30).** The Adjust dialog on member detail sends the `centerId` the page was rendered for. It never sends the `wp_active_center` cookie value or a fallback center. History rows of type `adjustment` show the console label, the signed amount, the reason and the actor (name if readable, else role), and the token when `visit_id` is set. The dialog is hidden for one's own membership (D-41). The copy belongs to the designer.
- **AC-9a History read for "Give back 1 credit…" [A] (UX R-2, UX-AC-7/8).** `ledger_history` gains two appended columns:
  - `visit_status`: the linked visit's status, null when there is no `visit_id` or the visit is unreadable under RLS;
  - `visit_credit_returned`: true when a `refund` or `adjustment` row names the same visit; null when there is no `visit_id`.

  The console offers "Give back 1 credit…" only on a `debit` row with `visit_status in ('completed','cancelled')` and `visit_credit_returned = false`. The member detail read adds `visit_id`, `visit_status` and `visit_credit_returned` to its select. `visit_id` and `visit_token_no` already exist for every row type, adjustments included [Certain: M 0610 l.298–304].

  The two columns carry no reason, actor or amount, and a member reads them only for their own visits, so D-36 holds. Members can already see the same facts through `my_visits.status` and `refunded` [Certain: M 1001 l.371–382]. Android's select list is explicit, so it does not read the new columns [Certain: `apps/mobile/src/lib/wallet.ts` l.8].
- **AC-10 Unchanged [A].** Every existing pgTAP, Deno, Vitest, Playwright and Maestro test stays green, except the contract changes listed in "Existing code affected" → "Existing tests whose expectations change". Grant, opening balance, void, debit and refund paths behave as before. The nightly AC-2 and parts 2–5 reconciliations still report 0 mismatches. T10 and T11 stay within their gates.

### 07-A: audit view (O-6)
- **AC-11 Audit read isolation [A] (matrix below).** `authenticated` reads `audit_events` only through the column grant (11 columns, without `request_id`) and RLS:
  - CA reads the rows whose `center_id` is one of their active centers;
  - PA reads every row, including `center_id is null`;
  - everyone else reads 0 rows;
  - `anon` gets 42501.

  `console_audit_events` returns the same rows. No client role may write, truncate, trigger or reference the table. `request_id` is 42501 for every client role.
- **AC-12 Names only where already readable [A] (D-23, D-27, D-37).**
  - `console_audit_events.subject_name` is the per-center display name from `center_memberships`, under the caller's RLS. CA@A never reads a name that M has at B. For membership, ledger, visit and order rows, only that per-center display name is returned. A `profiles` name (account and role rows only, via `pr`) is returned only where 02 RLS already lets the reader see that profile (`visible_profile_ids`: people with an active role at the reader's center-admin centers, or anyone for a PA) (T-3).
  - `actor_name` is `profiles.display_name` only where 02 RLS (`visible_profile_ids`) lets the caller read that profile; otherwise it is null and the console shows the role ("Staff", "Center admin", "Platform admin", "System", "Member" for `self`).
  - No phone column exists in the view.
  - `token_no` is set for visit, order and visit-linked ledger rows.
- **AC-13 Paging and filters [A].** Newest first by `(occurred_at, id)` descending. 50 rows per page with a keyset cursor in both directions ("Older entries →" / "← Newer entries", UX Q-1 (a); no 950-row cap). Filters: center-local date range and category (`credit`, `member`, `role` = role.* + account.*, `visit` = visit.* + order.*, `center` = center.* + platform.*). Scopes:
  - CA: the active center only (UX Q-8 (a));
  - PA: the active center and the Platform scope (`center_id is null`). There is **no "All centers" scope** (A-4 (a), owner 12 Dec 11:32).

  Each row carries `center_name` and `center_timezone` for center-local times. The first page, a filtered page and a deep page each meet T17.
- **AC-14 Audit page [A].** `/console/audit` is reachable by CA and PA through a new nav entry (O-9). The page is read-only. A staff refund made in 05 (`credit.refunded` / `visit.cancelled` with a refund) appears at its center with its reason, the staff actor and the token (intent metric 2). A row of another center never appears (Playwright, plus pgTAP AC-11).

### 07-A: nightly and operations
- **AC-15 Nightly [A].** These run against dev after `assert-dev-db-url.sh`:
  - T17 (NFR) meets its gate;
  - reconciliation part 6 (NFR) reports 0 mismatches.
- **AC-16 Downs [A].** `supabase/tests/migrations/07_down.test.sh` applies M3.down → M2.down → M1.down on a stack holding 07-A data. It shows that:
  - adjustment rows, their notes and `credit.adjusted` audit rows stay;
  - a new `adjustment` insert is refused (23514, the 05 shape fails closed);
  - `authenticated` reads no `audit_events` again;
  - re-applying M2 and M3 from a clean reset succeeds;
  - **fix-forward over data (T-1):** re-applying M2 and M3 by `psql` on the downed stack that still holds the adjustment rows succeeds. `credit_ledger_shape` ends validated (`convalidated = true`), the existing adjustment rows pass, and a new adjustment is accepted again.
- **AC-17 Android untouched in 07-A [A].** `mobile-native-unchanged` is green. The `android e2e` job reports `E2E APK: cache hit` on the 07-A PR's labelled run, or on the first nightly after the merge.

### 07-B: guest visit (ADM-03, O-3 (a), O-4 (a), O-5 (a)) [outline; exact cases in the 07-B addendum]
- **AC-B1 Create.** S@A or CA@A (through their staff role) sends `queue-action` `{action:'guest', idempotencyKey, centerId:A, teaFlavorId|null, surprise, temperatureId, shakeId}`. One transaction writes:
  - one visit `kind='guest'` with `membership_id` and `user_id` null, the next token of A's service day from the same D-46 sequence as members, and `status='active'`;
  - tea `queued` and shake `locked` orders;
  - **no ledger row**;
  - one `visit.guest_created` audit row (`object_type='visit'`, no person). Its `after` is `{kind:'guest', token_no, service_day, tea_code, temperature_code, shake_code, surprise}`. The UX's proposed name `visit.guest_added` becomes `visit.guest_created` (UX R-4; the UX notes say the architect's names win).

  The response is 200 with `visitId` and `tokenNo`. PA without a center role gets `forbidden`.
- **AC-B2 Queue and TV.** Guest orders move through the 05 edges. Staff complete the tea, because guests have no member app. Guest orders appear in `staff_queue` with `visit_kind='guest'` and `member_name` null. The app shows "Guest", chosen by `visit_kind` and never inferred from a null name (UX §4e). They appear in `tv_board` with no change to that function. `staff_unserved_visits` excludes guest visits (UX R-4). `console_audit_events` gains `visit_kind`, so the audit log can show "Guest · token 015".
- **AC-B3 No refund.** Cancelling a guest visit works with `refund:false`. With `refund:true`, or `action:'refund'`, the response is 409 `not_refundable` `{visitKind:'guest'}` and nothing is written. The DB refuses any ledger row naming a guest visit (FK, Data model).
- **AC-B4 Visit end.** `close_stale_visits` closes yesterday's guest visits (`day_closed`).
- **AC-B5 Reconciliation (O-10).** AC-2 is restricted to member visits. A new guest part requires 0 ledger rows and exactly one tea and one shake per guest visit.
- **AC-B6 Member visits unchanged.** Every 04/05 invariant still holds for `kind='member'`.

### Isolation matrix 07-A (pgTAP, new `0041_isolation_07`; personas as 05: anon · M member@A · MAB · S staff@A · SM staff@A + member@A · CA · CB · PA · T member@A pending PIN · SC staff@C inactive · **CC center_admin@C inactive** (new))
| Object / op | anon | M | MAB | S | SM | CA | CB | PA | T | SC | CC |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `audit_events` SELECT (granted columns) | 42501 | 0 | 0 | 0 | 0 | rows @A | rows @B | all incl. null center | 0 | 0 | 0 |
| `audit_events.request_id`, `select *` | 42501 for every persona | | | | | | | | | | |
| `console_audit_events` | 42501 | 0 | 0 | 0 | 0 | rows @A | rows @B | all | 0 | 0 | 0 |
| `console_audit_events.subject_name` | — | — | — | — | — | A display names only | B names only | all display names | — | — | — |
| INSERT/UPDATE/DELETE/TRUNCATE `audit_events` | 42501 for every client persona (unchanged) | | | | | | | | | | |
| EXECUTE `admin_adjust_credits` | no for every client persona; service_role only | | | | | | | | | | |
| `ledger_history` row of type `adjustment` | 42501 | own | own | 0 | own | A rows | B rows | all | 0 | 0 | 0 |
| `credit_ledger_notes` of an adjustment | 42501 | 0 | 0 | 0 | 0 | A rows | B rows | all | 0 | 0 | 0 |
| `ledger_history.visit_status`, `visit_credit_returned` | 42501 | own visits | own | 0 | own | A rows | B rows | all | 0 | 0 | 0 |
| `console_audit_events.center_name`, `center_timezone` | — | — | — | — | — | A | B | all | — | — | — |

Extra cells: a dead session (signed-out `session_id`) reads 0 audit rows (D-34 via `my_center_ids` / `is_platform_admin`). For MAB with different names at A and B, CA@A reads only the A name in `subject_name` for an A row; a B row is not visible at all.

## Functional requirements
- **FR-1 Adjustment entry type (A).** A new `ledger_entry_type` value `adjustment`:
  - ±1…100, with an optional visit link of exactly +1 (A-1);
  - written only by `public.admin_adjust_credits` behind `console-admin` `ledger.adjust` (D-22);
  - one notes row and one audit row are required by the DB (deferred trigger), and at most one refund or adjustment per visit (index).
- **FR-2 Credit-back flag (A).** "Refunded" in `staff_queue`, `staff_unserved_visits`, `my_visits` and `private.visit_refunded` means "a `refund` or a visit-linked `adjustment` exists for this visit" (A-5). `queue_refund_visit` reports `already_refunded` for either.
- **FR-2a History eligibility (A).** `ledger_history` gains `visit_status` and `visit_credit_returned` (AC-9a).
- **FR-3 Audit read path (A).** RLS policy and a column grant on `audit_events`, two per-center indexes (A-4 (a)), and the `security_invoker` view `console_audit_events`, which includes `center_name` and `center_timezone`. Names resolve under the caller's existing RLS. There is no definer view and no new D-24 helper.
- **FR-4 Console (A).** Adjust dialog plus server action `adjustCredits` (explicit `centerId`). `/console/audit` server page with filters and keyset paging. Nav entry "Audit log" (UX §3). These web-local items live in `apps/web/lib/adjustment.ts` until 07-B moves them into `@wp/domain` (A-3):
  - the constants `ADJUSTMENT_MAX = 100` and `isValidAdjustment(n, withVisit)`;
  - the console label for `adjustment`;
  - `adjustErrorCopy` (API → "Adjust dialog: code → copy").

  The audit copy lives in `apps/web/lib/audit-copy.ts` (UX §7). The reason rule reuses `isValidReason` from `@wp/domain` `queue.ts` [Certain: `packages/domain/src/queue.ts` l.59–67].
- **FR-5 Nightly (A).** T17 and reconciliation part 6 in `scripts/tests/volume-timing.test.sh` (tester path).
- **FR-6 Guest visit (B).** `visits.kind`, nullable membership/user for guests, the guest branch in every visit writer and invariant, `queue-action` `guest`, a mobile guest entry point, the "Guest" label, the Android `adjustment` label, and the reconciliation split.

## Non-functional requirements
- **Performance (07-A).**
  - **T17 `console_audit_events` DB (new nightly gate, D-43 conventions, confirm-on-breach per D-62).** Data: the existing dev volume audit rows, ≥ 50k, all at vol-a/vol-b and all category `credit` [Certain: `scripts/seed-volume.sql` l.147–148]. As the probe admin (CA at vol-a [Likely; the 05 spec names it]), with `set local role authenticated` and real session claims, 3 warm-ups + 30 × `explain (analyze, format json)` of each of the **four** queries below (q1, q2, q3a, q3b; q3 is the two-query older page; T-2; A-4 (a)):
    - (q1) first page: `select <console columns> from public.console_audit_events where center_id = <vol-a> order by occurred_at desc, id desc limit 51`;
    - (q2) rare category: q1 plus `and category = 'role' and occurred_at >= now() - interval '30 days'` (0 or few rows: the worst case without the category index);
    - (q3a, q3b) deep page with the cursor at the 25,000th row of q1's order, as the two queries of the API older-page form:
      - q3a (ties): `occurred_at = ts and id < cid`;
      - q3b (older): `occurred_at < ts`.

      On the dev volume, all ≥ 50k vol-a rows share one `occurred_at` (seeded in one transaction, T-2), so q3a is the all-ties worst case. Its index condition is `(center_id, occurred_at, id)`, so it reads ≤ 51 entries, not 25,000;

      The T17 report line for q3a and q3b also prints each plan's `Index Cond` (and q3a's `Rows Removed by Filter`), so a fallback to a Filter is visible on hosted dev, not only as time (amended 12 Dec 19:23, owner);
    No PA all-centers queries: q4/q5 are dropped (A-4 (a)). The Platform scope (`center_id is null`, a handful of rows) uses the same per-center indexes and is covered by pgTAP, not timed.

    **p95 Execution Time ≤ 50 ms for each.** Read-only, no rollback needed. Expected ≤ 5 ms [Likely]: index scan on `audit_events_center_keyset` / `audit_events_center_category`, then 10 PK or unique probes per row for the left joins, × 51 rows. A breach is re-measured once (D-62), and the gate fails only if both p95s breach.
  - **T1 / T5 with the two new `ledger_history` columns (AC-9a).** T1 reads `select *` from `ledger_history` (20 rows), so it includes the new columns. T5 reads member detail with 50 history rows [Certain: `scripts/tests/volume-timing.test.sh` l.513–524].
    - Cost per row with a `visit_id`: the existing PK probe on `visits` (already joined) plus one probe of the partial unique index `credit_ledger_one_credit_back_per_visit (visit_id)`, under the caller's RLS. Expected < 0.05 ms per row, so ≤ 2.5 ms for 50 rows [Likely].
    - Rows without a visit cost nothing: the `case` short-circuits.
    - The dev volume seed has no visits (all its ledger rows have `visit_id` null), so T1/T5 do not exercise the extra probe. Its cost is bounded by the index probe and is covered by the T10-style probe pattern [Likely]. Limits are unchanged.
  - **No HTTP gate for `ledger.adjust`.** It is a rare admin write, not a counter path. T6 already gates `console-admin` end to end, and D-62 keeps HTTP gates few.
  - **T10 and T11 unchanged** in limit and query. Only the refund predicate in `queue_visit_extras` changes (FR-2). It matches the new partial index exactly, so the plan keeps an index probe per visit [Likely]. The post-merge nightly proves it.
- **Performance (07-B) [07-B addendum].** T18 `queue_create_guest_visit` DB p95 ≤ 50 ms (30 calls, each `begin … set constraints all immediate … rollback` as owner, as T7). T10 is unchanged; guests add rows like members do.
- **Reconciliation, extended (07-A; read-only, all of dev; 0 mismatches each; new part 6, tester-owned, additive).**
  - (6a) every `adjustment` has quantity in ±1…100 and `quantity ≠ 0`. It has a notes row with a reason, `actor_role` in (center_admin, platform_admin) and `actor_id ≠ user_id`, and a `credit.adjusted` audit row with `object_id` = the entry;
  - (6b) every visit-linked adjustment is +1. Its visit is `completed` or `cancelled`, has the same membership and has its −1 debit;
  - (6c) per visit, count(refund) + count(adjustment) ≤ 1;
  - (6d) per center, count(refund) + count(visit-linked adjustment) ≤ count(visits).

  Parts 1–5 are unchanged in 07-A.
- **Concurrency.**
  - **`admin_adjust_credits`:** idempotency key → membership `FOR UPDATE` → center `FOR SHARE` → (visit-linked) a plain read of the visit, whose state is stable under the membership lock because every visit writer locks the membership first [Certain: M 1003 l.33; M 1002 l.180, l.286, l.440, l.570]. Then the ledger insert, whose FK takes `FOR KEY SHARE` on the membership (held) and the visit.
    - This is the 05 queue-action prefix (architecture.md "Credits"). No path locks a center and then waits on a membership.
    - A staff refund and an admin adjustment of one visit serialise on the membership row (AC-6 (a)).
    - No new advisory-lock class.
  - **`queue_refund_visit`:** lock order unchanged; only its lookup predicate changes.
  - **Audit reads** take no locks.
  - **07-B, guest writers [07-B addendum, binding order]:**
    - `queue_create_guest_visit`: idempotency key → center `FOR SHARE` → `pg_advisory_xact_lock(4, hashtext(center_id::text || service_day::text))` (the existing D-46 key, so members and guests share one gapless sequence) → inserts.
    - Queue actions on a guest visit: idempotency key → center `FOR SHARE` → visit `FOR UPDATE` → orders `FOR UPDATE`. There is no membership, so **the visit row is the guest visit's serialisation point**, and every 05 writer already locks it after the center.
    - `close_stale_visits` guest branch: visit `FOR UPDATE SKIP LOCKED` → orders. It never locks a center.
    - **Deadlock-free:** every guest path takes center → (advisory | visit) → orders, the same relative order as the member paths. Nothing holds a visit or the token lock and then waits on a center. `admin_set_center_active` holds only the center. Members and guests never lock each other's membership or visit.
- **Security.**
  - Writes: `console-admin` (`verify_jwt:false`, `getUser`, 120/60 s per actor) → one service-role definer function per action, which does authZ, the mutation, exactly one audit row and idempotency (D-22).
  - The audit read is RLS plus a column grant. There is no `authenticated` EXECUTE on any public definer (the D-60 exception set stays exactly `{tv_board, tv_settings}` for anon).
  - D-41 is enforced in the function and, for adjustments, also in the deferred trigger (notes `actor_id ≠ user_id`).
- **Privacy.**
  - Audit rows hold no PIN, hash, phone or name (D-23, DB checks unchanged) [Certain: M 0102 l.21–26].
  - Names come only from per-center `center_memberships` or RLS-visible `profiles` (AC-12).
  - No phone column in the view; the console audit page shows no phone (D-27).
  - Free-text reasons are shown to admins of that center (A-8).
  - Members never see reasons or actors (D-36).
  - Edge Function logs never include the reason, quantity or ids beyond UUIDs (D-32).
- **Reliability.** D-48 contract: a new key after **any** definite answer (ok or a refusal such as `would_go_negative`); the same key only after no answer (network error, timeout, 5xx). A retry after a refusal must never replay the stored refusal, because the balance or visit may have changed since. There is no offline path (amended 13 Dec 14:03, owner, review #6).
- **Accessibility.** The designer's. Raw codes and categories come from the API; labels come from the web (07-A) or `@wp/domain` (07-B).

## Data model changes
Postgres 17. **07-A: three migrations.** Names are fixed. The builder may only bump the date so they sort after `20261211000002`. Each has `supabase/migrations/down/<name>.down.sql` (required by `02_app_role.test.sh` [Certain: 06 plan "Files that change"]).
- **No sequence** in any 07 migration (A-37: nothing to revoke; 0013 still runs).
- **No new advisory-lock class.**
- **No new private helper.** The D-24 EXECUTE set is unchanged, so 0009/0028 stay exact.

### M1 `20261212000001_ledger_adjustment_type.sql` (its own file: a value added by `ALTER TYPE … ADD VALUE` cannot be used in the transaction that adds it)
```sql
-- 07-M1: ledger entry type 'adjustment' (07 spec, D-63). Own file: the value must be committed before M2 uses it in
-- the CHECK, the trigger WHEN clause and the partial index. No data, no grant change (USAGE on the type is unchanged).
-- `if not exists` (architect plan review A-R1): the M1 down cannot drop the value, so `02_app_role.test.sh` (downs, then
-- `supabase migration up`) re-applies this file over a type that still holds 'adjustment'; without it the re-up fails 42710.
alter type public.ledger_entry_type add value if not exists 'adjustment';
```
[Likely] The CLI applies each migration file in its own transaction. Postgres ≥ 12 allows `ADD VALUE` inside a transaction block but forbids using the new value before commit. The first 07-A CI `db` run proves that M1+M2 apply on a fresh `supabase start`, and `07_down.test.sh` proves the re-up (Risk 1).

### M2 `20261212000002_credit_adjustment.sql`
Part order:
1. Shape.
2. Index.
3. Audit reason constraint.
4. Reserved-types trigger function.
5. Deferred adjustment check.
6. `admin_adjust_credits`.
7. `queue_refund_visit` replaced.
8. Credit-back flags (`private.visit_refunded`, `private.queue_visit_extras`, `public.my_visits`).
9. `public.ledger_history` with two appended columns.

**Shape.** The 05 form verbatim [Certain: M 1001 l.47–53] plus one branch. Fail closed stays.
```sql
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (coalesce(case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0
  when 'refund' then quantity = 1 and visit_id is not null and subscription_id is null and voids_entry_id is null and order_ref is null
  when 'adjustment' then quantity between -100 and 100 and subscription_id is null and voids_entry_id is null and order_ref is null
                         and (visit_id is null or quantity = 1) end, false));
```
`quantity <> 0` is already the column CHECK [Certain: M 0412 l.65]. The visit link is constrained by the existing FK `credit_ledger_visit_fk (visit_id, membership_id) → visits (id, membership_id)` [Certain: M 0610 l.204–205], so an adjustment can only name a visit of its own membership. In 07-B the same FK makes any ledger row naming a guest visit (membership null) impossible.

**Index (O-2 (b)).**
```sql
create unique index credit_ledger_one_credit_back_per_visit on public.credit_ledger (visit_id)
  where entry_type in ('refund', 'adjustment');
```
`credit_ledger_one_refund_per_visit` (05) stays. It is redundant but pinned by tests and by the 05 down [Likely]. The insert cost of one more partial index is negligible: only refund and adjustment rows enter it.

**Audit reason.** The 05 list [Certain: M 1001 l.55–58] plus `'credit.adjusted'`:
```sql
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded','credit.adjusted') or reason is not null);
```

**`private.credit_ledger_reserved_types()`** (`create or replace`; the trigger is unchanged and still fires after `credit_ledger_before_insert` by name, N1). The body is the 05 body verbatim [Certain: M 1001 l.217–258], with this block appended before `return new;`:
```sql
  -- 07 (D-63): adjustment at an active center only; a visit link only as +1 for a completed or cancelled visit of
  -- the same membership that has its own −1 debit. The membership status is not checked (paused allowed, O-1).
  if new.entry_type = 'adjustment' then
    if not exists (select 1 from public.centers c where c.id = new.center_id and c.is_active)
       or (new.visit_id is not null and (
             new.quantity <> 1
             or not exists (
               select 1 from public.visits v
                where v.id = new.visit_id
                  and v.membership_id = new.membership_id
                  and v.status in ('completed', 'cancelled')
                  and exists (select 1 from public.credit_ledger d
                               where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = v.id
                                 and d.membership_id = new.membership_id)))) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
  end if;
```
The revoke is restated: `revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated, service_role;`.

**Deferred adjustment check (D-55 pattern; index-keyed audit lookup as 05 D-11).**
```sql
create function private.credit_ledger_adjustment_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not (exists (select 1 from public.credit_ledger_notes n
                   where n.entry_id = new.id
                     and n.reason is not null
                     and n.actor_role in ('center_admin', 'platform_admin')
                     and n.actor_id <> new.user_id)
          and exists (select 1 from public.audit_events a
                       where a.object_type = 'ledger_entry' and a.object_id = new.id
                         and a.action = 'credit.adjusted')) then
    raise exception 'credit_ledger: adjustment needs a reason, an admin actor and an audit row' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.credit_ledger_adjustment_complete() from public, anon, authenticated, service_role;

create constraint trigger credit_ledger_adjustment_complete after insert on public.credit_ledger
  deferrable initially deferred
  for each row when (new.entry_type = 'adjustment') execute function private.credit_ledger_adjustment_complete();
```

**`public.admin_adjust_credits`** (`plpgsql`, `security definer`, `search_path ''`; revoke EXECUTE from public, anon, authenticated; grant to service_role). Signature `(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid, p_membership_id uuid, p_quantity integer, p_reason text, p_visit_id uuid) returns jsonb`. Steps (03/05 order; codes in **bold** are stored):

0. `p_actor`, `p_request_id`, `p_request_hash` (`^[0-9a-f]{64}$`), `p_center_id` or `p_membership_id` null → `invalid_request`.
1. Replay: `public.idempotent_response`.
2. Gate: `private.actor_gate(p_actor)`. `pin_change_required` / `forbidden` → that code.
3. Before the claim (not stored), in this order:
   - Membership `m` by id (no lock). Not found, or `m.center_id <> p_center_id` → `not_found`.
   - CA gate and `p_center_id` not in `private.user_center_ids(p_actor,'{center_admin}')` → `forbidden`.
   - PA gate and center inactive → `center_inactive`.
   - `m.user_id = p_actor` → `forbidden` (D-41).
   - `p_quantity` null, 0, or outside −100…100 → `invalid_quantity`.
   - `v_reason := pg_catalog.btrim(p_reason, <the 05 JS-trim character set, copied verbatim from M 1002 l.428>)`. Null, or length outside 3–200 → `reason_required`.
   - If `p_visit_id` is not null: `p_quantity <> 1` → `invalid_quantity`. Visit not found, or `membership_id is distinct from p_membership_id` → `invalid_visit`.
4. `private.idem_claim(p_actor, p_request_id, 'ledger.adjust', p_request_hash)`.
5. Under locks:
   - `perform … from center_memberships where id = p_membership_id for update`;
   - `select is_active … from centers where id = p_center_id for share`;
   - `v_before := SUM(quantity)` for the membership;
   - if visit-linked: re-read the visit (status), and `v_existing := id of a credit_ledger row with visit_id = p_visit_id and entry_type in ('refund','adjustment')`.

   Then, in order:
   - center inactive → **`center_inactive`**;
   - visit-linked and status `active` → **`not_refundable` `{visitStatus}`**;
   - `v_existing` not null → **`already_refunded` `{entryId}`**;
   - `v_before + p_quantity < 0` → **`would_go_negative` `{balance: v_before}`**.

   Each is stored with `idem_complete` and returned. Otherwise insert `credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id)` = `(m.id, m.user_id, m.center_id, 'adjustment', p_quantity, p_visit_id)`, then `credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role, request_id)` = `(entry, m.user_id, m.center_id, v_reason, p_actor, v_gate, p_request_id)`. `v_balance` := SUM after.

   The insert is wrapped in `exception when unique_violation` on constraint `credit_ledger_one_credit_back_per_visit` only. It re-reads the existing row and returns stored `already_refunded`; any other violation raises. This handler is defensive and unreachable under the membership lock.
6. Audit:

   ```sql
   insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after, request_id)
   values (p_actor, v_gate, 'credit.adjusted', 'ledger_entry', v_entry, m.center_id, v_reason,
           jsonb_build_object('balance', v_before),
           jsonb_build_object('membership_id', m.id, 'entry_type', 'adjustment', 'quantity', p_quantity,
                              'visit_id', p_visit_id, 'token_no', <visit token or null>, 'balance_after', v_balance),
           p_request_id);
   ```
7. `{ok:true, entryId, balance: v_balance, visitId: p_visit_id}` → `idem_complete` → return.

**`public.queue_refund_visit`** (`create or replace`; same signature, attributes and grants). Body is the 05 body verbatim [Certain: M 1002 l.515–628] except two predicates: l.573 and l.597 `e.entry_type = 'refund'` → `e.entry_type in ('refund', 'adjustment')`. The `already_refunded` response then names whichever credit-back exists. `queue_cancel_visit` is **unchanged**: it refunds only a visit that is `active` under the membership lock, and an adjustment can never name an active visit (trigger), so its handler cannot meet an adjustment [Certain by construction].

**Credit-back flags (FR-2; `create or replace`, same signature/columns/grants).**
- `private.visit_refunded(uuid)`: the 05 body [Certain: M 1001 l.322–327] with `e.entry_type = 'refund'` → `e.entry_type in ('refund', 'adjustment')`. Grants restated (authenticated, service_role).
- `private.queue_visit_extras(boolean)`: the 05-M4 body [Certain: M 1101 l.14–28] with the same predicate change only; `rows 200`, the array-form center filter and the grants are restated verbatim. Grants: revoke from public, anon, authenticated; grant authenticated, service_role.
- `public.my_visits`: the 05 view [Certain: M 1001 l.371–382] with the `refunded` expression's predicate changed the same way. `with (security_invoker = true)` restated (I-7), and grants restated (revoke all from anon, authenticated, service_role; SELECT to authenticated, service_role). Columns and order are unchanged, so `MY_VISITS_COLUMNS` is unaffected.
- `staff_queue` / `staff_unserved_visits` are **not** recreated: they read `refunded` through `queue_visit_extras`.

**`public.ledger_history` (AC-9a, UX R-2; `create or replace`).** The 04 columns stay unchanged and in order [Certain: M 0610 l.298–304], and two columns are appended:
```sql
create or replace view public.ledger_history with (security_invoker = true) as
select e.id, e.membership_id, e.user_id, e.center_id, e.entry_type, e.quantity, e.order_ref, e.voids_entry_id,
       v.id as voided_by_entry_id, v.created_at as voided_at, e.created_at,
       e.visit_id, vi.token_no as visit_token_no,
       vi.status as visit_status,
       case when e.visit_id is null then null
            else exists (select 1 from public.credit_ledger r
                          where r.visit_id = e.visit_id and r.entry_type in ('refund', 'adjustment')) end
         as visit_credit_returned
  from public.credit_ledger e
  left join public.credit_ledger v on v.voids_entry_id = e.id
  left join public.visits vi on vi.id = e.visit_id;
revoke all on public.ledger_history from anon, authenticated, service_role;
grant select on public.ledger_history to authenticated, service_role;
```
- The subquery's predicate equals the partial index predicate of `credit_ledger_one_credit_back_per_visit`, so it is one index probe.
- Under `security_invoker`, `r` is filtered by the caller's `credit_ledger` RLS. A member sees only their own membership's rows; a credit-back is always on the visit's own membership (FK), so the answer is complete for every reader who can read the debit row.
- `visit_status` is null where the visit is unreadable. That cannot happen for a reader of the ledger row: the visits RLS has the same member, center-admin and PA branches [Certain: M 1001 l.290–296].
- Rejected alternative: a separate admin-only view (`member_history_visits`). It would mean a second read per page, and it gives no privacy gain because members already see `my_visits.refunded`.

### M3 `20261212000003_audit_read.sql`
```sql
-- 07-M3: console audit read path (07 spec FR-3, O-6, D-64). authenticated reads audit_events through a column grant
-- (no request_id) and RLS: center admins of the row's (active) center, platform admins all. One security_invoker view
-- adds the category and resolves names under the caller's existing RLS. No table write grant, no definer, no
-- sequence (A-37), no data change. The D-23 checks are unchanged.

-- Keyset per center (ties on occurred_at exist: one job transaction writes many visit.day_closed rows with one now()).
create index audit_events_center_keyset on public.audit_events (center_id, occurred_at desc, id desc);
-- Amended 12 Dec 19:23 (owner, A5 block): with the 02 index present the planner chose it and applied `id < cursor`
-- as a Filter (deep all-ties pages unbounded); the keyset index makes it redundant.
drop index public.audit_events_center_time;  -- (center_id, occurred_at desc) is a prefix of audit_events_center_keyset
-- Keyset per center and category. The expression is the view's `category` verbatim, so a category filter on the
-- view is matched to this index (split_part and CASE are immutable).
create index audit_events_center_category on public.audit_events (center_id,
  (case split_part(action, '.', 1) when 'account' then 'role' when 'order' then 'visit' when 'platform' then 'center'
        else split_part(action, '.', 1) end),
  occurred_at desc, id desc);

-- RLS was enabled with no policy (02 M2); the template (check inside an `or`, hashed SubPlan) applies.
create policy audit_events_select_admin on public.audit_events
  for select to authenticated
  using ((select private.is_platform_admin())
         or center_id in (select private.my_center_ids('{center_admin}')));

-- Column grant (D-14 rule: table-level stays revoked; request_id stays unreadable).
grant select (id, occurred_at, actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after)
  on public.audit_events to authenticated;

create view public.console_audit_events with (security_invoker = true) as
select a.id, a.occurred_at, a.center_id,
       (case split_part(a.action, '.', 1) when 'account' then 'role' when 'order' then 'visit'
             when 'platform' then 'center' else split_part(a.action, '.', 1) end) as category,
       a.action, a.actor_id, a.actor_role, pa.display_name as actor_name,
       a.object_type, a.object_id, a.reason, a.before, a.after,
       coalesce(ms.id, ma.id) as subject_membership_id,
       coalesce(ms.display_name, ma.display_name, pr.display_name) as subject_name,
       vi.token_no,
       ce.name as center_name, ce.timezone as center_timezone
  from public.audit_events a
  left join public.centers ce on ce.id = a.center_id
  left join public.profiles pa on pa.id = a.actor_id
  left join public.credit_ledger le on a.object_type = 'ledger_entry' and le.id = a.object_id
  left join public.orders o on a.object_type = 'order' and o.id = a.object_id
  left join public.visits vi on vi.id = (case a.object_type when 'visit' then a.object_id
                                                            when 'order' then o.visit_id
                                                            when 'ledger_entry' then le.visit_id end)
  left join public.center_memberships ms on ms.id = (case a.object_type when 'membership' then a.object_id
                                                                        when 'ledger_entry' then le.membership_id
                                                                        when 'visit' then vi.membership_id
                                                                        when 'order' then vi.membership_id end)
  left join public.center_memberships ma on a.object_type = 'account' and ma.user_id = a.object_id
                                         and ma.center_id = a.center_id
  left join public.role_assignments ra on a.object_type = 'role_assignment' and ra.id = a.object_id
  left join public.profiles pr on pr.id = (case a.object_type when 'role_assignment' then ra.user_id
                                                              when 'account' then a.object_id end);

revoke all on public.console_audit_events from anon, authenticated, service_role;
grant select on public.console_audit_events to authenticated, service_role;
```
- Every joined table already has an `authenticated` SELECT path under RLS:
  - `profiles` (own + `visible_profile_ids`) [Certain: M 20261201000001 l.204–211];
  - `credit_ledger`, `center_memberships` (CA@center, PA) [Certain: M 0412 l.372–384];
  - `visits`, `orders` (staff/CA@center, PA) [Certain: M 1001 l.290–303];
  - `role_assignments` (CA@center, PA, own);
  - `centers` (PA all; CA their active centers through `centers_select`) [Certain: M 20261201000001 l.194–196].

  A row hidden by RLS joins as null, so a name appears only where the caller could already read it (AC-12).
- **The view covers every UX field (UX R-3, §2b–2d)** [Certain: the inserts in M 20261201000003 l.181–188, M 0402 l.169–185, l.509–516, M 1002]:

  | UX need | Source in the view |
  |---|---|
  | Time | `occurred_at` |
  | Center column | `center_name` |
  | Center-local formatting | `center_timezone`. For the date-range bounds, the server uses the active center's timezone, or Asia/Kolkata in the Platform scope (UX §2a). |
  | Who | `actor_name` / `actor_role` |
  | Action | `action`, plus `after.state` / `after.kind` for `order.advanced` |
  | About | `subject_name`, `token_no`, `center_name`, `object_type` (`platform_settings`), and `subject_membership_id` for the member link at the active center |
  | Reason | `reason` |
  | Details | the allow-listed keys of `before`/`after`, all present in today's inserts: `timezone`; `role`/`existing_account`; `must_change_pin`/`locked`; `notice_version`; `quantity`/`order_ref`/`balance_after`; `entry_type`; `token_no`; `state`/`kind`/`shake_unlocked`/`visit_completed`; `refund_entry_id`; the three settings keys |

  **No gap in 07-A.** 07-B appends `vi.kind as visit_kind` for "Guest · token 015" (the token alone cannot tell a guest from a member whose name is hidden).
- The view has **no top-level center filter**. Rows come from the RLS policy, which uses the `or` template and may keep `in (select …)` (architecture.md, Database grants). The console adds `center_id=eq.<uuid>`, a plain equality.
- **Amended 12 Dec 19:23 (owner):** M3 drops the 02 index `audit_events_center_time` (`(center_id, occurred_at desc)`, a prefix of `audit_events_center_keyset`). With both present, the planner picked the 02 index for q3a/q3b and applied `id < cursor` as a Filter (A5 run 48959973875). Only the keyset index remains, so q3a's Index Cond covers `(center_id, occurred_at, id)` and a deep all-ties page reads ≤ 51 entries. No code names the 02 index; no pre-07 test pins it.
- Write cost: an audit insert now maintains 4 indexes instead of 3 (≈ 6 rows per visit, a few μs each [Likely]). A-4 (a) decided: no all-centers indexes.
- Indexes are built inside the migration transaction (not `CONCURRENTLY`). dev holds ≈ 50–60k audit rows, so the build takes seconds [Likely]; prod has no rows before release.

### M1–M3 grants summary
| Object | anon | authenticated | service_role |
|---|---|---|---|
| type `ledger_entry_type` | — | USAGE (unchanged) | USAGE (unchanged) |
| `credit_ledger` and other tables | unchanged (SELECT only; no write grant to anyone) | | |
| `audit_events` | revoke all (unchanged) | table: nothing; **columns: SELECT on 11 (not `request_id`)** under policy `audit_events_select_admin` | SELECT, INSERT (unchanged) |
| `console_audit_events` | revoke all | revoke all; SELECT | revoke all; SELECT |
| `my_visits`, `ledger_history` (re-stated) | revoke all | SELECT | SELECT |
| `admin_adjust_credits` | no | no | EXECUTE |
| `queue_refund_visit` (re-stated) | no | no | EXECUTE |
| `private.visit_refunded`, `private.queue_visit_extras` (re-stated) | no | EXECUTE (D-24, unchanged set) | EXECUTE |
| `private.credit_ledger_reserved_types`, `private.credit_ledger_adjustment_complete` | no | no | no (triggers run as owner) |

### Down scripts (dev/staging only; one-way once an environment holds 07 data, 05 F1)
- **`…03.down`:** drop view `console_audit_events`; `revoke select (id, occurred_at, actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after) on public.audit_events from authenticated`; drop policy `audit_events_select_admin`; drop indexes `audit_events_center_category` and `audit_events_center_keyset`; recreate the 02 index verbatim, `create index audit_events_center_time on public.audit_events (center_id, occurred_at desc);` (amended 12 Dec 19:23, owner). No data is involved, so this down is safe at any time.
- **`…02.down`:**
  - restore `my_visits`, `queue_visit_extras`, `visit_refunded` and `queue_refund_visit` verbatim from their 05 files, with grants and `security_invoker`;
  - `ledger_history` back to the 04 definition (M 0610 l.298–310). Postgres cannot drop view columns with `create or replace`, so the down drops the view and recreates it with its grants; nothing depends on it [Likely; the tester checks `pg_depend`];
  - drop `admin_adjust_credits`;
  - drop the trigger `credit_ledger_adjustment_complete` and its function;
  - restore `credit_ledger_reserved_types` verbatim from M 1001;
  - drop index `credit_ledger_one_credit_back_per_visit`;
  - restore `audit_reason_required` to the 05 form (existing `credit.adjusted` rows carry a reason, so the narrower list holds);
  - re-add `credit_ledger_shape` in the 05 form **`not valid`**.

  Existing adjustment rows stay (append-only, D-38). The 05 form's `coalesce(…, false)` refuses every new `adjustment` (AC-16). Re-applying M2 over those rows (the fix-forward of 05 F1) drops the `not valid` 05 constraint and adds the 07 shape as a validated constraint. The rows pass because they were written under that same shape. No backfill is needed, since M2 adds no column. Proven by AC-16's fix-forward step on the downed stack (T-1).

  Every other M2 statement is re-runnable over the downed state:
  - `create unique index` works because the down dropped it, and the existing rows satisfy it because they were written under it;
  - `drop constraint … add constraint` replaces whatever is there;
  - `create function`/`create constraint trigger` work because the down dropped them;
  - `create or replace` needs nothing dropped.

  M3 needs nothing re-validated.
- **`…01.down`:** a comment and `select 1;`. Postgres cannot drop an enum value. The value stays unused and fails closed under the 05 shape. A `db reset` to an earlier version removes it with the type's history.
- **Rollback test:** `supabase/tests/migrations/07_down.test.sh` (04/05/06 pattern). The `db` job gains a "Migration test 07 downs" step plus its cron re-disable step (CI change, never batched). Prod has no 07 data before the release, so rollback there means not promoting.

### 07-B data model [07-B addendum for exact SQL; this level is binding for the design]
- **M4 `…_guest_visits.sql`:**
  - `create type public.visit_kind as enum ('member','guest')` (USAGE to authenticated, service_role);
  - `visits.kind public.visit_kind not null default 'member'` (fast default, no rewrite; `member_check_in` keeps inserting without `kind`, so its body is untouched);
  - `visits.membership_id` and `user_id` drop not null;
  - `visits_kind_shape check ((kind = 'member') = (membership_id is not null) and (membership_id is null) = (user_id is null))`;
  - new `visits_center_fk foreign key (center_id) references centers (id) on delete restrict`. Today the center is enforced only through the membership FK [Certain: M 0610 l.41–42], which MATCH SIMPLE skips when the membership is null;
  - new `visits_center_ident unique (id, center_id)`;
  - `orders.user_id` drop not null, plus new `orders_visit_center_fk (visit_id, center_id) references visits (id, center_id) on delete restrict`. The 04 FK `(visit_id, user_id, center_id)` [Certain: M 0610 l.64–65] is skipped for a null `user_id`; this FK keeps every order tied to its visit;
  - `orders_before_insert` gains `new.user_id is not distinct from (select v.user_id from visits v where v.id = new.visit_id)` → else 23514;
  - `visits_before_update` adds `kind` to the immutable list;
  - `visits_check_complete` branches: `member` → the 04 rule verbatim (one tea, one shake, one −1 debit of its membership); `guest` → one tea, one shake and **no** `credit_ledger` row with `visit_id = new.id`;
  - `visits_one_active` unchanged: a partial unique index on `membership_id`, where nulls are distinct, so guests have no one-active rule. A walk-in is a new person each time, and duplicates are stopped by the idempotency key and the disabled-until-confirmed rule;
  - audit action `visit.guest_created` (no reason required).
- **M5 `…_guest_functions.sql`:**
  - new `public.queue_create_guest_visit(p_actor, p_request_id, p_request_hash, p_center_id, p_tea_flavor_id, p_surprise, p_temperature_id, p_shake_id)`. AuthZ is `user_center_ids(p_actor,'{staff,center_admin}')`. Order-shape codes as `member_check_in`. Lock order per NFR. Token and menu logic copied from `member_check_in` [Certain: M 1002 l.831–854];
  - `create or replace` of `queue_advance_order`, `queue_cancel_visit`, `queue_refund_visit` with an explicit `if v_visit.kind = 'member' then <membership lock> end if`. Today the membership lock with a null id locks nothing [Certain: M 1002 l.179–180], so the change is for clarity and review;
  - `queue_cancel_visit` (`p_refund`) and `queue_refund_visit` → `not_refundable` `{visitKind:'guest'}` for guests, before the claim (the kind is immutable);
  - `member_complete_tea` unchanged: `v.user_id = p_actor` never matches a guest, so the result is `not_found`;
  - `close_stale_visits`: `r.membership_id is null` → `perform 1 from visits where id = r.id for update skip locked`, else the 05 membership path [Certain: M 1003 l.29]; the rest unchanged;
  - `staff_queue`/`staff_unserved_visits` append `v.kind as visit_kind` and use `coalesce(v.user_id = (select auth.uid()), false)` for `is_own`. `staff_unserved_visits` also adds `and v.kind = 'member'` (UX R-4: nothing to refund, so guests are not listed). `queue_visit_extras` is unchanged: it inner-joins memberships [Certain: M 1101 l.21], so guests get a null name and `refunded` false;
  - `console_audit_events` appends `vi.kind as visit_kind` (the view is created in 07-A, so this is a `create or replace` that appends at the end);
  - `visit.guest_created` `after` = `{kind:'guest', token_no, service_day, tea_code, temperature_code, shake_code, surprise}` (no person, D-23). The token is also reachable through the visit join;
  - `tv_board`, `my_visits`, `ledger_history` unchanged.
- **07-A does not block 07-B [Certain by construction]:**
  - M2's visit link goes through `credit_ledger_visit_fk (visit_id, membership_id)`, which can never match a guest visit;
  - the trigger branch requires `v.membership_id = new.membership_id`;
  - the new index is per `visit_id`;
  - the M3 view left-joins `center_memberships` through the visit, so a guest row shows `subject_name` null and the token;
  - no 07-A object assumes `visits.membership_id` is not null.

## Existing code affected
| File | Change | Current coverage | M. |
|---|---|---|---|
| `supabase/migrations/` (+ `down/`) | M1–M3 (07-A); M4–M5 (07-B) | 0001–0040 | A, B |
| `supabase/functions/console-admin/index.ts` | action `ledger.adjust`: `isUuid(centerId)`, `isUuid(membershipId)`, `visitId` absent/null → `p_visit_id: null`, else a UUID or `invalid_request`; `reason` via `optString`; `quantity` must be `isInt4` else `invalid_quantity` (SQL decides the range) → `admin_adjust_credits`. `STATUS` gains `invalid_visit: 400`, `not_refundable: 409`, `already_refunded: 409` [Certain: today's map l.26–61] | `console-admin-members.test.ts` (append) | A |
| `apps/web/app/console/actions.ts` | `adjustCredits({idempotencyKey, centerId, membershipId, quantity, reason, visitId})`; always sends `visitId` (null when none) so the request hash is stable across retries; `centerId` from the dialog only (D-30) | `console-actions-members.test.ts` | A |
| `apps/web/components/console/MemberActions.tsx` + new `AdjustCreditsDialog.tsx` | entry point and dialog (designer) | e2e | A |
| `apps/web/app/console/members/[membershipId]/page.tsx`, `components/console/LedgerHistoryTable.tsx` | `adjustment` label from `apps/web/lib/adjustment.ts` (compare the raw `entry_type` string before the `LedgerEntryType` cast); token also for `adjustment` rows with a visit; reason and actor as for other notes rows; the select adds `visit_id, visit_status, visit_credit_returned`; "Give back 1 credit…" eligibility per AC-9a | `member-detail*.spec.ts` | A |
| new `apps/web/lib/adjustment.ts` | `ADJUSTMENT_MAX`, `isValidAdjustment`, console label, `adjustErrorCopy`; moved to `@wp/domain` in 07-B (A-3) | new Vitest | A |
| new `apps/web/app/console/audit/page.tsx`, `components/console/AuditLogTable.tsx`, `AuditFilters.tsx`, `lib/audit-query.ts`, `lib/audit-copy.ts` (UX §7 names) | page, filters, scope, two-way cursor parsing (untrusted, D-51 spirit), category list, allow-listed summary text from `before`/`after` | new Vitest + e2e | A |
| `apps/web/components/console/nav.ts` | one entry (O-9; nav.ts l.1 says 07 ∥ 08 add here) | `console-nav.test.ts` | A |
| `.github/workflows/ci.yml` | `db` job: "Migration test 07 downs" + cron re-disable step + TAP→JUnit line (06 pattern); never batched | `regression-wiring.test.sh` | A |
| `scripts/tests/volume-timing.test.sh` (tester) | T17 + reconciliation part 6 (07-A); AC-2 → member visits + guest part, T18 (07-B, O-10) | self-test | A, B |
| `docs/test-data.md` | adjustments only on pool members `6xxxx–9xxxx`; never on fixture wallets | — | A |
| `supabase/functions/queue-action/index.ts`, `_shared/queue.ts` ⇄ `packages/domain/src/queue.ts` | action `guest`; `STAFF_QUEUE_COLUMNS` + `visit_kind` | `queue-action.test.ts`, `queue.test.ts`, `domain-sync.test.sh` | B |
| `packages/domain/src/credits.ts` (⇄ `_shared`), `ledgerCopy.ts`, `index.ts` | `adjustment` in `LEDGER_ENTRY_TYPES` (enum order), `ADJUSTMENT_MAX`, `isValidAdjustment`, labels console + android (O-7); web switches to them | `credits.test.ts`, `ledgerCopy.test.ts` | B |
| `apps/mobile` queue screen, order card, cancel sheet, `LedgerList.tsx` | guest entry point, "Guest" label, no refund for guests, token on `adjustment` rows (designer) | jest-expo + Maestro | B |

**Existing tests whose expectations change (07-A; the tester's Test strategy §9 is authoritative).** Each change needs owner approval at the spec gate (A-9).
| # | Test | Change | Architect ruling |
|---|---|---|---|
| 1 | `0008_isolation_matrix` l.120 (`audit_events` SELECT → 42501 for every persona) and its readable-relations sweep (l.224–234) | SELECT of granted columns → RLS rows (CA own centers, PA all, others 0). INSERT/UPDATE/DELETE/TRUNCATE stay 42501. `console_audit_events` is covered elsewhere (→ 0041) | contract change, not weakening (intent: "an audit read path for admins") |
| 2 | `0007_audit_events` l.33 (`select *` as authenticated → 42501) | **stays green** [Likely]: `*` includes `request_id`, which is not granted | none |
| 3 | `0009_grants_02` l.20 (`table_privs_are` authenticated `{}`) | **stays green** [Likely]: column grants are not table privileges for `has_table_privilege` | none |
| 4 | any sweep pinning "authenticated column grants = auth_pins(2) + platform_settings(3)" [Uncertain whether one exists; tester checks 0037/0039] | + `audit_events` 11 columns | contract change, not weakening |
| 5 | none for the refund tests (0034/0035): `already_refunded` for a second refund still holds; the new predicate only adds adjustments | — | — |
| 6 | `migrations/06_down.test.sh` if it re-ups "everything after 06" [Uncertain] | may need to stop at 06 (as 05 #7 did for 04) | contract change, not weakening |
| 7 | `0020_isolation_03` l.318–321 `columns_are('public','ledger_history', …)` | + `visit_status`, `visit_credit_returned` appended; the `hasnt_column` reason/actor checks l.322–323 stay | contract change, not weakening (D-36 kept) |

## Backward compatibility & data migration
- No data is rewritten. M2 replaces a CHECK that every existing row satisfies (no `adjustment` row exists before M2). M3 adds indexes, a policy, a column grant and a view.
- **Android 1.1.0 with the 05/06 JS:** an `adjustment` row renders as "Other entry" with its signed amount, and the balance is the SUM, so it is correct [Certain: ledgerCopy l.16–18; `LedgerList.tsx` l.48]. A visit-linked adjustment shows no token line on Android until 07-B [Certain: `LedgerList.tsx` l.53]. `VisitStatusScreen` shows "1 shake credit was returned…" for a cancelled visit with `refunded=true`, which is correct for a +1 adjustment [Certain: `VisitStatusScreen.tsx` l.333–336]. A completed visit shows no refund line, unchanged.
- **Staff app (05-B JS):** after an adjustment, a visit in Not served shows the existing "refunded" state, and a refund attempt gets the existing `already_refunded` copy [Certain: `CancelSheet.tsx` l.43, l.169].
- **Old web with new DB:** never calls `ledger.adjust`; history shows "Other entry" for an adjustment until the new web deploys. **New web with old function:** `ledger.adjust` → `invalid_request` (unknown action). Deploy order prevents both.
- **Deploy order (07-A):** `db push` (M1 → M3) → functions (`console-admin`) → web. No EAS step.
- **07-B:** `db push` (M4 → M5) → functions (`queue-action`) → web → EAS Update (JS-only; one cold Android E2E build for the fingerprint change, accepted in O-3/O-7). M4's `alter table` statements on `visits`/`orders` take short exclusive locks. The CHECK and FK validations scan dev's visits (thousands) in well under a second [Likely]. Run outside the counter's busy hours on staging and prod.
- **Downs are one-way once an environment holds 07 data (05 F1).** M2.down keeps the rows and refuses new ones. A re-up re-validates the rows. No backfill is needed for 07-A: M2 adds no column.

## API / interfaces
### Error codes (07 additions; 02–06 tables stay the source for the rest)
| Code | HTTP | Where | Stored |
|---|---|---|---|
| `invalid_visit` | 400 | `ledger.adjust`: `visitId` unknown or of another membership | no |
| `not_refundable` | 409 | `ledger.adjust` (visit active, `{visitStatus}`); 07-B `queue-action` guest refund (`{visitKind}`) | yes (adjust) / no (guest) |
| `already_refunded` | 409 | `ledger.adjust` and `queue-action` `refund`: a refund **or** adjustment exists, `{entryId}` | yes |
| reused | | `invalid_request`, `invalid_quantity`, `reason_required`, `forbidden`, `pin_change_required`, `not_found`, `center_inactive`, `would_go_negative`, `idempotency_conflict`, `rate_limited`, `unauthorized` | as 03 |

### `console-admin` action `ledger.adjust` (POST; `verify_jwt:false`; unchanged auth, rate limit and hashing)
Request:
```json
{ "action": "ledger.adjust", "idempotencyKey": "<uuid>", "centerId": "<uuid>", "membershipId": "<uuid>",
  "quantity": -3, "reason": "Paper card showed 3 fewer", "visitId": null }
```
- `request_hash` = SHA-256 of the canonical body without `idempotencyKey` (A-5, unchanged) [Certain: console-admin l.238–244]. The server action always sends `visitId` (null or a UUID), so a retry hashes identically.
- 200: `{ok:true, entryId, balance, visitId}`.
- Errors: the table above and AC-4. Bodies are verbatim from SQL (`{ok:false, code, …}`).
- Client contract (D-48): a new key after any definite answer, ok or refusal. The same key is reused only after no answer (network error, timeout, 5xx). The dialog stays disabled until an answer arrives (amended 13 Dec 14:03, owner, review #6).

### Adjust dialog: code → copy (UX R-6, §1e)
`errorCopy` in `@wp/domain` keys copy by code plus a context [Certain: `packages/domain/src/errorCopy.ts` l.128]. Today its `ledger` surface gives `would_go_negative` the void copy (l.240) and `invalid_quantity` the max 200 for any non-grant kind (l.233).

To keep 07-A out of `packages/**` (A-3) and leave the 03 copy and fixtures unchanged, the dialog calls a web-local `adjustErrorCopy(code, ctx)` in `apps/web/lib/adjustment.ts`. It answers the codes below itself and passes every other code to the existing `errorCopy(code, {surface:'ledger', …})` unchanged. In 07-B this moves into `errorCopy` as the UX's proposed ctx `ledgerAction:'adjust'`.

| Dialog case (UX §1e) | Code from the API | Payload | Copy source |
|---|---|---|---|
| Below 0 | `would_go_negative` (409, stored) | `{balance}` (the balance before) | `adjustErrorCopy`: UX §1e (with balance; the no-balance variant is kept for safety) |
| Visit already given back | `already_refunded` (409, stored) | `{entryId}` | `adjustErrorCopy`: UX §1e ("Token {012} already had its credit given back…"); token from the dialog's linked row. The UX's alternative name `visit_already_adjusted` is **not** used |
| Visit still active | `not_refundable` (409, stored) | `{visitStatus:'active'}` | `adjustErrorCopy`: UX §1e ("…is still in the queue…"). The UX's proposed `visit_active` is **not** used |
| Visit not of this member / unknown | `invalid_visit` (400, not stored) | — | `adjustErrorCopy`: generic "Something went wrong. Try again." (UX §1e: cannot happen from the UI) |
| Membership gone or at another center | `not_found` (404) | — | `errorCopy` (existing member `not_found` copy) |
| Own membership (D-41) / not permitted | `forbidden` (403) | — | `errorCopy` (existing permission copy) |
| Staff | never reaches the console (02 admission); `forbidden` if forged | — | `errorCopy` |
| Inactive center | `center_inactive` (409) | — | `errorCopy` (existing CA/PA variants) |
| Quantity refused | `invalid_quantity` (400) | — | `adjustErrorCopy`: "Enter a whole number from 1 to 100." |
| Reason refused | `reason_required` (400) | — | `errorCopy` (existing) |
| Others | `rate_limited`, `idempotency_conflict`, `invalid_request`, `error`, `pin_change_required` | — | `errorCopy` (existing) |

### Audit read (console server component, under the viewer's RLS session)
- **Review fixes (owner 13 Dec 14:03):** #3: the audit read selects `id::text` (PostgREST `id:id::text`), so the bigint id never passes through a JS number, and `AuditRow.id` is a string end to end (cursor, merge, keys). #4: the client component `AuditFilters` receives only `scope.kind`, `category`, `from`, `to` and `error`, never a center id. The server page alone holds the active center.
```
GET /rest/v1/console_audit_events
  ?select=id:id::text,occurred_at,center_name,center_timezone,category,action,actor_role,actor_name,object_type,reason,before,after,subject_membership_id,subject_name,token_no
  &center_id=eq.<active center uuid>   (PA Platform scope: center_id=is.null; no all-centers read, A-4 (a))
  [&category=eq.<credit|member|role|visit|center>]
  [&occurred_at=gte.<from>&occurred_at=lt.<to>] (center-local day bounds converted to instants by the server)
  older page = two reads with the same filters, merged:
    (ties)   &occurred_at=eq.<cursorTs>&id=lt.<cursorId>  &order=id.desc&limit=51
    (older)  &occurred_at=lt.<cursorTs>                    &order=occurred_at.desc,id.desc&limit=51
  newer page = two reads, merged and reversed:
    (ties)   &occurred_at=eq.<cursorTs>&id=gt.<cursorId>  &order=id.asc&limit=51
    (newer)  &occurred_at=gt.<cursorTs>                    &order=occurred_at.asc,id.asc&limit=51
```
- **Older** (UX "Older entries →"): the cursor is the last shown row. 51 rows are read and 50 shown; the 51st means "older rows exist".
- **Newer** (UX "← Newer entries"): the cursor is the first shown row. The rows are read ascending, then reversed by the server; the 51st means "newer rows exist".
- The first page has no cursor. Cursors carry the full microsecond ISO `occurred_at`, as PostgREST returns it, and the `id`.
- **Why two reads (T-2):** a single `or` form puts only `occurred_at` in the index condition. Over many rows with one timestamp (a `visit.day_closed` job batch; the dev volume seed, where ≥ 50k rows share one value) it would filter its way past every tied row above the cursor: ≈ 25,000 entries at T17's depth.
  - With two reads, each is a bounded range on `(center_id, [category,] occurred_at, id)`, so each reads ≤ 51 index entries.
  - The server concatenates ties-then-older (newer: newer-then-ties, then reverses) and keeps 51. That is the exact keyset order.
  - Both reads run in parallel (`Promise.all`), adding ≈ one round trip of latency, not two.
  - T17 q3a/q3b time the older form.
  - The tests' all-ties paging case (Test strategy §3 AC-13) uses these forms.
- There is no row cap (UX Q-1 (a)) and no count query (UX §2a 4).
- **Scope rules (UX Q-8 (a), A-4 (a)):** a CA always gets `center_id=eq.<active center>`, and any `scope=` parameter from a CA is ignored. A PA gets the active center or `center_id=is.null`; `scope=all` (or any other value) is ignored and falls back to the active center. RLS would also hide other centers' rows.
- Query parameters on `/console/audit` (`from`, `to`, `category`, `scope`, `before`, `after`) are untrusted. An invalid value falls back to the default (no filter, or the first page), never an error page. The page never renders a parameter's text.
- `before`, `after` and `subject_membership_id` are read only to build the summary line and the member link. The page does not render raw JSON or ids (UX §2f).
- **Reason masking (A-8 (a); plan P-4, architect plan review A-R4).** `maskReasonPhones(reason)` in `apps/web/lib/audit-copy.ts` handles only the free-text `reason` column (D-23 checks only `before`/`after`).
  - **Match:** it finds every match of `/\+?\d(?:[ .\-]?\d){9,}/g`: an optional `+`, then 10 or more digits, each pair separated by at most one space, dot or hyphen.
  - **Mask:** for each match, `d` is its digits only.
    - If `d` is 10 digits starting 6–9, or `0`/`91`/`091` followed by such 10 digits, the match is replaced by `maskPhoneIN('+91' + last10(d))` → `+91 •••••• 1234`.
    - Otherwise (landlines, foreign numbers, long ids) it is replaced by `•••`.
  - Over-masking a long order or reference number in a reason is accepted. Under-masking is not.
  - `maskPhoneIN` comes from `@wp/domain` (unchanged). Null → "—".
  - The audit page is the only consumer. Member detail keeps showing ledger reasons unmasked as today; 03 behaviour is unchanged.
  - Vitest cases: `9876543210`, `+91 98765 43210`, `+91-98765-43210`, `098765 43210`, `91 9876543210`, `98765.43210`, an 11-digit landline `0413 2223344`, a 12-digit id, `5123456789` (→ `•••`), digits < 10 (unchanged), two numbers in one reason. The summary copy, the actor fallback labels and the "Guest" / "System" words belong to the designer.

### Mobile (07-B) `queue-action` action `guest` [07-B addendum for the exact key-set rules]
`{action:'guest', idempotencyKey, centerId, teaFlavorId|null, surprise, temperatureId, shakeId}`, validated by `validateQueueRequest` like the other actions. Retries follow D-48 (same key only after no answer).
- 200: `{ok:true, visitId, tokenNo, serviceDay, acceptedAt, tea:{orderId,state,label,temperatureLabel,surprise}, shake:{orderId,state,label}}`.
- Codes: `forbidden`, `center_inactive`, `shake_required`, `invalid_order`, `menu_item_unavailable`, `invalid_request`, `pin_change_required`, `idempotency_conflict`, `rate_limited`.
- `centerId` is the center the queue screen shows. It is not authZ: SQL decides `forbidden`. This needs a D-29 amendment (A-6).

## UX flows & screens
(designer, 12 Dec; merged by the orchestrator. Codes and audit action names: the architect's API section wins.)
_Designer section (draft 12 Dec 2026, for the orchestrator to merge into spec.md; source `spec-ux.draft.md`). The architect's API, codes and column names win; every name here marked "proposed" is a request to the architect (see §9 Reconciliation)._

Binding inputs: intent (approved 12 Dec 11:05 IST; O-1..O-10 as recommended), architecture (D-23, D-27, D-30, D-36, D-41, D-46, D-48, D-51, D-55, D-56, D-57; accessibility "text + icon, staff ≥ 48 dp"), `sdlc/product/references/ui-reference.md`, 03 console code (member detail, `MemberActions`, `RecordSubscriptionDialog`, `OpeningBalanceDialog`, `VoidEntryAction`, `ConfirmWithReasonDialog`, `LedgerHistoryTable`, `ConsoleShell`, `nav.ts`), 05 mobile code (`QueueScreen`, `QueueOrderCard`, `WaitingForTeaCard`, `CancelSheet`, `QueueMoreSheet`, `NotServedScreen`, `BottomSheet`, `ReasonPicker`), 04 `OrderScreen` + `ChoiceGroup`, and the 05 spec UX section (style and depth model). The PRD docx and prototype v0.3 were not re-read in this session; ADM-03/ADM-04 wording is taken from the intent [Likely complete].

Everything is tagged **[A]** (07-A, console only, no `apps/mobile` change) or **[B]** (07-B, mobile + guest). Example data: "E2E Center", "E2E Member" (read-only fixture names); writes use a never-deleted pool member shown as "E2E Tmp Member".

### 0. Cross-cutting rules (07 additions)
1. **Words.** "Adjust credits" (console button and dialog), "adjustment" (noun, console), "Correction" (Android member label, 07-B), "Audit log" (page), "Guest" (walk-in with no account), "Add guest" (staff button), "guest visit". Never "override" in UI copy (the PRD term is internal; admins understand "adjust"). Never "fine", "penalty" or "bonus". Credits as "1 credit" / "n credits" (console), "shake(s)" on Android member screens (03 rule unchanged).
2. **Signs.** Every credit change is shown with an explicit sign and a true minus (`formatCreditChange`, U+2212) and, for screen readers, "n credits added/removed" (03 pattern, `LedgerHistoryTable.tsx` l.93–98) [Certain].
3. **No personal data beyond the existing rules.** The audit view shows no phone (not even masked: the audit log has no need for it), no PIN, no hash, no UUID, no request id, no raw JSON; names are per-center display names or 02-readable profile names, resolved at read time (D-23, D-37). Guests have no identifier at all (O-4 (a)): the token is the only handle.
4. **Explicit center (D-30).** The adjustment server action passes the membership id and the center the member detail page was rendered for; it never reads the `wp_active_center` cookie. The guest action passes the Queue's center id from the screen (the staff device preference checked against the staff member's own assignments; 05 §1), never a param (D-51).
5. **Focus rules** are 02/03 console rules (dialog focus trap, Esc, focus back to the trigger, "Fix n field(s) to continue.") and 04/05 Android rules (focus or announce, never both; focus-only refusal lines).
6. **Console disabled controls** keep the existing console style (`disabled:opacity-50`, `MemberActions.tsx` l.26) for consistency inside 07; the ui-reference "no opacity fade" rule (from 04) is re-flagged in §11, not fixed piecemeal here.

---

### 1. [A] Console: Adjust credits (member detail)

| | |
|---|---|
| Purpose | Let a center admin or platform admin correct a member's balance at this center by a free amount (1–100, add or remove) with a mandatory reason; optionally tie a +1 to one visit (O-2 (b)) so a served-shake or late refund is provable and cannot be given twice. |
| Who sees it | Console viewers only, i.e. `center_admin` of the center and `platform_admin` (staff cannot open the console at all: the 02 console admission refuses them) [Certain: `nav.ts` l.2 `ConsoleRole`]. Hidden (not disabled) on the viewer's own membership (D-41): the existing line "This is your own membership. Another admin must record your credits or change your status or name." covers it [Certain: `MemberActions.tsx` l.21, l.75–81]. |
| Entry points | (1) **"Adjust credits"** button in the member detail action row, directly after "Record subscription" (secondary style, `ACTION_BUTTON`). (2) **Row action "Give back 1 credit…"** on a history row of type `debit` (the "Shake" row with a token), which opens the same dialog pre-linked to that visit (§1c). |
| Layout | Web dialog (ui-reference "Dialog", 420 px, `Modal`), two steps in one dialog: **Step 1 Edit** → **Step 2 Check**. One idempotency key per send attempt under D-48: a new key after any definite answer (ok or refusal, e.g. `would_go_negative`, `already_refunded`); the same key only after no answer (network error, timeout, 5xx); a changed value always gets a new key. This replaces the earlier `nextKey` reuse after an answered refusal, which replayed the stored refusal with a stale balance (amended 13 Dec 14:03, owner, review #6). |

#### 1a. Step 1 "Edit" (top button, no visit)
TAB order = DOM order:
1. Title (h2): **"Adjust credits for {name}"**.
2. "Fix n field(s) to continue." (`role="alert"`, only after a failed check; 03 pattern).
3. Consequence line: **"Adds or removes credits at {center} to correct the balance. {name} sees the change in their history, but not the reason."**
4. Paused info (only when paused; `role="status"`, ink on line, as `RecordSubscriptionDialog.tsx` l.189–193): **"Their membership is paused. The change is recorded, but they can't order until it is resumed."**
5. **Change** — `fieldset` + `legend` "Change", two radio buttons (native `input type="radio"`, each label row ≥ 48 px high): **"Add credits"** / **"Remove credits"**. **No default** (a wrong default is the most likely costly slip). Error: **"Choose add or remove."**
6. **Credits** — text input, `inputMode="numeric"`; help **"A whole number from 1 to 100. For a plan the member bought, use Record subscription instead."**; error **"Enter a whole number from 1 to 100."** (same rule and copy as a grant; `GRANT_MAX` 100).
7. **Reason** — textarea, 3–200 characters trimmed (ui-reference "Reason field"); help **"For example: shake served twice on 9 Dec by mistake."**; error **"Enter a reason (at least 3 characters)."**
8. Live preview (`aria-live="polite"`, min height kept so nothing jumps), only when direction and a valid quantity are set and the balance is known:
   - add: **"Balance now: {b} → after: {b+n} credits at {center}."**
   - remove, result ≥ 0: **"Balance now: {b} → after: {b−n} credits at {center}."**
   - remove, result < 0: shown as a warning, not yet an error (danger text, "!" glyph `aria-hidden`): **"! {name} has {b} credits at {center}. You can remove at most {b}."**
9. Alert slot (`DialogAlert`, server codes that belong to no field; §1e).
10. Buttons: primary **"Review change"** · secondary **"Cancel"**.

Client checks on "Review change" (nothing is sent in step 1): direction chosen; quantity valid; reason valid; for remove, `n ≤ b` when the balance is known (error under Credits: **"You can remove at most {b} credits. The balance can't go below 0."**). Focus moves to the first invalid field (03 pattern, `FIELD_ORDER`). If all pass → step 2.

Initial focus: the "Add credits" radio (first field). If the balance is unknown ("Balance unavailable" on the page; `page.tsx` l.307), the button **"Adjust credits"** is shown **disabled** with the visible reason under the action row: **"Balance unavailable. Reload the page to adjust credits."** (an adjustment without a known "before" defeats the check step) [Likely; Q-3].

#### 1b. Step 2 "Check" (confirmation)
Same dialog, content replaced; the title stays **"Adjust credits for {name}"** and a sub-heading (h3, `tabIndex=-1`, receives focus on entry so a screen reader reads the summary first) **"Check the change"**, then a summary box (mint/40 like the void summary, `VoidEntryAction.tsx` l.95):

| Row | Value |
|---|---|
| Change | **"+{n} credits"** / **"−{n} credits"** (sr: "{n} credits added/removed") |
| Visit | only when linked: **"Token {012} · {date}"** (sr "token 0 1 2") |
| Reason | the trimmed reason, as typed (plain text, wraps) |
| Balance | **"{b} → {b±n} credits at {center}"** (bold) |

Line under the box: **"This can't be undone. To reverse it, make another adjustment."**

Buttons (TAB order): primary **"Add {n} credits"** / **"Remove {n} credits"** (`n = 1`: "credit") · **"Back"** (returns to step 1 with every value kept; focus to the Change fieldset) · **"Cancel"**. Remove uses the danger button style (`dangerButtonClass`, danger text on `#f7e8df`); add uses primary. Busy: **"Adding…"** / **"Removing…"** + inputs and Back/Cancel disabled, Esc ignored (`Modal busy`), one request in flight (`inFlight` ref) [Certain: pattern in `OpeningBalanceDialog.tsx` l.58–78].

Why a separate check step when grants have none: an adjustment is free-form, has no receipt or order ID to anchor it, and a sign slip is the one error the ledger cannot quietly undo (it needs a compensating entry with its own reason). One extra click on a rare, admin-only desk action is cheap (principle 1 is about the counter, not the console).

#### 1c. Linked to a visit (O-2 (b)) — "Give back 1 credit…"
- **Shown** on a history row only when all hold: type `debit`, a token is present, not the viewer's own membership, the visit is **not active** (still in the queue: staff cancel at the counter instead), and the visit has **no refund and no linked adjustment** yet (proposed read flag `visit_credit_returned`, §9 R-2). Otherwise no button (the existing Refund/Adjustment row with the same token already tells the story).
- Button (row Action column, like "Void"; ≥ 48 px high, green outline): **"Give back 1 credit…"**, sr-only suffix **" for token 0 1 2"**.
- Opens the dialog in **linked mode**: step 1 shows a read-only summary (same box style) **"Visit: Token 012 · 9 Dec 2026, 10:15 am · Shake −1"**; **Change is fixed to "Add credits"** and **Credits fixed to 1** (rendered as read-only text "Add 1 credit", no inputs; the radio and number field are not shown); Reason as §1a (help **"For example: shake was served but spilled; member asked on 11 Dec."**); preview "Balance now: b → after: b+1 credits at {center}."; primary "Review change". Step 2 as §1b with the Visit row; primary **"Add 1 credit"**.
- Initial focus in linked mode: the Reason field.
- Why fixed +1: one shake = one credit; a visit is only ever debited 1 (D-03), so "give back more than was taken for this visit" is a free adjustment, not a visit refund [Likely; architect confirms the DB shape, §9 R-1; Q-2].
- After success the row button disappears (the refresh brings the new "Adjustment · Token 012 · +1" row); focus goes to the history h2 "History at {center}" (as after a void; `VoidEntryAction.tsx` l.26–64) [Certain: pattern].

#### 1d. Success
Dialog closes; toast (ink, 4 s, `role="status"`): add **"{n} credits added for {name} (adjustment)."** · remove **"{n} credits removed for {name} (adjustment)."** · linked **"1 credit given back for {name}, token {012}."** (`n = 1` → "1 credit"). The page refreshes from the server (balance card + history). Focus: top button → back to "Adjust credits" (Modal default); row action → history h2 (§1c).

#### 1e. Refusals and failures (exact copy; codes proposed, architect owns names)
| Case | Where | Copy / behaviour |
|---|---|---|
| Below 0 (server `would_go_negative`, e.g. a check-in debited between page load and send) | alert in step 2, dialog stays, page refreshes behind it (`refresh: true`), then **the dialog returns to step 1** with the refreshed balance in the preview | **"You can't remove {n} credits: {name}'s balance at {center} is now {b}. The balance has been refreshed."** When the reply carries no balance: **"You can't remove {n} credits: it would take {name}'s balance at {center} below 0. The balance has been refreshed."** Needs a new `errorCopy` variant (today's copy says "void this entry", `errorCopy.ts` l.240–241) — proposed ctx `ledgerAction: 'adjust'`, default unchanged so 03 fixtures stay green. |
| Own membership (D-41; server `forbidden` for a stale page, e.g. the viewer was just attached as a member) | alert + "Reload" | existing **"You don't have permission to do this. Reload the page to see your current access."** (no new copy; the page then shows the self line) |
| Not permitted (role removed while the dialog was open) | server action redirects to `/console/access-changed` (existing `isRedirectError` path) or `forbidden` alert as above | existing 02 copy |
| Inactive center (`center_inactive`) | alert | existing: center admin **"{center} is inactive."**; platform admin **"{center} is inactive. Reactivate it before changing members."** [Certain: `errorCopy.ts` l.205–208] |
| Visit already given back (`already_refunded` or proposed `visit_already_adjusted`) | alert, page refreshes behind it (row button disappears) | **"Token {012} already had its credit given back (refund or adjustment). Nothing was changed."** |
| Visit still active (proposed `visit_active`) | alert | **"Token {012} is still in the queue. Cancel it at the counter instead."** |
| Visit not of this member / gone (`not_found`) | alert, refresh | existing member `not_found` copy **"{name} is no longer on your member list at {center}. The page has been refreshed."** if the membership is gone; for a visit mismatch the generic **"Something went wrong. Try again."** (cannot happen from the UI; it is a stale or forged request) |
| Quantity / reason refused by the server (`invalid_quantity`, `reason_required`) | field error, back to step 1, focus on the field | as §1a (needs `QuantityKind` `'adjustment'` → max 100; today any non-grant kind reads the opening-balance max 200, `errorCopy.ts` l.233) |
| Double submit | none | `inFlight` ref + disabled button: one request; a second click does nothing |
| No answer / network / 5xx | alert in step 2 | **"Something went wrong. Try again."** (existing generic). Pressing the primary again re-sends **the same key** (no answer was received), so a lost reply cannot double the adjustment. Changing a value (via Back) makes a new key, and so does any definite answer (amended 13 Dec 14:03, owner, review #6). |
| `rate_limited` | alert | existing **"Too many changes in a short time. Wait a minute and try again."** |
| `idempotency_conflict` | alert | existing **"This form changed after it was sent. Close it and try again."** |
| Offline | banner (console shell) | primary disabled (existing `!online` rule); the action-row button disabled too |

#### 1f. History table: how an adjustment row reads [A]
| Column | Value |
|---|---|
| Date | as today |
| Entry | **"Adjustment"** (console label for the new entry type) |
| Token | `012` when linked to a visit, else empty (sr "token 0 1 2"). Needs `tokenNo` for the new type too (`page.tsx` l.184 today limits it to `debit`/`refund`) |
| Change | **"+2"** / **"−2"** (sr "2 credits added/removed") |
| Reference | the reason (as opening balance and refund rows: `reference = reason`, `page.tsx` l.177) |
| By | actor name if readable, else role (unchanged rule) |
| Action | none (an adjustment is never voidable; reverse it with another adjustment) |

Empty-history copy changes from "No credits recorded yet. Record their subscription or add an opening balance from the paper register." — **unchanged** (an admin with an empty history should record a plan first; adjusting from 0 only adds) [Likely].

#### 1g. States of the member detail page affected by 07-A
| State | Behaviour |
|---|---|
| Loading | existing console "Loading…" (route `loading.tsx`) |
| Read error | existing "We couldn't load this member." / "We couldn't load the history." cards; with the history unreadable the balance is unknown → "Adjust credits" disabled with the §1a reason |
| Not visible | existing "This member isn't on your member list." (no button) |
| Own membership | self line, no "Adjust credits", no "Give back 1 credit…" on any row |
| Paused | button shown; paused info inside the dialog (§1a 4) |
| Inactive center | button shown; server answers `center_inactive` (as every other ledger write; the console shows members of an inactive center only to platform admins) [Likely] |
| Narrow (< 768 px) | action row wraps (existing `flex-wrap`); dialog is full width minus 16 px; the history table scrolls horizontally (existing `overflow-x-auto`); "Give back 1 credit…" stays in the Action column |

---

### 2. [A] Console: Audit log `/console/audit` (O-6)

| | |
|---|---|
| Purpose | Read-only, newest-first list of who changed what at a center, with the reason, so center admins can review staff refunds, cancels, adjustments and role changes, and the release-gate AC "audit entry is visible" is met. |
| Who | `center_admin`: rows of the **active center** only (switch with the existing header center picker). `platform_admin`: active center by default, plus a **Scope** filter "Platform (no center)" (A-4 (a), owner 12 Dec 11:32: no "All centers" scope). Staff: no console, no access. |
| Entry points | Console nav **"Audit log"** (O-9: added by 07 directly after "Members"; 08 rebases its entries after it). Deep link `/console/audit?…` with filters in the URL (GET form), shareable between admins of the same center. |
| Reads | Proposed: one `security_invoker` view or RLS'd read (architect), already resolving `actor_display`, `object_display`, `summary` inputs; names under the reader's RLS (D-23, D-37). The page formats everything on the server; no client-side fetch. |

#### 2a. Layout (top to bottom; TAB / reading order)
1. h1 **"Audit log"** (`tabIndex=-1`, focus target after filtering).
2. Intro (14, muted on cream): center scope **"Who changed what at {center}, newest first. Entries can't be edited or deleted."**; platform scope **"Platform changes that belong to no center, newest first. Entries can't be edited or deleted."**
3. **Filters** — `<form method="get" action="/console/audit" aria-label="Filter the audit log">`, one row at ≥ 1024 px, stacked below 768 px:
   - **From** (`input type="date"`, label "From", optional) · **To** (`type="date"`, label "To", optional). Dates are center-local service dates (the center's timezone; platform scope uses Asia/Kolkata). Help under the pair (muted 12): **"Leave empty to see all dates."**
   - **Category** (`select`, label "Category"): **All categories** (default) · **Credits** · **Members** · **Staff and accounts** · **Queue and visits** · **Centers and settings**.
   - Platform admin only — **Scope** (`select`, label "Scope"): **"{active center name}"** (default; omitted when there is no active center) · **Platform (no center)**.
   - Buttons: primary **"Apply filters"** · link **"Clear filters"** (only when any filter is set; goes to `/console/audit`).
   - Validation (server-rendered; the GET form also checks on submit): To before From → error under To **"The end date must be on or after the start date."**, focus to To, nothing loaded with the bad range (the list keeps the previous URL's rows). A malformed URL value (bad date, unknown category or scope, scope from a center admin) is **ignored and treated as empty**, never echoed into the page; a center admin's `scope=` is always ignored (D-30 spirit: the page decides scope from the viewer's role and active center).
4. **Result line** (`role="status"`, polite, updated after each filter submit). No total count (no count query) [Likely; architect may offer a cheap count]. **Exact copy, decided 12 Dec (designer, A9 blocker):**
   - Base: **"Showing entries {first date} – {last date} on this page."** The dates are the Time-column dates (center-local, "1 Dec 2026") of the first and last row shown. When both rows fall on the same date, the base is **"Showing entries from {date} on this page."**
   - Prefix: present when **any** of Category, From or To is set. It is always two parts, **"{category part} · {date part}. "**, so the line always starts with the category part. Scope never adds a prefix (the caption and intro name it).
     - Category part: the selected category label ("Credits", "Members", "Staff and accounts", "Queue and visits", "Centers and settings"), or **"All categories"** when only dates are set.
     - Date part: From and To in the same month **"1–12 Dec 2026"**; different months, same year **"28 Nov – 12 Dec 2026"**; different years **"28 Dec 2026 – 3 Jan 2027"**; From = To **"12 Dec 2026"**; From only **"from 1 Dec 2026"**; To only **"until 12 Dec 2026"**; neither (category only) **"all dates"**.
   - Every combination:

     | Filters | Result line |
     |---|---|
     | none | "Showing entries 3 Dec 2026 – 12 Dec 2026 on this page." |
     | category only | "Credits · all dates. Showing entries 3 Dec 2026 – 12 Dec 2026 on this page." |
     | dates only | "All categories · 1–12 Dec 2026. Showing entries …" |
     | both | "Credits · 1–12 Dec 2026. Showing entries …" |
     | one date only | "Credits · from 1 Dec 2026. Showing entries …" / "All categories · until 12 Dec 2026. Showing entries …" |

   - 0 rows: the result line is empty. The dashed empty card (§2e) is the only message, so nothing is announced twice.
   - Invalid URL values are ignored (§2a 3), so they never appear in the prefix.
5. **Table** (≥ 768 px) with `<caption class="sr-only">` **"Audit log for {center}"** / **"Platform audit log"**. Columns (scope="col"): **Time** · **Who** · **Action** · **About** · **Reason** · **Details** (no Center column: every page shows one scope, A-4 (a)).
6. **Paging**: 50 rows per page, keyset newest first. Links (≥ 48 px, green underline) under the table: **"← Newer entries"** (hidden on the first page) · **"Older entries →"** (hidden on the last page). Each page change keeps the filters, scrolls to and focuses the h1, and the result line reads the new range (Q-1).
7. Footer (muted 12): **"Times in {center timezone}. Phone numbers and PINs are never recorded here."**

#### 2b. Columns: what each cell shows
| Column | Content | Never |
|---|---|---|
| Time | **"12 Dec 2026, 10:15 am"** (en-IN, center timezone; the member-detail `formatDateTime`); the Time cell of row *i* is the focus target `#audit-row-<i>` | seconds, ISO strings |
| Who | first line: actor name if the reader can read that profile under 02 RLS (as member detail l.160–166), else the role word; second line (muted 12): role word **"Platform admin"**, **"Center admin"**, **"Staff"**. `actor_role='self'` → **"Member"** (the person is in About) or, for `account.pin_changed`, **"Account holder"**. `actor_role='system'` (day close, the 02 migration row) → **"System"**, second line **"Automatic"**. | phone, user id |
| Action | plain words from §2c (bold) | the action code (except in the unknown fallback) |
| About | §2d object text; a member name links to member detail only when the membership is at the active center (center scope), else plain text | phone, ids |
| Reason | the stored reason (plain text, escaped, wraps, max 200 chars), with phone-like digit runs masked by the 03 rule (A-8 (a)), or **"—"** | an unmasked phone typed into a reason |
| Details | §2c change summary, built only from allow-listed keys of `before`/`after`; **"—"** when none | raw JSON, ids, codes of unknown keys |

#### 2c. Plain-language action names and change summaries (every existing action + 07)
Existing actions found in `supabase/migrations` (non-down) [Certain: grep of `insert into public.audit_events`]. Category in brackets. Summary keys used are the ones those inserts write [Certain unless marked].

| Action code | Action (shown) | Category | Details (summary) |
|---|---|---|---|
| `center.created` | Center created | Centers and settings | "Timezone {tz}" |
| `center.deactivated` | Center deactivated | Centers and settings | "Active → Inactive" |
| `center.reactivated` | Center reactivated | Centers and settings | "Inactive → Active" |
| `platform.settings_changed` | Platform settings changed | Centers and settings | only changed values, e.g. "Staff refresh 2 s → 3 s · TV refresh 2 s → 2 s · TV keeps served orders 60 s → 30 s" [Likely: before/after keys `staff_poll_interval_ms`, `tv_poll_interval_ms`, `tv_served_linger_s`] (center_id null → platform scope only) |
| `role.assigned` | Role given | Staff and accounts | "{Staff \| Center admin \| Platform admin}" + " · existing account" when `existing_account` |
| `role.removed` | Role removed | Staff and accounts | "{role} removed" |
| `account.created` | Account created | Staff and accounts | "{role} · must set own PIN" |
| `account.pin_reset` | PIN reset | Staff and accounts | "Temporary PIN set" + " · lock cleared" when `before.locked` was true |
| `account.pin_changed` | PIN changed | Staff and accounts | "Own PIN set" (center_id null → platform scope only) |
| `member.created` | Member added (new account) | Members | "Privacy notice v{n} confirmed · must set own PIN" |
| `member.attached` | Member added (existing account) | Members | "Privacy notice v{n} confirmed" |
| `member.renamed` | Member name changed | Members | "Display name changed" (old/new names are not in the row, D-23) |
| `member.paused` | Membership paused | Members | "Active → Paused" |
| `member.resumed` | Membership resumed | Members | "Paused → Active" |
| `credit.granted` | Subscription recorded | Credits | "+{n} credits · order {ref} · balance after {b}" |
| `credit.opening_balance` | Opening balance added | Credits | "+{n} credits · balance after {b}" |
| `credit.voided` | Entry voided | Credits | "{Subscription \| Opening balance} voided · −{n} credits" |
| `credit.refunded` | Credit refunded | Credits | "+1 credit · token {012} · balance after {b}" |
| `visit.checked_in` | Checked in | Queue and visits | "Token {012} · 1 credit used" |
| `order.advanced` (by `after.state`, `after.kind`) | tea/shake `preparing` → **"Started preparing"**; `served` → **"Marked served"**; tea `completed` → **"Tea done"** | Queue and visits | "{Tea \| Shake} · token {012} · {In queue → Preparing}" (staff pill words, 05 §0 2) + " · shake unlocked" / " · visit complete" |
| `visit.cancelled` | Visit cancelled | Queue and visits | "Token {012} · credit refunded" when `refund_entry_id` set, else "Token {012} · no refund"; guest: "Token {012} · guest" |
| `visit.day_closed` | Visit ended at day close | Queue and visits | "Token {012} · not served · no refund" |
| **07** `credit.adjusted` (proposed name) | Credits adjusted | Credits | "+{n} credits · balance after {b}" / "−{n} credits · balance after {b}" / linked "+1 credit · token {012} · balance after {b}" |
| **07-B** guest creation (proposed `visit.guest_added`) | Guest visit added | Queue and visits | "Token {012} · guest" |
| any other / future code | **Other change** | shown under "All categories" only | Details: the action code in monospace, e.g. "`member.something`" (it is a fixed code, never personal data) |

Orders on a guest visit reuse `order.advanced` / `visit.cancelled` / `visit.day_closed`; About shows "Guest" (§2d).

#### 2d. About (object) text
| Object | Text |
|---|---|
| Membership / ledger entry of a member | member display name **at that center** (D-37), linked in center scope |
| Member visit / order | **"{name} · token {012}"** |
| Guest visit / order | **"Guest · token {012}"** (no name exists) |
| Account / role assignment | person's profile name if readable under 02 RLS, else **"A person"**; role rows add " · {role}" |
| Center | center name |
| Platform settings | **"Platform settings"** |
| Not resolvable (e.g. a membership the reader cannot see any more) | **"—"** |

#### 2e. States
| State | Behaviour |
|---|---|
| Loading | console route "Loading…" (`loading.tsx`, `role="status"`) |
| Read error | card (`role="alert"`): **"! We couldn't load the audit log."** + link **"Try again"** (same URL); filters stay usable |
| Empty, no filters | dashed card: **"Nothing recorded at {center} yet. Changes made in the console and at the counter appear here."** (platform scope: **"No platform changes recorded yet."**) |
| Empty with filters | dashed card: **"No entries match these filters."** + link **"Clear filters"** |
| Past the last page (stale cursor) | the empty-with-filters card with **"Back to the newest entries"** link instead of "Clear filters" |
| No permission | staff/members never reach the console (02 admission); a center admin whose active center was revoked → existing `/console/access-changed`; a platform admin with no centers sees the page in **Platform (no center)** scope by default |
| Center switched (header picker) | page re-renders for the new center; filters kept, paging cursor dropped (first page) |
| Offline | console banner; "Apply filters" and the paging links stay as plain navigation but "Apply filters" is disabled (`!online`) with the reason under it **"Connect to the internet to filter."** |
| Narrow (< 768 px) | the table becomes a list of cards, one per entry (`<ol>`), each a `<dl>`: Time (as the card's first line, focus target) · Who · Action (bold) · About · Reason · Details; filters stack full width; paging links full width |
| Long reason | wraps; no truncation, no "show more" (max 200 chars) |

#### 2f. Never shown (privacy checklist for the verifier)
Phones in any form (full, masked, last 4), PINs, hashes, user/membership/visit/entry/request UUIDs as visible text or in accessible names (ids may appear only inside member-link and paging-link `href`s, UX-AC-15), `request_id`, IPs, raw `before`/`after` JSON, consent actor ids, another center's rows in center scope (RLS, intent metric 2), reasons from `membership_status_changes`/`credit_ledger_notes` other than the audit row's own `reason`.

---

### 3. [A] Console navigation
- `nav.ts` gains one link **"Audit log"** → `/console/audit`, roles `platform_admin`, `center_admin`, **no** `needsCenter` (a platform admin with no centers still has platform rows), placed **after "Members"** and before the existing `soon` items [Certain: `nav.ts` l.15–34 is the one config array "07 ∥ 08 each add an entry here"].
- `aria-current="page"` on `/console/audit` (existing `current()` rule covers it).
- The `{ kind: 'soon', label: 'Credits' }` placeholder **stays** (Q-5 (b), owner 12 Dec 11:32); "Audit log" is inserted before it.

---

### 4. [B] Android: Add a guest (staff, at the counter; O-3 (a))

#### 4a. Entry and tap budget
- **"Add guest"** text button in the Queue header, between the center name and "Change" (≥ 48 × 48 dp, green 16 semibold, label **"Add guest visit"**). Shown for every staff and center-admin user of the Queue (center admins act through their staff role). Header already wraps (`flexWrap`, `QueueScreen.tsx` l.809), so at 320 dp / 200 % the buttons move to a second row rather than truncate.
- **Taps:** "Add guest" (1) → drink choices (tea flavor, temperature, shake; 1-option groups are preselected as in 04, `OrderScreen.tsx` l.99–101) → "Add guest visit" (2) → "Done" on the token panel (3). **3 taps plus the drink choices** (intent metric 5). testIDs (builder adds, tester lists): `queue-add-guest`, `guest-submit`, `guest-done`, `guest-token`.

#### 4b. Sheet "Add a guest" (`BottomSheet`, scrolls; no route, no params, D-51)
TalkBack order:
1. Title (h2) **"Add a guest"** + "Close" (header row, 05 B9 (g)).
2. Line (ink 16): **"For a walk-in without a membership. Collect cash first; no credit is used."**
3. `ChoiceGroup` **"Tea flavor"** (menu flavors + **"Surprise me"**, sub "We pick a flavor for you", as 04), `ChoiceGroup` **"Tea temperature"** (row layout), `ChoiceGroup` **"Shake"** (heading **"Shake"**, not "uses 1 credit"). Same validation copy as 04: **"Choose a tea flavor."**, **"Choose a tea temperature."**, **"Choose a shake."**; a failed submit focuses the first incomplete group (04 F1).
4. Summary card: complete → **"{Ginger} · {Warm} — tea"** / **"{Vanilla} — shake"** / divider / **"Guest pays in cash at the counter."**; incomplete → **"Choose a tea and a shake to see the order."**
5. Primary (56 dp, green): **"Add guest visit"**; busy **"Adding…"** (spinner hidden, one element); offline: disabled (ui-reference "Disabled") with **"Connect to the internet to add a guest."** under it.
6. Secondary **"Cancel"** (closes; disabled while busy).

Menu: read once on open for the Queue's center (staff RLS on `menu_items`, D-56). No menu yet → dashed card **"{center} hasn't set up its drink menu yet. Ask your center admin."**, primary hidden. Menu read error → **"! We couldn't load the menu."** + "Try again".

#### 4c. Result: the token to read out
On acceptance the sheet content is replaced (no navigation) by:
- Token block (mint, radius 24): eyebrow **"GUEST TOKEN"**, token **`015`** (64 sp bold, tabular, `maxFontSizeMultiplier` 1.5; spoken "Guest token 0 1 5"), focused on appearance (one focus event, no live region).
- Line: **"Read this out to the guest. Their tea joins the tea queue now; the token shows on the TV."**
- Order line (muted): **"Ginger · Warm · Vanilla"**.
- Primary **"Done"** (56 dp) → closes; focus returns to "Add guest"; the Queue reads once (the new tea card appears at the bottom of the Tea tab, FIFO); toast **"Guest token 015 added."** (polite, 4 s). One short vibration (40 ms) on acceptance, as other confirmed staff actions (05 §0 5).
- Hardware back / Close on the result = Done.

#### 4d. Failures (codes proposed; reuse 04/05 where they exist)
| Case | Copy / behaviour |
|---|---|
| No answer (network, 15 s, 5xx) | alert in the sheet, focused: **"! We couldn't confirm the guest visit. Try again to check."** + **"Try again"** (same idempotency key, D-48) + **"Change drinks"** (unlocks choices; new key on the next submit). The queue keeps polling behind the sheet, so a visit that did go through is visible. |
| `menu_item_unavailable` | 04 copy **"That choice isn't available now. Choose another."** + menu re-read |
| `invalid_order` / `shake_required` | 04 copy, focus to the group |
| `forbidden` / `center_inactive` | sheet closes; Queue §2g screens (05) |
| `unauthorized` / `pin_change_required` | 02 R9 sign-in path |
| `rate_limited` | **"Too many changes in a short time. Wait a minute and try again."** |
| token cap reached (9999/day, D-46; server `error`) | generic **"We couldn't add the guest visit. Ask your center admin."** [Uncertain: practically unreachable] |
| any other code | **"We couldn't add the guest visit. Try again."** (new key next time) |

#### 4e. Guest rows in the staff queue
- `QueueOrderCard` and `WaitingForTeaCard`: where a member card shows the member name (Row 2), a guest card shows a **"Guest" tag**: pill ink on `line` (9.87:1), glyph **"◇"** hidden from TalkBack + text **"Guest"**. Chosen by the visit kind flag from the read (proposed `visit_kind = 'guest'`), **never** inferred from a null name.
- Card summary (TalkBack): **"Token 0 1 5, guest, Ginger, warm, in queue, waiting 2 minutes."**
- Tea `served` on a guest card adds a muted line under the button: **"No app for guests: tap Tea done when they finish."** (members can tap "Done with tea" themselves; guests cannot).
- All forward actions unchanged (same buttons, beat, vibration; ≤ 2 taps per state change).
- TV: unchanged (token, counter, state only).

#### 4f. Cancel a guest visit
- "⋯" → "Cancel visit…" as 05. `CancelSheet` in **guest mode**: title **"Cancel token 015?"**; line **"Guest · Ginger · Warm · Vanilla"**; consequence **"Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app."**; reason chips unchanged (05 Q-5); **no Refund checkbox and no muted own/refunded line**; primary **"Cancel visit"**, secondary **"Keep visit"**. Toast **"Guest token 015 cancelled."**
- Refusals as 05 §4 (`visit_not_active`, access screens, no answer).
- **Not served (refunds):** guest visits are **not listed** (nothing to refund) — read filter (proposed) or client filter on `visit_kind`.

#### 4g. Member app label for the new ledger entry (O-7 (b), ships with 07-B)
- `ledgerEntryLabel('adjustment', 'android')` → **"Correction"**; console → **"Adjustment"**.
- Android history row: label **"Correction"**, secondary **"Token 012"** when linked, change **"+1"**/**"−2"**; TalkBack **"Correction, token 0 1 2, 9 December 2026, 1 credit added"**. No reason, no actor (D-36).
- Until 07-B ships, Android shows **"Other entry"** with the correct sign and date (unknown-type fallback, `ledgerCopy.ts` l.16–18) [Certain].
- Wallet balance needs no change (SUM).

#### 4h. 07-B UX addendum (can wait; decided after 07-A merges)
- Final placement of "Add guest" if the pilot counter prefers it in "More" (Q-4).
- Guest count anywhere on the Queue (08 OPS-01 owns daily counts).
- Real-phone check of the header at 320 dp/200 % with "Add guest" + "Change" + "More".
- Whether "Surprise me" is offered to guests (default: yes, same menu as members).

---

### 5. Error code → copy (proposed additions; architect owns names)
| Code | Surface | Copy |
|---|---|---|
| `would_go_negative` + ctx `ledgerAction:'adjust'` (new optional ctx; void copy unchanged) | ledger | "You can't remove {n} credits: {name}'s balance at {center} is now {b}. The balance has been refreshed." / no balance: "You can't remove {n} credits: it would take {name}'s balance at {center} below 0. The balance has been refreshed." |
| `invalid_quantity` + `quantityKind:'adjustment'` | ledger | "Enter a whole number from 1 to 100." |
| `already_refunded` / `visit_already_adjusted` | ledger | "Token {token} already had its credit given back (refund or adjustment). Nothing was changed." |
| `visit_active` (new, if the architect refuses active visits) | ledger | "Token {token} is still in the queue. Cancel it at the counter instead." |
| guest no answer | queue | "We couldn't confirm the guest visit. Try again to check." |
| guest other refusal | queue | "We couldn't add the guest visit. Try again." |

### 6. Copy deck (new strings; keys for the builder)
| Key | Copy |
|---|---|
| adjust.button [A] | Adjust credits / Balance unavailable. Reload the page to adjust credits. |
| adjust.step1 [A] | Adjust credits for {name} / Adds or removes credits at {center} to correct the balance. {name} sees the change in their history, but not the reason. / Their membership is paused. The change is recorded, but they can't order until it is resumed. / Change / Add credits / Remove credits / Choose add or remove. / Credits / A whole number from 1 to 100. For a plan the member bought, use Record subscription instead. / Enter a whole number from 1 to 100. / Reason / For example: shake served twice on 9 Dec by mistake. / Balance now: {b} → after: {a} credits at {center}. / {name} has {b} credits at {center}. You can remove at most {b}. / You can remove at most {b} credits. The balance can't go below 0. / Review change / Cancel |
| adjust.step2 [A] | Check the change / Change / Visit / Reason / Balance / {b} → {a} credits at {center} / This can't be undone. To reverse it, make another adjustment. / Add {n} credits / Remove {n} credits / Add 1 credit / Adding… / Removing… / Back |
| adjust.linked [A] | Give back 1 credit… / for token {digits} (sr) / Visit: Token {token} · {date} · Shake −1 / Add 1 credit / For example: shake was served but spilled; member asked on 11 Dec. |
| adjust.toast [A] | {n} credits added for {name} (adjustment). / {n} credits removed for {name} (adjustment). / 1 credit given back for {name}, token {token}. |
| ledger.adjustment [A/B] | console: Adjustment · android (B): Correction · a11y: Correction, token {digits}, {date}, {n} credit(s) added/removed |
| audit.page [A] | Audit log / Who changed what at {center}, newest first. Entries can't be edited or deleted. / Platform changes that belong to no center, newest first. Entries can't be edited or deleted. / Times in {tz}. Phone numbers and PINs are never recorded here. |
| audit.filters [A] | Filter the audit log / From / To / Leave empty to see all dates. / Category / All categories / Credits / Members / Staff and accounts / Queue and visits / Centers and settings / Scope / Platform (no center) / Apply filters / Clear filters / The end date must be on or after the start date. / Connect to the internet to filter. |
| audit.table [A] | Audit log for {center} / Platform audit log / Time / Who / Action / About / Reason / Details / Member / Account holder / System / Automatic / Platform admin / Center admin / Staff / A person / Guest / — / Showing entries {from} – {to} on this page. / Showing entries from {date} on this page. / {category} · {dates}.  (prefix; category = label or "All categories"; dates = "1–12 Dec 2026" / "28 Nov – 12 Dec 2026" / "28 Dec 2026 – 3 Jan 2027" / "12 Dec 2026" / "from {date}" / "until {date}" / "all dates"; §2a 4) / ← Newer entries / Older entries → |
| audit.actions [A] | §2c table "Action (shown)" column + Other change |
| audit.states [A] | We couldn't load the audit log. / Try again / Nothing recorded at {center} yet. Changes made in the console and at the counter appear here. / No platform changes recorded yet. / No entries match these filters. / Back to the newest entries |
| nav [A] | Audit log |
| guest.* [B] | Add guest / Add guest visit / Add a guest / For a walk-in without a membership. Collect cash first; no credit is used. / Shake / {tea} · {temp} — tea / {shake} — shake / Guest pays in cash at the counter. / Choose a tea and a shake to see the order. / Adding… / Connect to the internet to add a guest. / {center} hasn't set up its drink menu yet. Ask your center admin. / We couldn't load the menu. / GUEST TOKEN / Guest token {digits} / Read this out to the guest. Their tea joins the tea queue now; the token shows on the TV. / Done / Guest token {token} added. / We couldn't confirm the guest visit. Try again to check. / Change drinks / We couldn't add the guest visit. Try again. / We couldn't add the guest visit. Ask your center admin. |
| queue.guest [B] | Guest / Token {digits}, guest, … / No app for guests: tap Tea done when they finish. / Guest · {tea} · {temp} · {shake} / Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app. / Guest token {token} cancelled. |

### 7. New and changed shared components (parallel-overlap impact)
| Component | Where | New / changed | Used by | Overlap |
|---|---|---|---|---|
| `AdjustCreditsDialog` (two-step; linked mode) | `apps/web/components/console/` | **new** | 07-A member detail | None with 08. Reuses `Modal`, `FieldError`, `DialogAlert`, `serverAlert`, `nextKey`, `parseCredits`. Not built on `ConfirmWithReasonDialog` (needs fields + a check step). |
| `MemberActions`, `LedgerHistoryTable`, member detail `page.tsx` | existing | **changed**: button, row action, `tokenNo` for adjustments, visit-returned flag | 07-A | Low (08 does not touch member detail) [Likely]. |
| `AuditLogTable` (table ≥ 768, cards below), `AuditFilters` | `apps/web/components/console/` | **new** | 07-A | 08's queue monitor may want the same filter row; propose 08 copies, not generalises (Q-6). |
| audit copy (`auditActionLabel`, `auditCategory`, `auditSummary`) | **`apps/web/lib/audit-copy.ts`** (proposed, web-only) | new | 07-A | Kept out of `packages/domain` so 07-A does not change the Android E2E fingerprint (intent "Android build reuse"); see §9 R-5. |
| `nav.ts` | existing | changed: one link | 07-A | **08 overlap** (O-9): 07 first, 08 rebases. |
| `errorCopy` (`ledgerAction`, `quantityKind:'adjustment'`, new codes) and `ledgerEntryLabel('adjustment')` | `packages/domain` | changed | 07-A web, 07-B mobile | **Fingerprint:** any non-test change under `packages/**` costs one cold Android E2E build; see §9 R-5 / Q-7. |
| `GuestVisitSheet` (wraps `BottomSheet` + 04 `ChoiceGroup`) | `apps/mobile/src/components/queue/` | **new** | 07-B | None (08 is web). `ChoiceGroup` reused unchanged. |
| `QueueOrderCard`, `WaitingForTeaCard`, `CancelSheet` (guest mode), `QueueScreen` (header button), `NotServedScreen` (filter), `LedgerList` (token for adjustments) | existing | changed (optional props only, 05 P-18 rule) | 07-B | Low. |

### 8. UX acceptance criteria ([A] 07-A, [B] 07-B; ♿ accessibility). Fixtures: E2E Center; every write uses a never-deleted pool member (`+91 90000 6xxxx–9xxxx`); center admin and platform admin fixtures; doubles = jest-expo test doubles.
- **UX-AC-1 [A]** Given a center admin on a pool member's detail at E2E Center, then an "Adjust credits" button shows after "Record subscription"; given the same page as a platform admin, then it shows too; given the viewer's own membership, then no "Adjust credits" button and no "Give back 1 credit…" button exist and "This is your own membership. Another admin must record your credits or change your status or name." shows.
- **UX-AC-2 [A]** Given the dialog open, when "Review change" is pressed with nothing filled, then nothing is sent, "Fix 3 fields to continue." shows, "Choose add or remove.", "Enter a whole number from 1 to 100." and "Enter a reason (at least 3 characters)." show under their fields, and focus is on the "Add credits" radio; given credits "101" or "2.5", then "Enter a whole number from 1 to 100.".
- **UX-AC-3 [A]** Given a balance of 3, when "Remove credits" and "5" are entered, then "! E2E Tmp Member has 3 credits at E2E Center. You can remove at most 3." shows live, and "Review change" sends nothing and shows "You can remove at most 3 credits. The balance can't go below 0." under Credits.
- **UX-AC-4 [A]** Given a balance of 3, "Add credits", "2" and reason "Shake served twice on 9 Dec", when "Review change" is pressed, then step 2 shows "Check the change", "+2 credits", the reason, "3 → 5 credits at E2E Center" and "This can't be undone. To reverse it, make another adjustment.", the primary reads "Add 2 credits", and **no request has been sent yet**; when "Back" is pressed, then step 1 shows with every value kept.
- **UX-AC-5 [A]** Given step 2 for "Add 2 credits", when the primary is pressed, then exactly one request is sent (double click included), the button reads "Adding…" while it is out, then the toast "2 credits added for E2E Tmp Member (adjustment)." shows, the balance card reads 5 credits and the history's newest row reads Entry "Adjustment", Token empty, Change "+2", Reference "Shake served twice on 9 Dec", By the viewer's name.
- **UX-AC-6 [A]** Given "Remove credits" "1", then the step-2 primary reads "Remove 1 credit" with the danger style, and after success the toast reads "1 credit removed for E2E Tmp Member (adjustment)." and the row shows "−1" (U+2212) with sr text "1 credit removed".
- **UX-AC-7 [A]** Given a pool member with a served visit (debit row, token shown), then that row shows "Give back 1 credit…"; when pressed, then the dialog shows "Visit: Token {token} · {date} · Shake −1", "Add 1 credit" as fixed text with no direction or credits input, and focus on Reason; after confirming, then the toast reads "1 credit given back for E2E Tmp Member, token {token}.", a new row reads "Adjustment", Token {token}, "+1", the debit row no longer offers "Give back 1 credit…", and focus is on "History at E2E Center".
- **UX-AC-8 [A]** Given a visit that already has a refund (or a linked adjustment), then its debit row shows no "Give back 1 credit…"; given a stale page where the server answers the visit-already-returned code, then the dialog shows "Token {token} already had its credit given back (refund or adjustment). Nothing was changed." and the page refreshes behind it; given an active visit (still in the queue), then no button shows.
- **UX-AC-9 [A]** (server doubles or real stack) Given the server answers `would_go_negative` for a remove, then "You can't remove {n} credits: …'s balance at E2E Center is now {b}. The balance has been refreshed." (or the no-balance variant) shows and the dialog is back on step 1 with the refreshed preview; given `center_inactive`, then "E2E Center is inactive." (center admin) / "E2E Center is inactive. Reactivate it before changing members." (platform admin); given `forbidden`, then the existing permission copy with "Reload"; given `rate_limited` / `idempotency_conflict` / `error`, then the existing 02/03 copies.
- **UX-AC-10 [A]** Given a send with no answer, when the primary is pressed again with unchanged values, then the same idempotency key is sent; given "Back", a changed value and a new send, then a new key is sent; given a definite refusal (e.g. `would_go_negative`), when the primary is pressed again with unchanged values, then a **new** key is sent (amended 13 Dec 14:03, owner, review #6).
- **UX-AC-11 [A] ♿** Given the dialog with keyboard only, then focus starts on "Add credits", arrow keys move within the radio group, TAB reaches Credits → Reason → "Review change" → "Cancel", Esc closes (not while busy), focus stays trapped, and focus returns to "Adjust credits" on close; on step 2 focus lands on "Check the change" and TAB reaches the primary → "Back" → "Cancel"; every field has a visible label, errors are linked by `aria-describedby` and set `aria-invalid`, and the preview is in a polite live region.
- **UX-AC-12 [A] ♿** Given axe on member detail with the dialog open in each step (light theme), then 0 serious/critical violations; the "Give back 1 credit…" button's accessible name is "Give back 1 credit… for token 0 1 2"; buttons and radio rows are ≥ 48 px high; the Token cell reads "token 0 1 2".
- **UX-AC-13 [A]** Given a center admin, then the console nav shows "Audit log" directly after "Members" and opening it marks it `aria-current="page"`; given a platform admin with no centers, then "Audit log" is an enabled link and the page opens in "Platform (no center)" scope.
- **UX-AC-14 [A]** Given a staff refund with reason "Member left", a grant, an adjustment and a pause at E2E Center, when the center admin opens "Audit log", then the rows are newest first with Who (name + role line), Action "Credit refunded" / "Subscription recorded" / "Credits adjusted" / "Membership paused", About = the member's display name at E2E Center, Reason, and Details per §2c (e.g. "+1 credit · token {token} · balance after {b}"); no row of E2E Center B appears (intent metric 2).
- **UX-AC-15 [A]** Given the page HTML and RSC payload, then no phone number in any form (regex `\+?91[ -]?\d{5}[ -]?\d{5}`, "•••"), no PIN, no `request_id` and no raw JSON key (`"before"`, `"after"`, `membership_id`) appears; and no UUID appears in **visible text or any accessible name** (`innerText` of `main`, plus every `aria-label`/`aria-describedby` target text). UUIDs are allowed only inside `href` attributes of member links (`/console/members/<membershipId>`) and of the paging links (keyset cursor `before`/`after`, API "Audit read"); they are never rendered as text (T-4, designer 12 Dec).
- **UX-AC-16 [A]** Given a day-close row, then Who reads "System" with "Automatic" and Action "Visit ended at day close"; given a member check-in row, then Who reads "Member", About "{name} · token {token}", Details "Token {token} · 1 credit used"; given an unknown action code (pgTAP/fixture insert as service role on a disposable stack or a unit test of `auditActionLabel`), then Action "Other change" and the code in Details.
- **UX-AC-17 [A]** (Vitest) Given every action code in §2c, then `auditActionLabel`, `auditCategory` and `auditSummary` return the exact strings in the table for the listed before/after shapes, and no output contains a key or value outside the allow-list (fuzz with extra keys `phone_e164`, `display_name`, `user_id`).
- **UX-AC-18 [A]** Given category "Credits" and From/To = today, when "Apply filters" is pressed, then only credit actions of today show, the URL carries the filters, the result line starts "Credits · …", and focus is on the h1; given To before From, then "The end date must be on or after the start date." under To with focus there; given `?scope=all` from a center admin or `?category=bogus`, then the page shows the default scope/category with no error and no echo of the bad value.
- **UX-AC-19 [A]** Given more than 50 matching rows, then exactly 50 show, "Older entries →" leads to the next 50 with no overlap or gap (keyset), "← Newer entries" leads back, filters are kept, and focus is on the h1 after each move.
- **UX-AC-20 [A]** Given no rows at a fresh center, then "Nothing recorded at {center} yet. Changes made in the console and at the counter appear here."; given filters with no match, then "No entries match these filters." + "Clear filters"; given a read error (double), then "! We couldn't load the audit log." + "Try again".
- **UX-AC-21 [A]** Given a platform admin, then the Scope select offers exactly the active center and "Platform (no center)" (no "All centers") and the table has no Center column; Scope "Platform (no center)" lists only rows with no center (e.g. "Platform settings changed", "PIN changed"); switching the header center keeps the filters and resets to the first page.
- **UX-AC-22 [A] ♿** Given the audit page at 360 px wide, then entries render as cards (list of definition lists) with no horizontal scroll and filters stacked; given ≥ 1024 px, then a table with a caption and `scope="col"` headers; keyboard: TAB order is filters → Apply → Clear → table links (member names) → paging links; axe 0 serious/critical; text contrast ≥ 4.5:1 (muted on cream 4.99:1, ink on paper).
- **UX-AC-23 [B]** (Maestro, intent metric 5) Given the Queue at E2E Center with a single-option temperature, when the staff member taps "Add guest", "Ginger", "Vanilla", "Add guest visit" and "Done", then the guest token is shown before "Done", the taps outside the drink choices are exactly 3, and the Tea tab gains a card with that token and the "Guest" tag at the bottom of the list.
- **UX-AC-24 [B]** (jest-expo) Given the guest sheet, then it shows "Add a guest", "For a walk-in without a membership. Collect cash first; no credit is used.", the three groups, "Shake" (not "uses 1 credit"), and "Add guest visit"; pressing it incomplete sends nothing and focuses the first incomplete group; offline, the primary is disabled with "Connect to the internet to add a guest."; no answer shows "! We couldn't confirm the guest visit. Try again to check." focused, "Try again" re-sends the same key, "Change drinks" leads to a new key.
- **UX-AC-25 [B] ♿** Given a guest tea card with TalkBack, then the summary reads "Token 0 1 5, guest, Ginger, warm, in queue, waiting {…}." with the "◇" glyph not read; the tag is text + glyph (not colour alone), ink on line; in tea `served` the line "No app for guests: tap Tea done when they finish." shows; the result token is focused once and read "Guest token 0 1 5"; "Add guest" is ≥ 48 × 48 dp.
- **UX-AC-26 [B]** Given a guest visit, when "⋯" → "Cancel visit…", then the sheet shows "Guest · …", the guest consequence line, no Refund checkbox and no own/refunded line, and after "Member left" + "Cancel visit" the toast "Guest token {token} cancelled." shows; "Not served (refunds)" never lists guest visits.
- **UX-AC-27 [B]** Given a member history with an adjustment, then the Android row reads "Correction", "+2"/"−2", with "Token {token}" when linked, and TalkBack "Correction, token 0 1 2, {date}, 1 credit added"; no reason or actor text appears. Before 07-B (07-A build): the row reads "Other entry" with the right sign (characterization, no mobile change).
- **UX-AC-28 [B]** Given a link `wellnesspass://queue?guest=1&token=015` (any params), then no guest sheet opens, no token is shown and nothing is written (D-51).

### 9. Reconciliation with the architect's likely model (to settle at the spec gate)
- **R-1 Linked adjustment shape.** UX assumes a visit-linked adjustment is **+1 only**, on a **non-active** visit of the **same membership**, at most one "credit returned" per visit across `refund` and linked `adjustment` (O-2 (b)). If the DB allows linked −n or +n > 1, the dialog still fixes +1 (UX choice; Q-2), and the conflict is only on the server's allowed set.
- **R-2 Read for "Give back 1 credit…".** The history read must say per debit row whether the visit is active and whether its credit was already returned (proposed `ledger_history.visit_status` + `visit_credit_returned`), and carry `visit_token_no` + `visit_id` for adjustment rows. Without them the button would appear and fail on click.
- **R-3 Audit read.** Needs per row: occurred_at, center name/timezone, actor display (name if readable else role), actor_role, action, object display (member display name at the center, token, guest flag, person name, center name), reason, and the allow-listed before/after values of §2c; keyset paging by (`occurred_at`, `id`) desc; filters by center-local date range, category (action prefix set) and scope. The index `audit_events_center_time` exists [Certain: M 20261201000002 l.29]; platform scope needs `center_id is null` rows (account.pin_changed, platform.settings_changed, the 02 migration row).
- **R-4 Guest read.** `staff_queue` needs a visit kind flag; `staff_unserved_visits` must exclude guests; `my_visits` and `ledger_history` never see guests. Guest audit rows need a token in `after` (proposed `visit.guest_added` with `token_no`, `service_day`, `guest: true`).
- **R-5 Where the copy lives (Android fingerprint).** Audit copy can live in `apps/web` (proposed). The new ledger type and error variants naturally live in `@wp/domain` (`LedgerEntryType`, `errorCopy`), which changes the E2E APK fingerprint in 07-A and costs one cold Android run. If the architect puts any 07-A change in `packages/domain`, the designer recommends adding the Android "Correction" label in the same change (the cold build is then paid once in 07-A instead of again in 07-B) — this reverses the O-7 sequencing, so it needs an owner OK (Q-7).
- **R-6 Error codes.** `would_go_negative` reused with an adjust copy; new or reused codes for "visit already returned" and "visit active"; guest action codes reuse the 04 check-in set where they exist.

### 10. Open UX questions (recommendation first)
- **Q-1 Audit paging:** (a) keyset "← Newer entries / Older entries →", 50 per page, no cap; (b) the console's cumulative "Show more" (`?page=n`, cap 950 rows, `MAX_PAGE` 19). A busy center writes ≈ 5 queue rows per visit (≈ 500/day at 100 visits), so (b) would stop at about two days. **Recommend (a).** **Decided (owner 12 Dec 11:32): (a).**
- **Q-2 Linked "Give back 1 credit…" fixed to +1:** (a) fixed +1; (b) any + amount with a visit. **Recommend (a)**: matches one shake per visit; larger corrections are a free adjustment. **Decided (owner 12 Dec 11:32): (a).**
- **Q-3 Balance unknown:** (a) disable "Adjust credits" with "Balance unavailable. Reload the page to adjust credits."; (b) allow without a preview. **Recommend (a)**: the check step is the point. **Decided (owner 12 Dec 11:32): (a).**
- **Q-4 "Add guest" placement (07-B):** (a) header button next to Change/More (3 taps); (b) inside "More" (4 taps, cleaner header). **Recommend (a)**: meets the ≤ 3 target; walk-ins arrive at peak. **Decided (owner 12 Dec 11:32): (a).**
- **Q-5 Nav placeholder "Credits · soon":** (a) remove it in 07 (adjustments live on member detail; no R1 feature fills it); (b) keep. **Recommend (a)**, if the owner agrees; it touches `nav.ts` only and any test asserting the soon list. **Decided (owner 12 Dec 11:32): (b) keep the placeholder.**
- **Q-6 Audit default view:** (a) all categories, all dates (queue rows included, can be noisy); (b) default category "Credits" or hide "Queue and visits" by default. **Recommend (a)** with the category filter one click away; it shows the whole truth by default. **Decided (owner 12 Dec 11:32): (a).**
- **Q-7 Android label timing:** (a) as decided (O-7): "Other entry" until 07-B; (b) if 07-A touches `packages/domain` anyway, ship "Correction" in 07-A. **Recommend (b) only in that case**, else (a). **Decided (owner 12 Dec 11:32): (a).**
- **Q-8 Center admin with several centers:** (a) audit of the active center only (switch in the header, like every console page); (b) a "My centers" scope. **Recommend (a)** for R1. **Decided (owner 12 Dec 11:32): (a).**

### 11. Proposed ui-reference changes (designer proposes; orchestrator/owner applies)
1. **Two-step confirm dialog (web)** for free-form credit changes: step 1 fields, step 2 "Check the change" summary with before → after, focus on the step-2 heading, "Back" keeps values; destructive (remove) uses the danger confirm.
2. **Audit/table-to-cards pattern (web):** ≥ 768 px table with sr caption and `scope="col"`; < 768 px one card per row (`<ol>` of `<dl>`), no horizontal scroll.
3. **Keyset paging links:** "← Newer entries" / "Older entries →", focus to the h1 after a move, filters kept.
4. **Guest tag (Android):** "◇ Guest", ink on line, glyph hidden from TalkBack; never inferred from a missing name.
5. Re-flag: console disabled buttons still fade with `opacity-50` (`MemberActions.tsx` l.26), against the 04 "no opacity fade" rule; and 05 §11 8 (`○ Inactive` badge 4.35:1) is still open.

## Test strategy
(tester, 12 Dec 2026. Written from the architect sections (AC-1..17 incl. AC-9a, AC-B1..B6, M1–M3, `ledger.adjust`, the audit read, T17, reconciliation part 6, "Existing tests whose expectations change"), the designer's UX-AC-1..28, and intent O-1..O-10. The architect's names and API win over UX text. Every existing pin listed in §9 was checked against the file.) Suites: **pg** pgTAP `supabase/tests/` · **fn** Deno `supabase/tests/functions/` · **vt** Vitest (web `apps/web/lib/**`; domain in 07-B) · **jx** jest-expo · **pw** Playwright `apps/web/e2e/` · **mo** Maestro `apps/mobile/.maestro/` · **sh** `scripts/tests/` and `supabase/tests/migrations/` · **M** manual. Where: **PR** = CI ephemeral stack (mo only with the `mobile-e2e` label, D-07) · **L** = ephemeral only (direct SQL, races, held transactions, all-centers deactivation, writes we do not want on dev) · **N** = also the hosted-dev nightly · **S** = `@smoke`, read-only, token-less, prod-safe · **M** = manual (R1 staging checklist). Every new test joins regression and goes red before its step's code. vt/sh run locally first; pg/fn/pw/mo go red → green in CI only (D-08). D-44: the tester's handoff records each red run id, the failing test names and the reason.

### 1. Files
New **07-A**:
- pg `0041_isolation_07` + `test-utils/isolation_prelude_07.psql` (loads prelude_05; adds persona **CC** = center_admin@C (C inactive); audit rows at A, B, C and `center_id` null (one per category, incl. `account.pin_changed` and `platform.settings_changed`); adjustments at A and B, one visit-linked; MAB with different display names at A and B; an account/role row whose person is a member at A).
- pg `0042_characterization_07` (§2, green first), `0043_adjustment_backstop` (AC-7), `0044_admin_adjust_credits` (AC-1..5, AC-3), `0045_credit_back_07` (FR-2, AC-9a: flags, `queue_refund_visit`, `ledger_history` columns), `0046_audit_read` (AC-11..13: view shape, category, names, token, paging SQL, index use), `0047_grants_07` (grants summary, policy set, column-privilege sweep, enum).
- sh `supabase/tests/migrations/07_down.test.sh` (AC-16, §6).
- fn **`console-admin-adjust.test.ts`** (L + N) — a new file, not an append to `console-admin-members.test.ts` as "Existing code affected" says: that file's CA/CA2 already spend 87/88 of the 120 calls/60 s per actor (its header, l.10–16) [Certain]; the new file uses its own pool CA/CA2 and ≤ 8 PA calls. `admin-sql-concurrency.test.ts` append (§3, L).
- vt `apps/web/lib/adjustment.test.ts`, `audit-copy.test.ts`, `audit-query.test.ts`, `console-actions-adjust.test.ts`.
- pw `member-adjust.spec.ts`, `member-adjust-a11y.spec.ts`, `audit-log.spec.ts`, `audit-log-a11y.spec.ts`; `smoke.spec.ts` append.
- jx (test-only, outside the E2E fingerprint: `apps/mobile/**/*.test.tsx` is excluded [Certain: `scripts/ci/android-e2e-fingerprint.sh` EXCLUDES]): `LedgerList.test.tsx` append (characterization of an `adjustment` row on today's code).

New **07-B** (outline; exact cases after the 07-B addendum): pg `0048_guest_visits` (M4 shape, FKs, `visits_complete` branches), `0049_guest_functions` (M5), `0050_characterization_07b` (every 04/05 writer × member visit, green on the 07-A HEAD, Risk 6); fn `queue-action.test.ts` append (`guest`, L + N); vt `packages/domain` `credits.test.ts`, `ledgerCopy.test.ts`, `errorCopy.test.ts` appends; jx `GuestVisitSheet.test.tsx`, appends to `QueueScreen`, `QueueOrderCard`, `WaitingForTeaCard`, `CancelSheet`, `NotServedScreen`, `LedgerList`, `routing`; mo `staff-guest.yaml`, `staff-guest-cancel.yaml`; sh `maestro-taps.test.sh` append; sh `volume-timing.test.sh` (O-10 split, T18).

**Appended** (existing cases untouched; stricter): `regression-wiring.test.sh` (07 downs step, new Deno file in `ci.yml` functions and `regression.yml` hosted lists), `volume-timing.test.sh` (T17, part 6, self-test verdicts), `console-nav.test.ts` (Audit log entry), `zz-functions-log.test.ts` (the new suite's PINs/phones), `smoke.spec.ts`. **Changed** (owner ruling): §9.

### 2. Characterization first (green on the current HEAD, before M1)
- pg `0042_characterization_07`: (1) `ledger_history` column list in attnum order (as 0032 (1)) — the 07 contract change is made in 0020/0032 (§9), this file pins the **values** of the 13 existing columns for a debit, a refund, a grant and a voided grant, so M2's view rewrite cannot change them; (2) `queue_refund_visit` responses (`ok` keys; `already_refunded {entryId}`; `not_refundable`), `private.visit_refunded`, `my_visits.refunded`, `staff_queue.refunded`, `staff_unserved_visits.refunded` for a refunded and an unrefunded cancelled visit; (3) the list of `audit_events.action` values that the current definer functions write (`pg_proc.prosrc` scan of `insert into public.audit_events` + action literals), so §2c's table is complete; (4) `credit_ledger_reserved_types` and `credit_ledger_shape` refuse a refund/debit shape outside 05 (22023/23514), unchanged after M2.
- pw `member-adjust.spec.ts` part 1: the member-detail action-row button list and the history header list (= `HEADERS_05` of `console-token.spec.ts` l.66) at the current HEAD, so UX-AC-1 asserts "the same + Adjust credits after Record subscription" and 07-A adds no history column.
- jx `LedgerList.test.tsx` append: a row with `entry_type:'adjustment'` (a string the 1.1.0 code does not know) renders "Other entry", "+2"/"−2" (U+2212), and no token line even with `visit_token_no` set (AC-8, UX-AC-27 07-A half). **07-B replaces this case** (pre-listed as 07-B change #B-1, §9).
- Already covered and unedited: 0034/0035 (refund backstop and functions), 0017/0019 (03 ledger writers), `console-admin-members.test.ts`, `member-detail*.spec.ts`, `console-token.spec.ts`, `members-own.spec.ts` l.96 (own membership: no history action, stays true with "Give back 1 credit…" hidden) [Certain: read].

### 3. AC → test map
| AC | Tests (file: cases) | M. | Where | Plan step type |
|---|---|---|---|---|
| 1 | pg 0044: CA@A on an active and a paused M, n = 1, 37, 100: exactly 1 `credit_ledger` row (type, qty, `visit_id` null), 1 notes row (trimmed reason, actor, `actor_role='center_admin'`, `request_id`), 1 `credit.adjusted` audit row with exact `before`/`after` key sets and values (`balance_after` = SUM after); body exactly `{ok, entryId, balance, visitId:null}`; same as PA → `actor_role='platform_admin'`. Reason trimming uses the 05 character set (tab/NBSP/U+FEFF around "ok!" → `reason_required`; around "Member left" → stored trimmed). fn console-admin-adjust: 200 shape over HTTP as CA and PA | A | PR; fn N | migration + ledger write (single) |
| 2 | pg 0044: balance 3: −3 → ok, balance 0; −4 → 409 `would_go_negative {balance:3}`, stored (replay identical), nothing written; −100…−1 bounds. fn: one HTTP pass | A | PR; N | as AC-1 |
| 3 | pg 0044 (visits built with real `member_check_in` + `queue_*` functions): linked +1 on a `completed` and on a `cancelled` (staff, day_closed) visit → rows with `visit_id`, `after.token_no`, response `visitId`; pg 0045: `ledger_history.visit_token_no`, `refunded = true` in `staff_queue`, `staff_unserved_visits`, `my_visits`, `visit_refunded`; a later staff `refund` and a second linked adjustment → 409 `already_refunded {entryId = the adjustment}`; a later `cancel` (with and without refund) → 409 `visit_not_active` (AC-3 as amended, T-9 resolved). Refusals: `active` → `not_refundable {visitStatus:'active'}` stored; unknown visit, another membership's visit, a visit at another center → 400 `invalid_visit`, **no** idempotency row; qty 2 or −1 with `visitId` → `invalid_quantity`; visit already refunded by staff → `already_refunded {entryId = the refund}` | A | PR; fn N (completed-visit case only) | ledger write (single) |
| 4 | fn console-admin-adjust: no bearer, malformed, expired, **signed-out** session → 401, nothing written; pending PIN → 403; S, member, CB, CC → 403 `forbidden`; own membership as CA and as PA (self-attach pool admin) → 403; membership unknown / at B with `centerId` A → 404; PA at inactive C → 409 before the claim (no idempotency row); qty null, 0, 2.5, `"3"`, 101, −101 → 400 `invalid_quantity`; reason null / 2 / 201 trimmed → 400 `reason_required`; non-UUID `centerId`/`membershipId`/`visitId`, `visitId:''` → 400 `invalid_request`; GET → 405; oversized malformed body → 400, never 500; console-admin has no size limit (architect ruling (a), 12 Dec). pg 0044: the same codes at SQL level incl. the check order of step 3 (e.g. own membership + bad qty → `forbidden`). In-flight deactivation → §4 race (stored `center_inactive`). 121st call in 60 s → 429: **L only**, a dedicated pool CA (the limiter is shared code already tested in 02; one case proves `ledger.adjust` goes through it) | A | PR; N (all but 429); L | auth/function (single) |
| 5 | pg 0044: same key + body 5× sequential → identical jsonb, 1 entry/notes/audit; same key + other body (qty, reason, `visitId` null vs absent at SQL level n/a) → `idempotency_conflict`, nothing written. fn: 5× concurrent → identical bodies, 1 entry; the server action always sends `visitId` (vt, AC-9) | A | PR; N | ledger write (single) |
| 6 | §4 races (a)–(c) as written, 20 iterations each + forced orders | A | L | ledger write (single) |
| 7 | pg 0043 as owner, one case per clause: CHECK 23514 (qty ±101, `subscription_id`/`voids_entry_id`/`order_ref` set, `visit_id` + qty ≠ 1, trigger disabled for the CHECK-only cases as 0034 does); trigger 22023 (inactive center; visit `active`, of another membership, without its −1 debit); index 23505 on refund+adjustment, adjustment+refund, adjustment+adjustment for one visit; deferred 23514 at `set constraints all immediate` (no notes; notes without reason; `actor_role` staff/self/system; `actor_id = user_id`; no audit row; audit row with another action or object); the complete set passes; the 03 order (balance < 0 → the 03 error first, N1). Catalog: shape `COALESCE(…, false)`, index `unique (visit_id) where entry_type in (refund, adjustment)`, trigger `DEFERRABLE INITIALLY DEFERRED … WHEN (new.entry_type = 'adjustment')`, `credit_ledger_one_refund_per_visit` still present (0034 l.240 unchanged) | A | PR | migration (single) |
| 8 | pg 0041/0045: member reads the adjustment in `ledger_history` (type, qty, token) and `my_memberships.balance`; `ledger_history`/`my_memberships` hold no reason/actor (0020 l.322–324 unchanged); jx LedgerList characterization (§2) | A | PR | as AC-1 |
| 9 | vt console-actions-adjust: `adjustCredits` sends exactly `{action:'ledger.adjust', idempotencyKey, centerId, membershipId, quantity, reason, visitId}` with `centerId` from its argument, never the `wp_active_center` cookie (cookie set to another UUID → not sent) nor a fallback; `visitId:null` when none; non-UUID `centerId` → refused before any call (03/D-30 pattern of `console-actions-members.test.ts`). pw member-adjust: history `adjustment` row label, signed amount, reason, actor, token when linked (UX-AC-5..7); own membership: no button (UX-AC-1) | A | PR; pw N | web UI (batch) |
| 9a | pg 0045: `visit_status`, `visit_credit_returned` per row type (null/null without a visit; debit of an active, completed, cancelled-refunded, cancelled-adjusted visit); a member reads them for own rows only; pg 0020/0032 column lists (§9); 07_down: no view depends on `ledger_history` (`pg_depend`). jx: Android does not read the new columns — the existing `wallet.test.ts` already pins the exact select list (l.49, l.127), unedited [Certain] | A | PR | migration (single) |
| 10 | the whole 01–06 suite unedited except §9; nightly parts 1–5, T10, T11 (sh) | A | all; N | — |
| 11 | pg 0041 matrix (12 personas + CC, every spec cell and the extra cells incl. a dead session and MAB names); pg 0047: `table_privs_are` on `audit_events` unchanged (authenticated `{}`), column privileges exactly the 11 columns (no `request_id`, no write/REFERENCES), `select *`/`select request_id` → 42501 for every client persona, policy set = `{audit_events_select_admin}` (SELECT, `authenticated`), `console_audit_events` privileges and `security_invoker`, a global sweep "authenticated column grants = auth_pins 2 + platform_settings 3 + audit_events 11" (new, stricter; no such sweep exists today [Certain: grep of `has_column_privilege`]) | A | PR | RLS/grants (single) |
| 12 | pg 0046 + 0041: `subject_name` = the membership display name at the row's center for membership, ledger, visit and order rows (MAB: A name for CA@A, B rows invisible); for account/role rows a `profiles` name only when its id ∈ the caller's `visible_profile_ids()`, else null (AC-12 as amended, T-3 resolved); a member-and-staff person at A: CA@A gets the membership name on ledger rows and the profile name on role rows; `actor_name` null where the profile is unreadable; `columns_are` of the view (exact list, no phone/profile-id column); `token_no` for visit, order, visit-linked ledger rows; substring check: no `phone_e164` value of the prelude in any `row_to_json` of the view as CA/PA | A | PR | RLS/grants (single) |
| 13 | pg 0046: category per action (every §2c code → its category); newest first with ties (several rows with one `occurred_at`, as `visit.day_closed` batches and the volume seed) — the API's older/newer query forms page 120 rows by 50 with no overlap or gap in both directions; CA scope = `center_id = A`; PA scopes (A, `is null`; no "All centers", owner A-4 (a)); date bounds; index use under `enable_seqscan = off` for the T17 shapes q1, q2, q3a, q3b (proves the category expression matches the view, Risk 5, and that q3a's index condition covers `(center_id, occurred_at, id)`); catalog: exactly the two per-center indexes, no `audit_events_keyset`/`audit_events_category_keyset`. vt audit-query: URL params → query (bad `from`/`to`/`category`/`scope`/cursor → default, CA `scope` ignored, cursor = full µs ISO + id), center-local day bounds (Asia/Kolkata and a UTC−11 center). T17 is §7 | A | PR; N (T17) | RLS/grants (single) + web UI |
| 14 | pw audit-log (pool CA at throwaway center X, second throwaway center Y): a staff refund (fn helper `cancelWithRefund`), a grant, an adjustment and a pause at X → rows newest first with Who/Action/About/Reason/Details (UX-AC-14); no row of Y; nav entry (UX-AC-13); read-only (no form posts other than GET) | A | PR; N | web UI |
| 15 | sh volume-timing: T17 + part 6 (§7); `--self-test` gains the T17 verdicts | A | N dev | script with DB URL (single) |
| 16 | sh 07_down (§6), incl. the fix-forward step (AC-16 as amended, T-1 resolved) | A | PR (db job) | migration + CI step (single) |
| 17 | sh `mobile-native-unchanged` (unchanged); proof of the unchanged fingerprint §8 | A | PR | — |
| B1 | pg 0049: guest visit rows, token from the member sequence (member, guest, member → 001, 002, 003), no ledger row, `visit.guest_created` audit keys exact (no person); PA without a center role → `forbidden`; menu codes as `member_check_in`. fn queue-action `guest` (L + N, reusable center `e2e-queue-n`, 05 §8) | B | PR; N | migration + function (single) |
| B2 | pg 0049: guest orders through every 05 edge; `staff_queue.visit_kind`, `member_name` null; `tv_board` unchanged (same `pg_get_function_result`); `staff_unserved_visits` excludes guests; `console_audit_events.visit_kind`. jx QueueOrderCard "Guest" from `visit_kind`, not from a null name | B | PR | as B1 |
| B3 | pg 0049: cancel `refund:false` ok; `refund:true` and `refund` → 409 `not_refundable {visitKind:'guest'}` before the claim; pg 0048: any ledger row naming a guest visit → FK 23503 | B | PR | ledger (single) |
| B4 | pg 0049: `close_stale_visits` closes a stale guest visit (`day_closed`), SKIP LOCKED on the visit row (§4 forced) | B | PR; L | migration (single) |
| B5 | sh volume-timing reconciliation part 1 → member visits only + guest part (O-10 ruling, §9 #B-2) | B | N | script (single) |
| B6 | pg 0050 characterization (green on 07-A HEAD, unchanged after M4–M5) + every 04/05 file unedited | B | PR | — |

### 3a. UX-AC → test map
| UX-AC | Tests | M. | Where |
|---|---|---|---|
| 1 | pw member-adjust: CA and PA see "Adjust credits" right after "Record subscription"; own membership (pool admin self-attached at X, 03 pattern) → no "Adjust credits", no "Give back 1 credit…", the self line | A | PR; N |
| 2, 3 | pw member-adjust (request watcher: nothing sent) + vt adjustment (`isValidAdjustment`, `ADJUSTMENT_MAX`, "101"/"2.5"/"0"/"−1" refused) | A | PR |
| 4, 5, 6 | pw member-adjust (balance 3 via opening balance on a pool member: step 2 copy, Back keeps values, one request on double click, "Adding…", toast, balance card, newest row; remove: danger style, "−1" U+2212, sr "1 credit removed") | A | PR; N (4, 5) |
| 7, 8 | pw member-adjust: pool member at X with a served visit (fn helpers: check-in + `queue-action` to served) → "Give back 1 credit…", linked dialog, toast, new row, button gone, focus on the history h2; a refunded visit and an active visit → no button; stale page (refund by staff after load) → the "already had its credit given back" alert + refresh | A | PR |
| 9 | pw member-adjust with a server-action double for each code (`would_go_negative` with and without `balance`, `center_inactive` CA/PA, `forbidden`, `rate_limited`, `idempotency_conflict`, `error`) + vt `adjustErrorCopy` exact copy per code, other codes delegated to `errorCopy` unchanged | A | PR |
| 10 | pw member-adjust: first send aborted (route abort of the server-action POST) → retry sends the same `idempotencyKey`; Back + change + send → a new key | A | PR |
| 11, 12 | pw member-adjust-a11y: keyboard order, radio arrows, focus trap/return, step-2 focus, `aria-describedby`/`aria-invalid`, live region; axe 0 serious/critical per step; accessible name "Give back 1 credit… for token 0 1 2"; ≥ 48 px boxes | A | PR |
| 13 | vt console-nav append (Audit log after Members, roles CA/PA, no `needsCenter`); pw audit-log: `aria-current="page"`; PA with no active centers (L: all centers deactivated, `console-shell.spec.ts` l.403–415 pattern) → link enabled, Platform scope | A | PR; L |
| 14 | pw audit-log (AC-14) | A | PR; N |
| 15 | pw audit-log: page HTML + RSC payload (`RSC: 1` fetch) contain no phone (regex), no `90000`, no PIN of the run, no `request_id`, no `"before"`/`"after"`/`membership_id` key; no UUID in `main`'s `innerText` or in any accessible name (`aria-label`, `aria-describedby` targets); every UUID in the HTML sits inside an `href` of a member link (`/console/members/<uuid>`) or a paging link (`before`/`after` cursor) (UX-AC-15 as amended, T-4 resolved) | A | PR; N |
| 16 | vt audit-copy (System/Automatic, Member, Account holder, unknown → "Other change" + code); pw audit-log L: a `visit.day_closed` row (stale visit via the timezone trick, 05 §8) and a check-in row | A | PR; L |
| 17 | vt audit-copy: every action code (from the 0042 (3) list, read from a fixture file the vt reads) × its shapes → exact strings; fuzz with extra keys `phone_e164`, `display_name`, `user_id`, `request_id` → never in the output | A | PR |
| 18 | pw audit-log: Credits + today → URL, result line, h1 focus; To < From → error under To, focus; `?scope=all` as CA and `?category=bogus` → defaults, value not echoed | A | PR; N |
| 19 | pw audit-log **L**: 51+ rows at X (service-role `admin_adjust_credits` calls in setup) → 50, Older/Newer, no overlap/gap, filters kept, h1 focus. **N**: the same paging read-only as fixture CA at E2E Center (dev holds > 100 rows there), no write (T-6) | A | PR (L); N |
| 20 | pw audit-log: fresh throwaway center → empty copy; filter with no match → copy + Clear; read error → route double on the server read is not possible from the browser, so **vt** of the page's error branch (`audit-query` throws → card) | A | PR |
| 21 | pw audit-log (fixture PA): Scope "Platform (no center)" → only `center_id is null` rows; header center switch keeps filters, first page; no "All centers" option and no Center column (owner A-4 (a): the first clause is dropped) | A | PR; N |
| 22 | pw audit-log-a11y: 360 px cards (`ol`/`dl`, no horizontal scroll), ≥ 1024 px table caption + `scope="col"`, TAB order, axe, contrast of the listed pairs (computed styles) | A | PR |
| 23 | mo staff-guest + sh maestro-taps (3 taps outside the drink groups between `# taps:start/end`) | B | mo L |
| 24, 25, 26, 28 | jx GuestVisitSheet / QueueOrderCard / CancelSheet / NotServedScreen / routing appends; mo staff-guest-cancel (26) | B | PR; mo L |
| 27 | jx LedgerList: "Correction" + token + a11y label (replaces the §2 characterization, §9 #B-1); 07-A half = §2 | A, B | PR |
| Smoke | pw smoke append (token-less, read-only): anon REST `audit_events?select=id` and `console_audit_events?select=id` → 401 / 42501, no rows; anon `rpc/admin_adjust_credits` → refused (4xx, 42501 or PGRST202), nothing executed; POST `console-admin` `{action:'ledger.adjust'}` with no bearer → 401 `unauthorized` (refused at the Bearer shape check before GoTrue or any DB call [Certain: `console-admin/index.ts` l.251]) [approved for prod smoke, owner 12 Dec 11:32, T-b] | A | S |

### 4. Concurrency and races (fn `admin-sql-concurrency.test.ts` append; L only, `SUPABASE_DB_URL` must be local)
Each RPC on its own connection; forced cases use the 04/05 held-T1 pattern (`jsr:@db/postgres`, `pg_blocking_pids` wait); sampled cases 20 iterations, a fresh pool member per iteration at the file's throwaway center; after every iteration the reconciliation SQL of parts 1–6 (§7) returns 0 mismatches and no 40P01 occurred. pgTAP is single-session and holds only the deterministic backstops.
| Race | Determinism | Expected |
|---|---|---|
| (a) staff `refund` of cancelled V ∥ linked adjustment of V | forced both ways + sampled 20 | exactly 1 credit-back row for V; the loser `already_refunded {entryId = winner}`; balance +1 once |
| (a2) staff `cancel(refund:true)` of active V ∥ linked adjustment of V | forced both ways | cancel first → adjustment `already_refunded`; adjustment first → `not_refundable {visitStatus:'active'}`, then the cancel refunds; ≤ 1 credit-back |
| (b) two −adjustments, sum > balance (different keys/actors) | sampled 20 + forced | balance never < 0; one ok, the other `would_go_negative {balance = the committed balance}` |
| (b2) two +adjustments (different keys) | sampled 20 | both ok, final balance = b + n1 + n2, each response `balance` = SUM at its own commit |
| (c) linked adjustment of stale active V ∥ `close_stale_visits()` | forced: T1 holds the adjustment (membership locked) → the job returns 0 and is not in `pg_blocking_pids` (SKIP LOCKED), adjustment `not_refundable`; reverse: job uncommitted → adjustment waits, then ok (V `cancelled`/`day_closed`) | never a deadlock; ≤ 1 credit-back |
| (c2) linked adjustment of stale V ∥ the member's `member_check_in` (lazy close) | forced both ways (timezone trick, 05 §8) | check-in first → adjustment written on the closed V; adjustment first → `not_refundable`, then the check-in closes V and accepts |
| (d) −adjustment ∥ `member_check_in` debit, balance 1 | forced both ways + sampled 20 | exactly one succeeds; the other `would_go_negative {balance:0}` / `no_credits`; balance ≥ 0 |
| (e) adjustment ∥ `admin_set_center_active(false)` | forced: deactivation commits between the claim and the lock | stored `center_inactive`, 0 ledger/notes/audit rows (AC-4 last-but-one row) |
| (f) same key + body × 5 concurrent | sampled | identical bodies, 1 entry |
| (g) adjustment ∥ grant ∥ void ∥ queue actions ∥ check-in on one membership | sampled 20 | no 40P01, SUM = sum of committed entries |

### 5. Isolation (pg 0041) and privacy
- Matrix: every spec cell (11 personas + CC) over `isolation_prelude_07.psql`, plus: dead session (signed-out `session_id`, D-34) → 0 rows in `audit_events` and `console_audit_events`; MAB names (A name only, for an A row, as CA@A); INSERT/UPDATE/DELETE/TRUNCATE on `audit_events` and `console_audit_events` → 42501 for every client persona and, for the view, service_role.
- Own coverage guard (as 0030 (d)/(e)): every public view over `audit_events` is in 0041; the matrix is not vacuous (cell counts printed and pinned).
- 0008/0011/0015 "readable relations" sweeps (pending-PIN T, dead session) now include `audit_events` and `console_audit_events`; they must still read 0 rows, **unedited** [Likely: both RLS branches use helpers that deny while pending or dead].
- Privacy: §3 AC-12 substring checks; the reason marker of the run appears only in `audit_events.reason`, `credit_ledger_notes` and the CA/PA view rows, never in `ledger_history`, `my_visits`, `my_memberships`, `staff_queue` (0045, 0038 pattern); fn log scan (D-32): after its cases `/tmp/functions.log` holds none of the suite's pool phones (every format), names, PINs or the reason marker (L), plus a `zz-functions-log` append.

### 6. Down test `supabase/tests/migrations/07_down.test.sh` (04/05/06 pattern; `db` job step "Migration test 07 downs" + its cron switch-off step)
1. `db reset --version <06-M1 = 20261211000002>`; F06 catalog fingerprint (functions `queue_refund_visit`, `visit_refunded`, `queue_visit_extras`, `credit_ledger_reserved_types` by md5 of `prosrc` + grants; views `my_visits`, `ledger_history` definitions + grants; constraints `credit_ledger_shape`, `audit_reason_required`; `audit_events` privileges and policies).
2. Up M1–M3 via `psql -1 -f` each + `migration repair --status applied` (M1 alone first proves the separate-file rule, Risk 1); 07-A data through real functions: one plain and one linked adjustment, a refund, an audit read as CA (rows) — all as service role/owner only where the function is the subject.
3. Downs M3 → M2 → M1: adjustment, notes and `credit.adjusted` rows stay (counts); a raw `adjustment` insert as owner → 23514 `credit_ledger_shape`; `credit_ledger_shape` is `NOT VALID` (`convalidated = false`); `authenticated` reads no `audit_events` (42501) and `console_audit_events` is gone; catalog = F06 except: the enum keeps `adjustment`, the shape constraint is not valid; `ledger_history` has its 13 columns and grants; no `pg_depend` dependant was lost.
4. **Fix-forward over data (T-1):** re-apply M2 and M3 by `psql` on the downed stack that holds the adjustment rows → succeeds, `credit_ledger_shape` validated (`convalidated = true`), the existing rows pass, adjustments work again.
5. `migration repair --status reverted` + `db reset --version <07-M3>` (clean re-up) → objects back; final plain `db reset`.
- `02_app_role.test.sh` already runs every newer down (incl. 07's) on a near-empty stack and re-ups with `migration up` [Certain: l.140–148, l.183]; it needs no edit, and it proves that the three 07 downs and M1's `add value` re-apply cleanly after 03's down drops the type [Likely: `down/20261204000001…` l.37 `drop type if exists public.ledger_entry_type`].
- `06_down.test.sh` needs **no change** [Certain: it pins `db reset --version $LAST05`/`$V06` and ends with a plain reset; architect's #6 resolved]; same for 03/04/05 downs [Certain: read].

### 7. Nightly additions (`scripts/tests/volume-timing.test.sh`, dev only, after `assert-dev-db-url.sh`)
- **T17** (`db_gate`, confirm-on-breach, D-62): q1, q2, q3a (ties: `occurred_at = ts and id < cid`), q3b (older: `occurred_at < ts`), all as the probe admin `+91 90000 29990` (CA at vol-a and vol-b [Certain: `seed-volume.ts` l.6, l.91]); no platform-admin queries and no third sign-in (owner A-4 (a): q4/q5 dropped). The q3 cursor is read first (read-only) as the 25,000th row of q1's order; on dev every vol-a row shares one `occurred_at`, so q3a is the all-ties case (T-2 resolved by the architect). Each query: 3 warm-ups + 30 `explain (analyze, format json)` with `set local role authenticated` and real claims; p95 ≤ 50 ms each; `t17|<q>|<rows>` lines plus q3a's `Rows Removed by Filter` (reported, not gated; the gate is p95, and pg 0046 proves the index condition bounds `id`); non-vacuous rule (plan A-R6): `n_vol_a` is counted read-only first and `n_vol_a < 1000` fails; the q3 cursor is row `min(25000, floor(n_vol_a / 2))` of q1's order; q1 with 0 rows fails, and q3a + q3b together must return ≥ 1 row (each alone may be 0) (a vacuous plan is not a pass).
- **Reconciliation part 6** (one psql step `reconcile07`, read-only, all of dev; one gate per sub-part): 6a–6d exactly as the NFR; 6c counts refunds and adjustments together per visit; prints counts only.
- Parts 1–5 unchanged in 07-A; T1/T5 now read the two new `ledger_history` columns (no visits in the volume seed, so the probe cost is not exercised there [Certain: spec NFR]; pg 0045 shows the per-row index probe with `EXPLAIN` on a CI stack instead).
- `--self-test`: T17 limit 50 ms / 30 runs / 4 queries (q1, q2, q3a, q3b); 50.0 pass / 50.1 fail; part-6 line parsing (missing or garbled → FAIL).
- 07-B: part 1 → member visits + guest part (O-10, already ruled), T18.
- Dev growth: T17 and part 6 write nothing; the new hosted fn file reuses one reusable center per environment (`e2e-adjust-n`, looked up by slug, reactivated at start, deactivated in `finally`) and a fixed pool ("E2E Adjust Pool 1–3", "E2E Adjust CA 1–2"), each run adding only its own ledger rows to pool wallets (approved, owner 12 Dec 11:32, T-a).

### 8. Android impact
- **07-A: none.** Proven by (1) sh `mobile-native-unchanged` green (unchanged test); (2) the verifier runs `bash scripts/ci/android-e2e-fingerprint.sh --out-dir <d>` on the merge base and on the PR head and compares the tracked-file part of `manifest.txt` (identical, since 07-A changes no file under the INPUTS list minus the test/flow excludes; the jx characterization is a `*.test.tsx`, which is excluded) [Certain: script INPUTS/EXCLUDES]; (3) AC-17: the `android e2e` job prints `E2E APK: cache hit` on the 07-A PR's `mobile-e2e`-labelled run (owner adds the label once) or the first nightly after merge.
- **07-B:** one cold build (accepted O-3/O-7); mo `staff-guest.yaml` (UX-AC-23: add, token shown before Done, card with "Guest" at the bottom of Tea, then served through to the end so no active visit remains), `staff-guest-cancel.yaml` (UX-AC-26), `member-wallet` (no flow change; "Correction" is jx). testIDs listed by the designer (`queue-add-guest`, `guest-submit`, `guest-done`, `guest-token`) plus the tester's list in the 07-B handoff.

### 9. Changes to existing tests (checked against the files; owner rulings at the spec gate, 12 Dec 11:32)
| # | Test | Change | Verdict | Ruling |
|---|---|---|---|---|
| 1 | `0008_isolation_matrix` l.64–69 (+ SQL l.120): `audit_events` SELECT → 42501 for every persona | SELECT cells: anon 42501; M, S, T, CA* 0 rows; CA rows @A; PA all prelude rows. INSERT/UPDATE/DELETE/TRUNCATE unchanged. `audit_events` → still 35 cells. The readable-relations sweep l.222–250 needs **no** change (architect's note) | contract change; exact row sets, not weaker | **Ruled (owner 12 Dec 11:32)** |
| 2 | **`0007_audit_events` l.19–20** `count(pg_policies) = 0` for `audit_events` + `idempotency_keys` (not in the architect's list) | `idempotency_keys` keeps 0 policies; `audit_events` policies = exactly `{audit_events_select_admin}` (`policies_are`) | contract change, still exact | **Ruled (owner 12 Dec 11:32)** |
| 3 | `0007` l.33 `select *` as authenticated → 42501 | **no change**: `*` includes the ungranted `request_id` [Certain: PG column privileges] | — | none |
| 4 | `0009_grants_02` l.20 `table_privs_are(authenticated, {})` | **no change**: column grants are not table privileges [Certain] | — | none |
| 5 | architect's #4 "column-grant sweep" | **none exists** (0009 l.28–35 checks `auth_pins` only, 0037 l.246–256 `platform_settings` only) [Certain]; 0047 adds a global one (new) | — | none |
| 6 | architect's #6 `06_down.test.sh` | **no change** (§6) | — | none |
| 7 | `0020_isolation_03` l.318–321 `columns_are('ledger_history')` | + `visit_status`, `visit_credit_returned`; l.322–324 `hasnt_column` stay | contract change (D-36 kept) | **Ruled (owner 12 Dec 11:32)** |
| 8 | **`0032_characterization_05` l.107–110** `ledger_history` full column list (name:type, attnum order) | + `'visit_status:visit_status', 'visit_credit_returned:bool'` appended; message "04 = 05 = 07-A minus the two flags" | contract change, still exact | **Ruled (owner 12 Dec 11:32)** |
| 9 | **View coverage guards** that see `console_audit_events` (it reads `credit_ledger`, `center_memberships`, `visits`, `orders`): `0020` (d) l.269–283, `0023` (d) l.249–263, `0030` (d) l.393–406 | + `console_audit_events → 0041` in each `iso_covered_elsewhere` | same strictness (0041's guard covers it; 05 #12/#13 precedent) | **Ruled (owner 12 Dec 11:32)** |
| 10 | **`0037_grants_05` l.219–231** "views over visits/orders/menu_items are exactly the 4" | exact list + `console_audit_events`; its privileges are checked in 0047 (message names 0047) | same strictness, still exact | **Ruled (owner 12 Dec 11:32)** |
| 11 | **`regression-wiring.test.sh` l.252–255** "5 migration-test steps … switch-offs = 6" | 6 steps (+ `07_down`), switch-offs = 7 (06 #6 / R-1 precedent) | contract change, stricter (one more checked step) | **Ruled (owner 12 Dec 11:32)** |
| 12 | `console-nav.test.ts` l.14, 24, 33 ("Credits" soon) | **no change**: owner Q-5 (b) keeps the placeholder; the 07 append only adds the Audit log entry | — | none (Q-5 (b)) |
| 13 | `volume-timing.test.sh` | + T17, part 6, self-test verdicts (07-A); AC-2 → member visits + guest part, T18 (07-B) | stricter / O-10 | 07-A additive; 07-B **ruled (O-10)** |
| 14 | **`0017_ledger` test 3 l.122** (triggers on `credit_ledger`, exact array) and **test 6 l.147–148** (trigger kind/function set, `set_eq`) | test 3: + `'credit_ledger_adjustment_complete'` first in the collate-"C" sorted array; test 6: + row `('credit_ledger', 'credit_ledger_adjustment_complete', 'AFTER ROW INSERT', 'private.credit_ledger_adjustment_complete', 'O', false)` (found at A2, run 48945351386) | contract change (M2 part 5 trigger), still exact | **Ruled (owner 12 Dec 13:04)** |
| 15 | **`0037_grants_05` test 13 l.170–172** coverage guard "trigger functions on credit_ledger are exactly the 4" | expected array of 5 incl. `private.credit_ledger_adjustment_complete`; message "…exactly the 5 covered by 0037 part 2 / 0022 / 0047". Condition: A5's `0047` asserts no EXECUTE on `private.credit_ledger_adjustment_complete` for PUBLIC, anon, authenticated, service_role, plus returns trigger, SECURITY INVOKER, `search_path ''` | same strictness, still exact (coverage moves to 0047) | **Ruled (owner 12 Dec 13:04)** |
| 16 | **`functions/console-admin-members.test.ts` l.732–734** `ledger_history` member-read key set `allowed` | append `'visit_status', 'visit_credit_returned'` to `allowed` (applied in A4's `test:` commit, with M2 parts 7–9) | contract change (D-64 columns), still exact | **Ruled (owner 12 Dec 13:04)** |
| 17 | **`0046_audit_read` t21–t26 (index use) planner settings** (flake: t21/t25 red on runs 49006641103, 49012102771 a1/a2 when a hash join forced a Sort and a bitmap scan was cheaper on small CI data) | ANALYZE every table the view joins (`audit_events`, `centers`, `profiles`, `credit_ledger`, `orders`, `visits`, `center_memberships`, `role_assignments`) inside the test; `explain46`/`rows46q` also set `enable_bitmapscan`, `enable_hashjoin`, `enable_mergejoin`, `enable_sort` off locally (beside `enable_seqscan`). Every regex, the ≤ 51 row bound and every expected string unchanged | the checks now prove that the per-center indexes deliver the keyset order and the bounded read (ordered scan, no Sort); which plan the planner prefers at volume is the nightly T17's job | **Ruled (owner 13 Dec 00:47)** |
| 18 | **`0045_credit_back_07` t37 (EXPLAIN of `ledger_history.visit_credit_returned`) planner settings** (flake: run 49018098246, a bitmap scan over the whole partial index, no `visit_id` Index Cond) | `explain45` analyses `credit_ledger` and `visits` and sets `enable_bitmapscan`, `enable_hashjoin`, `enable_mergejoin`, `enable_sort` off locally beside `enable_seqscan`; regex unchanged | the check now proves the per-row subquery can probe `credit_ledger_one_credit_back_per_visit` by `visit_id` (the partial index predicate matches); the plan preferred at volume is the nightly T1/T5's job | **Ruled (owner 13 Dec 10:58)** |
| 19 | **`0046_audit_read` filler rows** (flake: run 49018098246 t23, `audit_events_pkey` backward scan tied with the keyset index on small data) | 3,000 filler audit rows at an unrelated owner-created center F (`e2e-iso7-f`), inserted before the K, P and Q rows so they take lower ids; no assertion changes | unchanged: t23–t25 still prove the keyset index bounds q3a (center_id, occurred_at, id) and reads ≤ 51 rows; the filler only makes the pkey path clearly costlier | **Data only (owner 13 Dec 10:58)** |
| B-1 | `LedgerList.test.tsx` 07-A characterization (§2) | "Other entry" → "Correction" + token line in 07-B | contract change (O-7, intended) | ruling at the 07-B spec gate |
| B-2 | 07-B: 0023/0024/0026/0029/0030/0033–0038 cases that assume `visits.membership_id`/`user_id` NOT NULL or "every visit has one −1 debit" | listed exactly after the 07-B addendum (characterization 0050 first) | unknown until then | 07-B gate |

None of #1–#16 weakens a test; only #1, #2, #7–#11, #14–#16 change an existing assertion: each keeps an exact set or a row-set expectation, or adds a case.

### 10. Test data hygiene (docs/test-data.md; the builder adds the 07 lines)
- Fixture wallets (`…0001`, `…0002`) are never adjusted; adjustments, refunds and visits only on **pool** members `+91 90000 6xxxx–9xxxx` at throwaway centers `e2e-tmp-*` (or the reusable `e2e-adjust-n`, §7) [Certain: `admin-db.ts` l.393–398].
- Pool admins (for D-41 self-attach cases) also come from the pool. Fixture CA (`…0003`) and PA (`…0004`) only read (audit page at E2E Center; Platform scope) or act at throwaway centers where the PA's role allows it.
- Reason texts carry a run marker (`E2E adjust <runId>`) and never a phone or name. pgTAP personas `+91 90000 030xx`, in-transaction, rolled back. Volume members `2xxxx` are never adjusted.

### 11. Flags (raised at the spec gate; status after the owner's rulings and the architect/designer amendments, 12 Dec 11:32)
- **T-1 (AC-16) — resolved:** AC-16 now holds the fix-forward step; §6 step 4 tests it. Original flag: "re-applying M2 and M3 from a clean reset" does not prove the fix-forward over 07 data that the Data model claims ("a later re-up of M2 validates the 07 shape over those rows"; 05 F1). Fix: AC-16 adds "re-applying M2 and M3 on the downed stack that holds adjustment rows succeeds and validates `credit_ledger_shape`" (§6 step 4).
- **T-2 (NFR T17 / AC-13) — resolved:** T17 now times q3a/q3b separately (index condition on `(center_id, occurred_at, id)`), and A-4 (a) drops q4/q5; §7 follows. Original flag: "each of three queries" vs q1–q5; and **q3 on the dev volume is an all-ties deep page**: `seed-volume.sql` writes its ≥ 50k audit rows with the default `occurred_at = now()` inside one transaction (l.148–169), so every volume row at vol-a shares one timestamp. The API cursor `occurred_at <= ts and (occurred_at < ts or id < cid)` then has an index condition only on `occurred_at`, and the `or` is a filter, so q3 scans ≈ 25,000 index entries to skip the tied rows above the cursor [Likely; not measured]. Fix (architect): either accept and measure (the test reports rows scanned via `Rows Removed by Filter`), or change the cursor predicate so the index bounds `id` within the tied timestamp (e.g. an `and=(occurred_at.eq.ts,id.lt.cid)` branch read as its own query, or the row comparison in a view-side function). The tests follow whichever the architect fixes; q3 is the gate either way.
- **T-3 (AC-12) — resolved:** AC-12 now states the per-center name for membership/ledger/visit/order rows and a `profiles` name only under 02 RLS; §3 row 12 follows. Original flag: "No member `profiles` name is ever returned to a CA" vs the view's `coalesce(…, pr.display_name)` for account/role rows: a person who is a member at A **and** staff at A has a profile readable by CA@A (02 `visible_profile_ids`). Fix: AC-12 reads "a `profiles` name is returned only where the caller may read that profile under 02 RLS; for membership, ledger, visit and order rows only the per-center display name". Tests assert that form.
- **T-4 (UX-AC-15) — resolved:** UX-AC-15 now bans UUIDs in visible text and accessible names and allows them only in member-link and paging-cursor hrefs; §3a row 15 follows. Original flag: "no UUID appears" conflicts with §2b/§2d member links (`/console/members/<membershipId>` is a UUID in the HTML). Fix: "no UUID except inside the href of a member link"; the test allows exactly that.
- **T-5 (UX-AC-3..8 example data)** "E2E Center" with "E2E Tmp Member": pool memberships live only at throwaway centers (`admin-db.ts` l.395), so the copy is asserted with the throwaway center's name ({center} is a variable). No spec change needed; noted so the verifier does not read it as a deviation.
- **T-6 (UX-AC-19) — approved (owner, T-c):** the paging write case runs L only; N runs the same paging read-only at E2E Center as the fixture CA.
- **T-7 (AC-17)** "the first nightly after the merge" is outside the PR; the PR evidence is the labelled run (§8 (3)) plus the verifier's fingerprint comparison (§8 (2)).
- **T-8 (AC-6 (c))** is testable only with forced orders (SKIP LOCKED makes "sees V active" the result whenever the adjustment holds the membership); the sampled form would almost never hit the other branch. Tests use forced orders for both branches (§4 (c)).
- **T-9 (AC-3) — resolved:** AC-3 now says a later `cancel` gets `visit_not_active`; §3 row 3 follows. Original flag: "a later staff `refund` or `cancel+refund` of V … gets `already_refunded`": an adjustment only names a `completed` or `cancelled` visit, and `queue_cancel_visit` refuses any non-active visit with `visit_not_active` before it looks at refunds (05 AC-9; spec: `queue_cancel_visit` unchanged). So `cancel+refund` after an adjustment answers `visit_not_active`, not `already_refunded`. Fix: the bullet reads "a later staff `refund` of V and a second adjustment naming V each get `already_refunded`; a `cancel` of V gets `visit_not_active` (V is no longer active)". Tests assert that form.

### 12. Fast-lane batches (proposal; CLAUDE.md never-batched list applies)
- **Trivial (one role + verifier):** §2 characterization (test-only, green).
- **Never batched (single loop each):** M1 + M2 shape/trigger/index/deferred check (0043; migration, ledger); M2 `admin_adjust_credits` + `console-admin` `ledger.adjust` (0044, fn; ledger write, auth); M2 credit-back flags + `queue_refund_visit` + `ledger_history` (0045; ledger, RLS view); M3 audit read path (0041, 0046, 0047; RLS/grants); 07 downs + `ci.yml` step + `regression-wiring` (CI); `volume-timing` T17 + part 6 (DB URL); the §4 races (ledger); the 07-A merge checkpoint.
- **Batch A-x (web, no write path):** `apps/web/lib/adjustment.ts`, `audit-copy.ts`, `audit-query.ts` (vt) + nav entry.
- **Batch A-y (web read-only UI):** `/console/audit` page, filters, table/cards, a11y (pw audit-log*).
- **Single:** Adjust dialog + "Give back 1 credit…" + `adjustCredits` server action (pw member-adjust*, vt console-actions-adjust): it sends ledger-writing requests (05 conservative precedent).
- 07-B: planned after its addendum.

## Proposed architecture changes (07 holds the lock; 07-A items applied to architecture.md on 12 Dec after the spec gate; 07-B items decided in principle, applied in 07-B)
- **Core entities:** CreditLedger types + `adjustment`. Visit + `kind` (member | guest) (07-B). Visit "per membership" becomes "per membership, or a guest visit with no membership" (07-B).
- **Permission matrix:** new rows
  - "Credit adjustment ± with reason": Member —, Staff —, Center admin ✓ (own center, never own membership), Platform admin ✓ (audited).
  - "Audit view": Member —, Staff —, Center admin ✓ (own centers), Platform admin ✓ (any center, plus platform rows; per center, A-4 (a)).
  - "Guest visit (07-B)": Member —, Staff ✓, Center admin ✓ (through their center role), Platform admin — (without a center role).

  The "Overrides" row text becomes "Credit adjustment (with reason)".
- **Cross-cutting → Credits:**
  - add "**Adjustment (D-63):** ±1…100, written only by `admin_adjust_credits`, center admin or platform admin of the center, never on one's own membership, paused allowed, inactive center refused. An optional visit link is +1 only, for a `completed` or `cancelled` visit of the same membership with its debit. **At most one refund or adjustment per visit** (index `credit_ledger_one_credit_back_per_visit`). Shape in the CHECK, state in `credit_ledger_reserved_types`, and a deferred trigger requires a notes row (admin actor ≠ member) and a `credit.adjusted` audit row";
  - lock order line: "07 adjustment: idempotency key → membership → center `FOR SHARE`";
  - the refund paragraph: "served-shake refunds are 07 overrides" → "served-shake and late credit-backs are visit-linked adjustments (D-63)".
- **Cross-cutting → Database grants:** "`authenticated` may SELECT only `auth_pins(user_id, must_change_pin)`, the three value columns of `platform_settings` **and 11 columns of `audit_events` (not `request_id`), under RLS (center admins of the row's center, platform admins all; D-64)**". The views list gains `console_audit_events`.
- **Cross-cutting → audit:** "Audit rows are readable by center admins (own active centers) and platform admins (all) through `console_audit_events`; names resolve under existing RLS only (D-64)."
- **Nightly (Release policy 2 (b)):** + "07: T17 `console_audit_events` DB p95 ≤ 50 ms (4 queries q1, q2, q3a, q3b as a center admin; confirm-on-breach)". Reconciliation + part 6 (adjustments). 07-B: AC-2 over member visits only + guest part (O-10), T18. The D-62 DB-gate list gains T17 (and T18).
- **Prod smoke (Release policy 3):** + anon REST `console_audit_events` and `audit_events` → 401/42501, no rows; anon `rpc/admin_adjust_credits` → refused (4xx), nothing executed; token-less POST to `console-admin` `ledger.adjust` → 401 `unauthorized` before any GoTrue or DB call (tester T-b, owner 12 Dec).
- **Decision log rows:**

| Date | Decision | Reason | Feature |
|---|---|---|---|
| 2026-12-12 | D-63 Credit adjustment: new `ledger_entry_type` `adjustment` (own migration file), ±1…100, center admin/platform admin of the center via `console-admin` `ledger.adjust` → `admin_adjust_credits` (D-22, explicit `centerId`, D-30); never own membership (function + deferred trigger, D-41); paused allowed; inactive center refused; balance never below 0 (03 trigger). Optional visit link +1 only for a completed/cancelled visit of the same membership with its debit; one refund **or** adjustment per visit (unique partial index); "refunded" flags and `queue_refund_visit` count both | ADM-04 (owner intent gate 12 Dec: override = adjustment); O-2 (b) keeps served-shake and late credit-backs provable per visit. CHECK + trigger + deferred check as D-55 | 07 |
| 2026-12-12 | D-64 Audit read path: RLS policy (CA own active centers, PA all) + 11-column grant on `audit_events` (no `request_id`) + `security_invoker` view `console_audit_events` (category, token, names via left joins under the caller's RLS); no definer, no new D-24 helper; two-way keyset paging (two bounded reads per page) on `(center_id, occurred_at desc, id desc)` and a per-center category expression index; scopes = active center, plus Platform (`center_id is null`) for PA (A-4 (a), no all-centers list); `ledger_history` + `visit_status`, `visit_credit_returned` for the console's "Give back 1 credit…" | O-6. Names only where 02/03 RLS already allows (D-23/D-27/D-37). Rejected: definer view (D-56 reasoning), set-returning helper (no predicate pushdown → full scan per page), stored category column (breaks the `to_jsonb(a)` audit assertions in 0010/0011/0014) | 07 |
| 2026-12-12 (07-B) | D-65 Guest visit: `visits.kind` member/guest; guests have null membership/user, a center FK and an `(id, center_id)` order FK; token from the D-46 sequence under the same class-4 lock; no ledger row (FK + `visits_complete` guest branch); no one-active rule; serialisation point = the visit row; created by staff/CA via `queue-action` `guest` | ADM-03, O-3 (a)/O-4 (a)/O-5 (a) | 07 |

- **Amendments:**
  - **D-45:** "`visits_complete` requires one −1 debit for a member visit, and no ledger row for a guest visit (07-B)."
  - **D-46:** "guest visits take tokens from the same per-center per-day sequence under the same lock (07-B)."
  - **D-54:** "guest visits are closed only by the job (no lazy close), locking the visit `SKIP LOCKED` (07-B)."
  - **D-55:** "one refund or adjustment per visit (D-63)."
  - **D-56:** "`refunded` = refund or visit-linked adjustment (07-A); views gain `visit_kind`, guests' `member_name` is null (07-B)."
  - **D-29 (A-6):** "the staff active center is sent only with `queue-action` `guest`, as the center the screen shows; SQL decides authZ."

## Risks & areas of concern (ranked)
1. **Enum value + migration transactions [Likely].** If the CLI or the hosted `db push` ever batched M1 and M2 into one transaction, M2 would fail with "unsafe use of new value". The separate file makes this safe under per-file transactions, and the first CI `db` run proves it. If it ever fails on hosted, the fallback is to deploy M1 alone first (two pushes).
2. **First client read of `audit_events` [Certain: no client read today, M 0102 l.57–58].** Free-text reasons written since 02 become visible to that center's admins. That includes reasons a platform admin wrote for deactivation, PIN resets and role removals. D-23 never banned phones or names in `reason`, so a reason may contain one (A-8).
3. **A change to a 05 writer and to the T10-gated helper.** `queue_refund_visit` and `queue_visit_extras` change only their predicates. Mitigation: verbatim bodies, 0034/0035 re-run, the post-merge nightly T10.
4. **Audit view cost.** Up to 10 left-join probes per row, each under its table's RLS (hashed SubPlans run once per query). T17 gates it. If q3 (deep page) regresses, drop the `profiles` joins and resolve actor names in the web, as member detail does.
5. **Category index matching [Likely].** The planner must match the inlined view expression to the index expression. If T17 q2 shows a scan, the fallback is a filter `action like any(...)` on the keyset index (still bounded by `limit`). There is no new column, because of the `to_jsonb(a)` tests.
6. **07-B is the larger risk.** Nullable membership touches every 04/05 invariant. Two FK gaps appear under MATCH SIMPLE (visit center, guest orders) and are closed by new FKs. Any missed writer (e.g. `close_stale_visits` with a null membership silently skipping guests [Certain: M 1003 l.29–32]) leaves stuck rows. Mitigation: a 07-B characterization test first (every writer × guest), and reconciliation part 5 counts stale guests too.
7. **Lock lending to 08 — withdrawn (owner 11:38):** 08 is paused until 07 is finished; no lend between 07-A and 07-B. The architecture lock is lent only to maint t6-confirm (#116) for its D-62 lines; the 07-A plan step A11 merges it.
8. **Android label lag (O-7).** Members see "Other entry" for adjustments until 07-B ships. Accepted by the owner at the intent gate.
9. **[07-B addendum] Pilot paper guest count (intent metric 3).** "Guest visits in the app ≥ 80 % of guests on the paper count" needs a baseline the app cannot produce. The 07-B addendum adds an R1 release-checklist line: the owner (or center staff) keeps a paper tally of walk-in guests for the same pilot days, and the release record in `sdlc/releases/R1.md` compares it with the count of `visits.kind = 'guest'` per center-local day. Until then metric 3 is unmeasured (intent [Uncertain]).
10. **D-62 noise.** T17 is a DB gate with confirm-on-breach, so it should not add red nights. HTTP gates are not extended.

## Out of scope
- Owner decision 3: a separate refund-of-served-shake action, check-in with 0 credits or a paused membership, closing stuck visits by hand.
- Guest payment, price or receipt; guest accounts or conversion to a member; a guest name (O-4).
- Editing or deleting audit rows; audit export or CSV; a "My centers" scope for center admins (UX Q-8 (a)); an "All centers" list for platform admins (A-4 (a)).
- 08 daily counts and queue monitor (OPS-01).
- T6 confirm-on-breach (maint item).
- Dropping the redundant 02/05 indexes.
- iOS.

## Open questions for the owner (A-n; recommendation first)
- **A-1 Size of a visit-linked adjustment.** **Decided (owner 12 Dec 11:32): (a).** (a) **Exactly +1** (recommended): a visit costs one credit, so "one credit-back per visit" reconciles to a serve (intent metric 1). (b) 1–100 with a visit: allowed by "1–100 either sign" (O-1), but a +5 tied to one visit cannot be reconciled. Unlinked adjustments keep ±1…100 in both options.
- **A-2 Which visits an adjustment may name.** **Decided (owner 12 Dec 11:32): (a).** (a) **Any `completed` or `cancelled` visit with its debit and no credit-back** (recommended): one DB rule, and it covers served shakes and late refunds. (b) Only `completed` visits, plus cancelled visits older than the 7-day Not served window, so staff keep the recent ones: adds a time rule in SQL (05 chose none, D-55).
- **A-3 Where the 07-A constants and labels live.** **Decided (owner 12 Dec 11:32): (a).** (a) **`apps/web/lib/adjustment.ts` in 07-A, moved into `@wp/domain` in 07-B** (recommended): no `packages/**` change, so the Android fingerprint and the APK stay unchanged (O-7 (a)). Cost: one small duplicate for one milestone. (b) `@wp/domain` now: one extra cold Android build (~40 min), and Android shows the new label in 07-A, which contradicts O-7.
- **A-4 Platform admin audit scope (revised after the UX merge).** **Decided (owner 12 Dec 11:32): (a) per active center + Platform scope only; no "All centers", no extra indexes, no T17 q4/q5.**
  - (a) Per active center plus a "Platform" scope only: two fewer indexes on `audit_events`, and no T17 q4/q5.
  - (b) **As UX §2a: per active center, "Platform (no center)" and "All centers" with a Center column** (architect's recommendation before the gate; not chosen): the UX is designed for it, and the cost is two more indexes (`audit_events_keyset`, `audit_events_category_keyset`; not built), ≈ 3 more index entries per audit insert, and T17 q4/q5.

  Center admins stay on the active center in both options (UX Q-8 (a)).
- **A-5 "Refunded" flags include visit-linked adjustments.** **Decided (owner 12 Dec 11:32): (a).** (a) **Yes** (recommended): staff do not offer a refund that would fail, and the member's cancelled-visit screen says the credit came back. (b) Separate flag `credited_back`: a new view column in three views, and an app change.
- **A-6 (07-B) Guest creation sends the center.** **Decided (owner 12 Dec 11:32): (a).** (a) **Amend D-29: `queue-action` `guest` carries the center the queue shows; SQL decides authZ** (recommended; same principle as D-30). (b) Derive the center server-side from the staff member's only center: fails for multi-center staff.
- **A-7 (07-B) Guest visit shape.** **Decided (owner 12 Dec 11:32): (a).** (a) **`visits.kind` with null membership/user** (recommended): tokens, queue, TV, views and the state machine stay one model. (b) A separate `guest_visits` table: every reader (`tv_board`, `staff_queue`, tokens, orders FK) needs a union, and the D-46 sequence spans two tables.
- **A-8 Reasons in the audit view.** **Decided (owner 12 Dec 11:32): (a), phone-like digits masked.** (a) **Show reasons to the center's admins as written** (recommended; console member detail already shows ledger reasons), and the page masks phone-like digit runs in reasons with the 03 masking rule. (b) Hide reasons written by a platform admin from center admins. (c) No masking.
- **A-9 Existing test changes (one ruling).** **Decided (owner 12 Dec 11:32): approve all listed (#1, #7, §9 #2, #8, #9, #10, #11); §9 #12 no change (UX Q-5 (b)).** The tester confirmed none is needed for my #2–#6. Recommendation: approve all of the following; each stays exact or gets stricter:
  - **#1** `0008` l.120: `audit_events` SELECT cell → RLS rows.
  - **#7** `0020` l.318–321: `ledger_history` gains two columns.
  - **Test strategy §9 #2** `0007` l.19–20: `audit_events` policies = exactly `{audit_events_select_admin}`.
  - **§9 #8** `0032` l.107–110: `ledger_history` full column list + the two flags.
  - **§9 #9** the view coverage guards `0020`/`0023`/`0030` (d): + `console_audit_events → 0041`.
  - **§9 #10** `0037` l.219–231: views over visits/orders + `console_audit_events`.
  - **§9 #11** `regression-wiring.test.sh` l.252–255: 6 migration-test steps, 7 cron switch-offs.

  §9 #12 (`console-nav.test.ts`) is ruled together with UX Q-5. §9 #13 is additive in 07-A and ruled by O-10 for 07-B.

### Spec conflicts between UX text and the API (UX text left unedited; the API names win, as the UX section states)
1. **Audit action name:** UX §2c row "07-B guest creation (proposed `visit.guest_added`)" and §9 R-4 → the API name is **`visit.guest_created`**. Its `after` carries `kind:'guest'` instead of the proposed `guest:true`, plus `token_no` and `service_day`. The UX shown text "Guest visit added" is unchanged.
2. **Adjust refusal codes:** UX §1e and §5 propose `visit_active` and `visit_already_adjusted` → the API uses **`not_refundable` `{visitStatus}`** and **`already_refunded` `{entryId}`**, both reused from 05. The copy is unchanged and mapped by `adjustErrorCopy` (API → "Adjust dialog: code → copy").
3. **Visit mismatch:** UX §1e row "Visit not of this member / gone (`not_found`)" → the API returns **`invalid_visit`** (400) for a visit mismatch, and `not_found` only for the membership. The copy is the same as the UX states (generic, or the member `not_found` copy).
4. **Where the 07-A copy lives:** UX §5 and §7 place `ledgerAction:'adjust'`, `quantityKind:'adjustment'` and `ledgerEntryLabel('adjustment')` in `packages/domain` in 07-A. The API puts them in `apps/web/lib/adjustment.ts` until 07-B (A-3 (a)), so no 07-A change under `packages/**`. If the owner picks A-3 (b), UX Q-7 (b) follows: ship "Correction" in 07-A.
5. **Read flag name:** UX §1c and §9 R-2 propose `visit_credit_returned` and `visit_status`, which are adopted as is (AC-9a). No conflict.
6. **Paging and scope — resolved (owner 12 Dec 11:32, A-4 (a)):** UX Q-1 (a) and Q-8 (a) match the API. The UX §2a "All centers" scope option, its intro line, the Center column and UX-AC-21's first clause are **not built** (UX text left as merged; the designer/orchestrator strike them). `center_name` stays in the view (harmless, used for the Platform-scope "—" and future use).

## Handoff
#### architect · spec · 2026-12-12
- **Read:**
  - CLAUDE.md, architecture.md, roadmap.md (both locks → 07), 07 intent.md (gate O-1..O-10).
  - Migrations 0412, 0402 (ledger functions), 0610, 1001, 1002, 1003, 1101, 1102 (tv anon), 0102 (audit), centers_roles helpers, `actor_gate`/`idem_*`.
  - `console-admin/index.ts`, `queue-action/index.ts`, `_shared/credits.ts`; console member detail page and `nav.ts`.
  - `packages/domain` `ledgerCopy.ts`/`queue.ts`; mobile `LedgerList.tsx`, `VisitStatusScreen.tsx`, `CancelSheet.tsx`.
  - `volume-timing.test.sh` reconcile/reconcile05 (read only); `seed-volume.sql` audit rows; pgTAP 0007/0008/0009/0017/0025 audit/ledger pins; the Android fingerprint script; the 05 spec as the model.
- **Produced:** this spec (Status: draft): 07-A in full (M1–M3 SQL, function steps, grants, downs, API, NFR incl. T17 and reconciliation part 6, existing test changes) and 07-B to design level with marked addendum items; A-1..A-9. No code, test, architecture.md or plan.md edit; no commit.
- **State:** ready for the designer (UX section, 07-A dialog and audit page first) and then the spec gate. plan.md does not exist yet (planner), so this handoff lives here as the caller asked.
- **Assumptions:**
  - [Likely] the CLI applies each migration file in its own transaction (Risk 1);
  - [Likely] 0007 l.33 and 0009 l.20 stay green under a column grant;
  - [Likely] the probe admin is CA at vol-a, and the volume audit rows sit at vol-a/vol-b;
  - [Likely] the planner matches the category expression index through the view;
  - [Uncertain] whether a column-grant sweep beyond 0009 pins authenticated's column set, and whether `06_down.test.sh` re-ups past 06.
- **Next:** designer: UX for the Adjust dialog, the audit page (summary copy per action, actor fallbacks, filters, cursor), and the 07-B guest entry (addendum later). Orchestrator: owner rulings on A-1..A-9 at the spec gate. Planner: 07-A plan (never-batched: M1–M3, `console-admin` action, CI downs step). Tester: Test strategy after the gate merge, confirming the A-9 list against the files.

#### architect · spec amend after UX merge · 2026-12-12
- **Read:**
  - the merged UX section (§1–§11; R-1..R-6, Q-1..Q-8);
  - `errorCopy.ts` l.128–241;
  - the T1/T5 queries in `volume-timing.test.sh` l.513–524;
  - `0020_isolation_03` l.318–323;
  - centers RLS (M 20261201000001 l.194–196);
  - the audit `after` keys of `center.created`, `member.*` and `credit.granted`.
- **Produced (technical sections only; no UX text changed):**
  - AC-9a / FR-2a: `ledger_history` + `visit_status`, `visit_credit_returned` (M2 part 9, down, T1/T5 cost; test change #7);
  - AC-13, M3 and API: `center_name`/`center_timezone` in the view, two-way keyset, PA "All centers" with two extra indexes and T17 q4/q5;
  - an R-3 coverage table (no 07-A gap; 07-B appends `visit_kind`);
  - API "Adjust dialog: code → copy" via web-local `adjustErrorCopy`;
  - 07-B: `visit.guest_created` `after` keys, guests excluded from `staff_unserved_visits`;
  - A-4 revised to recommend (b);
  - new "Spec conflicts" list (6 items).
- **State:** the technical sections are consistent with the UX. Remaining owner calls are A-1..A-9 and the conflicts list, items 4 and 6, which depend on A-3/A-4. No code, test, architecture.md or plan.md edit; no commit.
- **Assumptions:**
  - [Likely] the `ledger_history` subquery is one partial-index probe per visit row;
  - [Likely] `ledger_history` has no dependent view, so the down can drop and recreate it;
  - [Uncertain] which platform admin T17 q4/q5 can use on dev.
- **Next:**
  - Designer: re-check §1e/§2c copy against the conflicts list (names only).
  - Orchestrator: route A-1..A-9 and the conflicts list to the owner at the spec gate.
  - Planner: 07-A plan.

#### architect · spec amend after test strategy · 2026-12-12
- **Read:** the tester's §9 and §11 (T-1..T-9); `queue_cancel_visit` (M 1002 l.445–449).
- **Produced (technical sections only):**
  - AC-16 and Down scripts: fix-forward re-apply over adjustment rows (T-1);
  - T17: six queries; the API cursor became two bounded reads (ties: `occurred_at = ts and id < cid`; then older), so an all-ties deep page reads ≤ 51 entries instead of ≈ 25,000 (T-2);
  - AC-12: the profile-name rule reworded (T-3);
  - AC-3: `cancel` after a linked adjustment → `visit_not_active` (T-9);
  - A-9: one consolidated ruling list (incl. §9 #2, #8–#11).
- **State:** no UX or test text edited; no commit.
- **Next:** orchestrator to the spec gate.

#### architect · post-gate · 2026-12-12
- **Read:** owner spec-gate decisions (12 Dec 11:32: A-1..A-9, UX Q-1..Q-8, T-a..T-c).
- **Produced:**
  - spec: Status approved; A-4 (a) applied (no "All centers": M3 has two per-center indexes, down, T17 = q1, q2, q3a, q3b, API scope rules, Spec conflict 6 resolved); every A-n marked Decided; Risk 9 = 07-B addendum item for the pilot paper guest count (release-checklist line, intent metric 3); prod smoke + token-less `console-admin` (T-b).
  - `sdlc/product/architecture.md` (07 holds the architecture lock): header Updated; Core entities + `adjustment`; permission matrix (Overrides = adjustment, new Audit view row); Credits (Adjustment paragraph, lock order, served-shake line); audit read rule; Database grants (`audit_events` 11 columns, `console_audit_events`, `ledger_history` columns); nightly T17 + reconciliation part 6, D-62 DB-gate list + T17; prod smoke rows; decision rows D-63, D-64; D-55 and D-56 amended for 07-A.
- **Not applied (07-B, decided in principle):** D-65 guest visit, A-6 (D-29 amendment), A-7, the D-45/D-46/D-54 guest amendments, the D-56 `visit_kind` part, Core entities Visit `kind`, the permission row "Guest visit", T18 and the AC-2 member/guest split. None is needed now for consistency: no 07-A object depends on them.
- **State:** ready for the planner (07-A). No code or test edit; no commit (the orchestrator commits, prefix `arch:`).
- **Next:** planner: 07-A plan. Designer/orchestrator: strike the UX §2a "All centers" option, its intro line, the Center column and UX-AC-21's first clause (A-4 (a)); the tester drops T17 q4/q5 and the all-centers cases.

#### designer · spec UX · 2026-12-12
- **Read:** CLAUDE.md; architecture.md; roadmap.md (07 holds both locks); 07 `intent.md` (approved, gate 11:05); ui-reference.md; 05 spec UX §0–§13; console code: `members/[membershipId]/page.tsx`, `MemberActions.tsx`, `RecordSubscriptionDialog.tsx`, `OpeningBalanceDialog.tsx`, `VoidEntryAction.tsx`, `ConfirmWithReasonDialog.tsx`, `LedgerHistoryTable.tsx`, `ConsoleShell.tsx`, `nav.ts`, `loading.tsx`, `member-roster-query.ts`; domain `errorCopy.ts`, `ledgerCopy.ts`, `credits.ts`; mobile `QueueScreen.tsx`, `CancelSheet.tsx`, `QueueMoreSheet.tsx`, `OrderScreen.tsx`, `LedgerList.tsx`; every `insert into public.audit_events` in `supabase/migrations` (audit action list, before/after keys); `ledger_history` view.
- **Produced:** `sdlc/features/07-admin-override-guest/spec-ux.draft.md` (UX §0–§11, UX-AC-1..28, Q-1..Q-8, R-1..R-6). No spec.md, code, test or data-model edit; plan.md does not exist yet, so this entry lives here for the orchestrator to copy.
- **State:** draft complete for 07-A; 07-B covered at spec depth with an addendum list (§4h). Waiting for the architect's API names and the owner's answers to Q-1..Q-8.
- **Assumptions:** [Certain] staff never reach the console; audit actions and keys as listed (grep of migrations); `ledger_history` carries `visit_id`/`visit_token_no`. [Likely] the architect adds a visit-returned flag and a visit kind flag to the reads; a linked adjustment is +1 only; the audit read can resolve names under the reader's RLS like member detail. [Uncertain] whether 07-A changes `packages/domain` (Android fingerprint, Q-7); `platform.settings_changed` before/after key names; guest token-cap copy.
- **Next:** orchestrator merges into spec.md "## UX flows & screens" and routes §9 R-1..R-6 to the architect and Q-1..Q-8 to the owner; tester derives UX-AC tests (07-A first); designer re-checks copy against the architect's final codes at the spec gate.
- **Amend after test strategy (12 Dec):** UX-AC-15 reworded per T-4. No UUID may appear in visible text or accessible names. Ids are allowed only in member-link and paging-cursor `href`s. §2b Reason and §2f now note A-8 (a) reason masking. T-5, T-6 (paging writes only in the local L run, nightly read-only) and T-7/T-8 need no UX change. §2a matches the architect's revised A-4 (b): center admin on the active center; platform admin has active center, "Platform (no center)" and "All centers" with a Center column. If the owner picks A-4 (a), drop the "All centers" option, its intro line, the Center column and UX-AC-21's first clause. Spec conflicts 1–4 (API names `visit.guest_created`, `not_refundable`/`already_refunded`, `invalid_visit`, web-local copy) are accepted; the shown copy is unchanged.
- **Spec gate (owner 12 Dec 11:32):** applied A-4 (a): "All centers" scope, its intro, caption and copy, the Center column and UX-AC-21's first clause are removed. Q-5 (b): "Credits · soon" stays. Q-1..Q-4 and Q-6..Q-8 are marked Decided as recommended. A-8 (a) masking was already noted.
- **A9 blocker (12 Dec):** §2a 4 now gives the exact result-line copy for every filter combination. With any filter set, the prefix is "{category or All categories} · {date part or all dates}. "; with no rows the line is empty. Builder: `filterSummary` must change ("Credits." → "Credits · all dates."). Tester: `audit-log.spec.ts:770` `/^Credits · /` stays unchanged.

#### tester · spec test strategy · 2026-12-12
- **Read:** CLAUDE.md; architecture.md (test paths, D-07, D-08, D-44, D-62, fixture rules); roadmap.md; 07 intent.md (O-1..O-10, O-10 ruling); this spec in full; 05 spec Test strategy (model); pgTAP 0007, 0008, 0009, 0011, 0015, 0020, 0022, 0023, 0028, 0030, 0032, 0034, 0037, 0039, 0040 (audit, ledger_history, policy, column-privilege and view-coverage pins); `supabase/tests/migrations/02_app_role`, `04_down`, `05_down`, `06_down`; `scripts/tests/volume-timing.test.sh` (sign-ins, T1/T5, reconcile, reconcile05), `regression-wiring.test.sh`; `scripts/seed-fixtures.ts`, `seed-volume.ts`/`.sql`; `scripts/ci/android-e2e-fingerprint.sh`; `console-admin/index.ts` (Bearer check), `console-admin-members.test.ts` (rate budget), `zz-functions-log.test.ts`; web `console-nav.test.ts`, `console-token.spec.ts`, `console-shell.spec.ts`, `members-own.spec.ts`, `smoke.spec.ts`, `e2e/test-utils/admin-db.ts`; mobile `wallet.test.ts`, `MemberWallet.test.tsx`; `docs/test-data.md`.
- **Produced:** "## Test strategy" §1–§12 in this spec (files, characterization, AC-1..17/9a + AC-B1..B6 and UX-AC-1..28 + smoke map with milestone, N/S and plan step type, races, isolation/privacy, 07_down, nightly T17 + part 6, Android impact, existing-test changes, data hygiene, T-1..T-9, batch proposal). No test file, no other spec section, no plan.md; no commit (caller's instruction).
- **State:** ready for the spec gate. 52 ACs mapped (18 07-A AC, 6 07-B AC, 28 UX-AC) + smoke. New: 7 pg files + 1 prelude + 1 sh down test + 1 fn file + 4 vt + 4 pw (07-A), 07-B outline; appended: 7 existing files; changed (§9): 8 need a ruling (#1, #7 from A-9; **new** #2 0007 l.19–20 policy count, #8 0032 l.107–110 column list, #9 0020/0023/0030 view guards, #10 0037 l.219–231 view list, #11 regression-wiring l.252–255 step counts; #12 only with UX Q-5 (a)); O-10 already rules the 07-B reconciliation change; architect's #3, #4, #6 need no change.
- **Assumptions:**
  - [Certain] fixture PA `+91 90000 00004` exists (seed-fixtures.ts l.49); probe admin is CA at vol-a/vol-b; `06_down` is version-pinned; no global authenticated column-grant sweep exists; `wallet.test.ts` pins Android's select list; the fingerprint excludes `*.test.tsx`.
  - [Likely] the fixture PA signs in with `FIXTURE_PIN` on dev; the 0008/0011/0015 readable-relations sweeps stay green unedited; `02_app_role.test.sh` re-ups M1 cleanly after 03's down drops the enum; T17 q3 is an all-ties deep page on the volume data (T-2, not measured).
  - [Uncertain] owner choices still open at writing: A-1..A-9, UX Q-1..Q-8 (tests assume the recommended options: A-1 (a), A-3 (a), A-4 (b), A-5 (a), Q-1 (a), Q-5 undecided); the reusable hosted center `e2e-adjust-n` (§7) needs the owner's OK.
- **Gate update (12 Dec, after owner 11:32):** §9 #1, #2, #7–#11 marked Ruled; #12 no change (Q-5 (b)); T17 = q1, q2, q3a, q3b (A-4 (a), q4/q5 and the UX-AC-21 All-centers clause dropped); T-1–T-4, T-9 marked resolved per the amended AC-3/12/16, T17 and UX-AC-15; T-a `e2e-adjust-n`, T-b token-less console-admin smoke, T-c paging (L writes, N read-only) recorded as approved.
- **Next:** orchestrator: route §9 #1, #2, #7–#12 and T-1..T-9 (T-2 and T-9 to the architect first) to the spec gate; planner: 07-A plan steps per §12 with the AC → test map copied into plan.md; tester: §2 characterization commit first, then each step's tests red in CI.
