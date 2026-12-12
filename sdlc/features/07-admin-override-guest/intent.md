# Intent: Credit adjustment, guest visit and audit view
Author: Sid Krishnaraj (drafted by planner) · Status: approved (owner, 12 Dec 2026, 11:05 IST) · Date: 2026-12-12
Roadmap item: 07-admin-override-guest · Release: R1 · Moves product metric: "Credit accuracy: every serve reconciles to a ledger entry, 100 %, no silent changes" and "Pilot visits recorded digitally ≥ 80 %" (guest visits) [Certain: product.md metrics table]. Scope per owner decisions 12 Dec 2026, 10:58 IST (below).

## Problem
- **ADM-04 (Must).** PRD: "Admin override requires role permission and reason"; release-gate AC: "Admin override requires authorized role and reason; audit entry is visible" [Certain: PRD §7, §11]. Today an admin can grant (capped, with an order ID), record one opening balance, and void either one whole [Certain: `console-admin/index.ts` l.190–213]. There is no way to correct a balance by a free amount with a reason. Staff can refund only a cancelled visit with its debit, at most once [Certain: M 20261210000001 l.217–258, D-55]. 05 sent "refunds of served shakes and refunds older than the Not served window (7 service days)" to 07 [Certain: 05 spec l.70, l.1050, l.1360].
- **Audit not visible.** Every credit, role and queue action writes an `audit_events` row, but no client can read it: `authenticated` has no grant at all [Certain: M 20261201000002 l.57–58]. The console shows ledger reasons on member detail only [Certain: `members/[membershipId]/page.tsx` l.160–190]. Nobody can review staff refunds, which 05 accepted on the premise that "07's audit view makes it visible" [Certain: 05 spec l.1343].
- **ADM-03 (Must).** "Admin can add a guest/single visit" [Certain: PRD §7]. Today a visit needs a membership and an account: `visits.membership_id` and `user_id` are NOT NULL with a FK to the membership [Certain: M 20261206000001 l.31–47]. So a walk-in cannot get a token, and their drinks are not in the queue, on the TV or in any count.

## Proposed outcome
**Milestone 07-A: credit adjustment + audit view (console only; recommended first)**
- A center admin (or platform admin, O-1) opens a member, chooses **Adjust credits**, enters + or − n and a mandatory reason. The server writes one new ledger entry type (working name `adjustment`), one `credit_ledger_notes` row (reason, actor) and one audit row in one transaction (D-22). Idempotent. Balance never below 0 (O-1).
- The member sees the entry in their history with no reason and no actor (D-36). Label per O-5.
- **Audit view** in the console: a read-only, paged list of a center's audit events, scoped per O-4.

**Milestone 07-B: guest visit (owner decision 2: no account, no membership, no ledger entry)**
- Staff or an admin (O-2) creates a guest visit at their center: the normal combined tea + shake order, a token from the same daily sequence, payment in cash outside the app.
- The guest's orders go through the normal staff queue and the TV like any other visit. Tea is completed by staff (no member app). A cancelled guest visit offers no refund.
- Guest visits are counted and reconcile separately from member visits (O-3).

## Users & systems affected
Center admin, platform admin (console) · counter staff (guest creation, if O-2 says mobile; guest rows in their queue) · walk-in guests (token on the TV only) · members (new history entry type) · `supabase/migrations` (new enum value, ledger shape and trigger branches, audit read path, visit model) · `console-admin` (new actions) · maybe a new Edge Function or a `queue-action` action for guest creation · `apps/web` console (adjust dialog, audit page, nav entry) · maybe `apps/mobile` (guest button; null-name and no-refund handling) · `packages/domain` (quantity rule, labels) · nightly reconciliation (`scripts/tests/volume-timing.test.sh`, tester path) · architecture.md (D-45, D-46, D-54, D-56, permission matrix).

## Success metrics
1. **Credit accuracy for adjustments:** 100 % of adjustment entries have a notes row with a reason and actor, and an audit row; 0 without. Proof: the DB refuses an adjustment without them (pgTAP, deferred check as for refunds, D-55) and the nightly reconciliation counts 0 mismatches on dev [Likely measurable; the same pattern exists for refunds, M 20261210000001 l.263].
2. **Audit visible:** every audited credit and queue action at a center is listed in that center's audit view for its center admin; 0 rows of another center (isolation test); a staff refund appears with its reason. Proof: Playwright + pgTAP.
3. **Guest visits digital:** every guest served gets a visit row with a token, and both orders reach `served`/`completed` through the normal queue. Proof: CI end to end (create → queue → TV → served). Pilot: guest visits in the app ≥ 80 % of guests on the paper count for the same days [Uncertain: needs a paper guest count at the pilot, like the peak-wait baseline].
4. **Member visits unchanged:** the AC-2 reconciliation still holds for member visits (per center count(debit) = count(member visits), each with exactly one −1 debit), and guest visits have 0 ledger entries. 0 mismatches nightly.
5. **Counter speed:** creating a guest visit takes ≤ 3 taps plus the drink choices [Uncertain: target to be confirmed by the designer]; staff state changes stay ≤ 2 taps.

## Constraints
- **Locks:** owner decision 1 gives 07 the schema and architecture locks; the roadmap still says `Architecture lock: 06 · Schema lock: 06` and row 07 says "Arch change? no" [Certain: roadmap.md l.2, l.12]. No migration and no architecture.md edit until the roadmap PR on main lands. Row 07 needs "Arch change: yes".
- **Ledger rules hold:** credits change only through ledger entries (D-35, D-38); balance check under the membership row lock (`credit_ledger_before_insert` (4)) [Certain: M 20261204000001 l.224–228]. `credit_ledger_shape` fails closed for a new type until it gets its own branch [Certain: 05 spec l.304; M 20261210000001 l.47]. A new enum value needs its own migration step before use [Likely: Postgres `ALTER TYPE … ADD VALUE` restriction inside one transaction]. A mandatory reason needs the new audit action added to `audit_reason_required` [Certain: M 20261210000001 l.55–58].
- **D-41:** admins never write to their own membership [Certain: architecture.md D-41].
- **Audit rows hold no names or phones** (D-23) [Certain: M 20261201000002 l.21–31]. So the audit view must resolve names at read time under the reader's RLS, as member detail does for actors (l.160–166).
- **The guest visit conflicts with the 04/05 visit model [Certain unless noted]:**
  - `visits.membership_id`, `user_id` NOT NULL + membership FK (M 20261206000001 l.33, l.40–41).
  - Deferred `visits_complete` requires one tea, one shake and one −1 debit **of its own membership** for every visit (same file l.250–267; its comment already says "07 guest visits will amend").
  - `visits_one_active` is per membership (l.48), so a guest has no duplicate guard beyond the idempotency key [Likely].
  - Tokens (D-46) are per center per day; a guest must take the same sequence, or the TV shows two `012`s [Likely].
  - Every 05 queue writer locks the membership first (`queue_advance_order` l.180, `queue_cancel_visit` l.440, `queue_refund_visit` l.570, M 20261210000002), and the stale-visit job loops over memberships with `SKIP LOCKED` (M 20261210000003 l.29). A guest visit has no membership to lock, so the architect must give it a new serialization point and a stale-close path (D-54).
  - `queue_visit_extras` inner-joins `center_memberships` (M 20261211000001 l.21); the views left-join it, so a guest row would show `member_name` null [Likely]. Mobile already hides a null name (`WaitingForTeaCard.tsx` l.76).
  - `tv_board` does not join memberships (M 20261210000002 l.660–678), so guest orders would appear on the TV with no change [Likely].
  - The nightly AC-2 check "count(debit) = count(visits)" (`volume-timing.test.sh` l.28–29) fails once a guest visit exists. It is a tester-owned test, so changing it to member visits only is a contract change and needs an owner ruling (as 06 O-11).
  - Member-side reads (`my_visits`, D-51) and the D-55 refund rule assume a membership; guests must stay out of both.
- **Android build reuse:** any change under `apps/mobile/**` or `packages/**` (non-test) changes the E2E APK fingerprint and costs one cold Android run (~40 min) [Certain: architecture.md Release policy; 06 intent l.29]. A JS-only mobile change ships as an EAS Update; no native change, no new APK.
- **Never batched (D-44):** migrations, RLS/grants, ledger writes, CI changes. Most of 07 is in that list, so expect few fast-lane batches.
- **Tests:** full suite per PR; DB, function and e2e in CI only (D-08); fixtures only `+91 90000 0xxxx`; members that get adjustments come from `6xxxx–9xxxx` (never deleted); tests never write to fixture wallets.
- **Size:** A (one enum + shape/trigger branch + one definer function + action + dialog + audit read path + page) ≈ 1 week; B (visit model change across check-in, five queue writers, stale job, views, reconciliation, maybe mobile) ≈ 1.5 weeks [Uncertain: from 04/05 durations, not measured]. Together > 2 weeks, hence two milestones.

## Behaviour that must not change
D-03 (exactly one debit at member check-in; no automatic refund) · D-35 (append-only ledger, balance = SUM, never below 0 under the membership lock) · D-36 (members never see reasons or actors) · D-38 (no deletes) · D-41 (never one's own membership) · D-45 for member visits (one tea, one shake, one −1 debit; `member_check_in` the only debit writer) · D-46 token rules (gapless per center per day, `012` format) · D-55 refunds (one per visit, cancelled shake, reason, notes + audit) · D-54 day close for member visits · D-56 staff read isolation · AC-2 reconciliation for member visits · TV shows no personal data (D-60 columns unchanged) · 04/05/06 flows and every existing test green · `mobile-native-unchanged` green; Android E2E fingerprint unchanged in 07-A if O-5 (a). **Intentional changes:** a new ledger entry type; an audit read path for admins; visits without a membership (07-B).

## Out of scope
Owner decision 3: refunding served shakes as its own action · checking in with 0 credits or a paused membership · closing stuck visits by hand · guest payment, price or receipt in the app · guest accounts or conversion of a guest to a member · editing or deleting audit rows · audit export/CSV · daily counts and queue monitor (08, OPS-01) · T6 confirm-on-breach (separate maint item, owner decision 6) · iOS.

## Open questions
- **O-1 Credit adjustment rules.**
  - Who: (a) center_admin of the center + platform_admin, per the matrix "Overrides" row [Certain: architecture.md permission matrix]; (b) staff too. **Recommend (a)**: staff already have per-visit refunds; a free amount is an admin decision.
  - Size: (a) 1–100 either way (same cap as a grant); (b) 1–20; (c) no cap. **Recommend (a)**; larger fixes use grant/void.
  - Below 0: (a) never (current DB rule); (b) allowed for − adjustments. **Recommend (a)**: changing the D-35 invariant affects check-in and every balance read.
  - D-41: **recommend it applies** (refused on one's own membership). Paused membership: **recommend allowed** (as grants, O-5 in 03). Inactive center: **recommend refused** (`center_inactive`, as other ledger writes) [Likely].
- **O-2 Served-shake and late refunds (05 deferral).** A +1 adjustment restores the balance, but it does not name the visit, so nothing stops a second refund for the same visit and reconciliation cannot tie it to a serve. Options: (a) plain adjustment, visit named only in the reason text; (b) the adjustment may optionally name a visit of the same membership, and the DB allows at most one refund or +adjustment per visit; (c) a separate "late refund" action (owner excluded it). **Recommend (b)**: keeps "credit accuracy" provable for the 05 deferral at small cost. Owner decides; the architect designs.
- **O-3 Who creates a guest visit, and where.** (a) Staff on mobile at the counter; (b) admin console only; (c) both. **Recommend (a)**, plus center admins through their mobile staff role: the walk-in is at the counter, which has a phone, not a desktop (principle 1). Cost: a JS mobile change (EAS Update, one cold Android E2E build). (b) needs no mobile change but assumes a desktop at the counter [Uncertain: owner knows the counter setup].
- **O-4 Guest identifier.** (a) None: token only; (b) a free-text first name for calling out. **Recommend (a)** (principle 5, D-23). The audit row for guest creation records actor, center, token, no person.
- **O-5 Guest counting.** (a) A visit kind flag (member | guest), counted in the nightly reconciliation (guest visits = 0 ledger entries) and shown in the staff queue as "Guest"; daily totals in 08 OPS-01; (b) not flagged. **Recommend (a)**: metric 3 needs it, and 08 can count without a schema change.
- **O-6 Audit view minimum.** Recommend: console page `/console/audit`; center admin sees own centers, platform admin all; newest first, 50 per page; filters: date range and category (credits, members, roles/accounts, queue/visits, centers/settings); columns: time, actor (name if readable, else role), action in plain words, object (member display name at that center, or token for visits), reason, change summary from before/after; read-only; no phone (D-27). Staff: no access. System rows (day close) shown as "System". Alternatives: (b) per-member audit tab only; (c) platform admin only. **Recommend the page above**; it also covers 05 staff-refund review.
- **O-7 Android label for the new entry type and other mobile changes.** (a) No mobile change in 07-A: Android shows "Other entry" for an unknown type [Certain: `packages/domain/src/ledgerCopy.ts` l.16–18], warm Android build; (b) add a label (e.g. "Correction") in `@wp/domain`: one cold Android build + EAS Update. **Recommend (b)**, done in 07-B together with the guest mobile change so the cold build happens once; until then (a). If O-3 is (b), 07 has no mobile change at all.
- **O-8 Milestone order and the lock for 08.** Recommend **A → B**: A is the ADM-04 release-gate AC, uses proven ledger patterns and touches no 05 concurrency code; B rewrites the visit model under the 05 queue writers and needs more design. 07 holds the schema lock through B, so 08 can add no migration until 07-B merges. Options: (a) as is; (b) lend the schema lock to 08 between 07-A merge and 07-B migrations (as 06 lent locks to 05 on 10 Dec). Owner decides; a roadmap change is a proposal for the orchestrator.
- **O-9 Nav overlap with 08.** Both add console nav entries (07: Audit; 08: queue monitor, config). Recommend 07 adds its entry in the existing nav list only, and 08 rebases (merge order 07 → 08).
- **O-10 AC-2 test change.** Confirm that the tester may change the nightly AC-2 reconciliation to "member visits" and add a guest part (guest visits: 0 ledger entries), as a ruling covering only those tests.

## Owner decisions (12 Dec 2026, 10:58 IST; before the intent)
1. 06 is shipped. 07 holds both the schema and the architecture lock (roadmap PR follows on main).
2. Guest/single visit = a walk-in with no account and no membership; staff or an admin creates a visit with a token and the normal combined order; cash outside the app; no ledger entry.
3. Overrides in scope = only a manual credit adjustment, + or −, with a mandatory reason.
4. Audit view stays in scope; its minimum is defined here (O-6).
5. 08 runs in parallel (Batch B), merge order 07 → 08; 08 adds no migration while 07 holds the schema lock.
6. T6 confirm-on-breach is a separate maint item, not 07.

## Intent gate (owner, 12 Dec 2026, 11:05 IST: "i approve the intent")
Approved with every open question resolved as recommended in the gate summary (11:0x IST):
- **ADM-04 reading:** in R1 "override" = the manual credit adjustment (0 credits → +adjustment then a normal check-in; paused → the existing Resume). The release-gate AC "Admin override requires authorized role and reason; audit entry is visible" is met by the adjustment + audit view.
- **O-1** center_admin + platform_admin only; quantity 1–100 either sign; balance never below 0; D-41 applies; allowed on a paused membership; refused at an inactive center.
- **O-2 (b)** an adjustment may optionally name a visit of the same membership; at most one refund or +adjustment per visit (DB-enforced).
- **O-3 (a)** guest visits created by staff on mobile at the counter (center admins through their staff role); JS-only mobile change in 07-B (EAS Update, one cold Android E2E build).
- **O-4 (a)** no guest identifier; token only.
- **O-5 (a)** visit kind flag (member | guest), counted in the nightly reconciliation, shown as "Guest" in the staff queue.
- **O-6** `/console/audit` as recommended (center admin own centers, platform admin all, staff none; newest first, 50/page; date + category filters; reason shown; no phones).
- **O-7** no mobile change in 07-A ("Other entry"); proper label in 07-B with the guest change.
- **O-8 (b)** milestones A → B; the schema lock is lent to 08 between the 07-A merge and the first 07-B migration (orchestrator's recommendation in the gate summary; roadmap note on main when 07-A merges).
- **O-9** 07 adds its nav entry first; 08 rebases.
- **O-10** ruling granted: the tester may change the nightly AC-2 reconciliation to member visits and add a guest part (guest visits: 0 ledger entries); this ruling covers only those tests.
- **Follow-up (owner, 12 Dec 11:09–11:11 IST):** 08 runs in parallel in its own session now (not the T6 fix). Lock slot for 08's schema steps = option 1, as recorded in O-8 (b): 08 builds schema only after 07-A merges and before 07-B's first migration. **Maint t6-confirm starts after 07-A merges** (supersedes the roadmap note "merges before 07 touches `regression.yml` or the timing script"; the roadmap note is corrected in the roadmap commit at 07-A merge). Until then the regression job's R1 streak stays at 0.
- **Update (12 Dec 11:38–11:40 IST, from main and the owner):** 08 is parked until 07 (07-A and 07-B) ships (roadmap PRs #114/#115); Batch B is sequential 07 → 08, so O-8's lock lending is moot. Maint t6-confirm was approved by the owner at 11:27 in another session and runs now (draft PR #116, architecture lock lent from 07), superseding "starts after 07-A merges". 07 merges main after #116 merges and before its T17 step (both touch the D-62 lines and `scripts/tests/volume-timing.test.sh`).
