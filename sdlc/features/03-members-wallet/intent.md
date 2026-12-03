# Intent: Members and per-center credit wallet
Author: Sid Krishnaraj (owner) / drafted by sdlc-planner · Status: approved (owner, 3 Dec 2026) · Date: 2026-12-03
Roadmap item: 03-members-wallet · Release: R1 · Moves product metric: Credit accuracy

## Problem
After 02, a center can have staff and admins but no members [Certain]. Balances still live in a paper register, and plans bought outside the platform (D-05) are copied by hand, so nobody can say why a balance is what it is (PRD §2, §6). Members cannot see their own credits. 04 (check-in and the 1-credit debit, D-03) cannot start until a member, a membership at a center and an append-only wallet exist [Certain]. 02 also promised a "Member view" for staff who are members too (02 Q2).

## Proposed outcome
**Milestone 03-A: schema + admin console (mergeable alone; holds every 03 migration)**
- **Center memberships:** person (global identity, 01/02 profile) × center, with status `active` | `paused`. One membership per person per center. The center admin (own center) or platform admin creates a member with name + phone + temporary PIN, reusing 02's account path and forced PIN change (D-21, D-28, D-33, D-34). No separate activation code. If the phone already has an account (a member elsewhere, or staff), a membership is attached to that identity, and the person keeps their PIN (as in 02 Q1; O-1).
- **Roster:** search by name or phone at the active center (center's members only, PRD §13.4), with that center's balance and status. Phones are masked in lists (D-27). Member detail: profile, status, balance and full history at this center. Update: display name only (see Out of scope).
- **Append-only ledger** keyed by member + center (PRD §13.3). Entry types in 03: `grant` (external purchase), `grant_void`, `opening_balance`, `opening_balance_void`. `debit`/`refund` are reserved for 04/05; 03 writes none. Balance = SUM(entries) per member + center. Every entry records actor, timestamp, quantity, type, source, reason/order ID. UPDATE, DELETE and TRUNCATE are refused for every client role, enforced by grants + trigger as for audit (D-23).
- **Record external subscription → grant:** the admin enters a free credit count (1…100, O-3) and a mandatory external order ID that is unique per center. This writes one subscription record and one `grant` entry. Idempotent.
- **Void:** a grant (or opening balance) is voided by one compensating entry with a mandatory reason. The original row is never touched.
- **Opening balance:** credits carried over from the paper register. No order ID, mandatory reason. It is a distinct type, so reports can tell it apart from purchases.
- **Consent (O-7):** adding or attaching a member requires the admin to confirm that the privacy notice was given (a required checkbox). It is stored on the membership with timestamp and actor, and audited.
- **Pause / resume** a membership, with a mandatory reason (D-17). Credits never expire. A paused member cannot order, which 04 enforces; 03 only stores and shows the status.
- Every create, attach (incl. consent), grant, void, opening balance, pause, resume and name change writes exactly one audit row (D-22, D-23).
- **Seed:** fixture members at 2 centers. A volume seed (≥ 50k ledger rows) feeds the nightly timing check (b).

**Milestone 03-B: member Android wallet (no migrations; EAS Update, no new APK [Likely])**
- Member home shows the **active center** name, its balance and its status (paused is shown in text + icon). The history is filtered to that center and labelled with the center's name. Nothing in the UI suggests credits move between centers (PRD §13.3/13.4).
- **Center switcher** when the member belongs to more than one center. The last choice is stored on the device as a UI preference, never used for authZ [Likely].
- **"Member view" switch** for staff/admins who also hold a membership. Staff mode stays the default (02 Q2).

## Users & systems affected
Center admin, platform admin (web console) · members (Android) · staff who are members (Android) · Supabase schema/RLS, `console-admin` (new actions), web console (Members nav + pages, reusing `AddPersonDialog`, `PersonDetail`, `OneTimePinPanel`), mobile member home + routing, fixture + volume seed, nightly timing check, pgTAP/Deno/Playwright/Maestro suites, architecture.md (if the lock is granted, see Constraints).

## Success metrics
1. **Isolation:** the 02 pgTAP matrix is extended to every 03 table/view × {anon, member@A, member@A+B, other member@A, staff@A, center_admin@A, platform_admin}. Results: 0 rows of center B readable by A-scoped roles; a member reads only their own memberships and ledger; 0 successful cross-center writes. The coverage guard passes.
2. **Ledger reconciliation 100 %:** for every membership in the fixture and volume seeds, the displayed balance equals SUM(ledger). Every ledger row has exactly 1 matching audit row. UPDATE/DELETE/TRUNCATE on the ledger fails for every client role (pgTAP).
3. **Idempotent grant:** the same request sent 5× (sequentially and concurrently) gives 1 ledger row, 1 subscription and 1 audit row, and every caller gets the same response. Re-using an order ID at the same center with a new key gives `order_id_taken` and writes nothing. The same order ID at another center succeeds.
4. **Non-negative wallet:** a void that would take the balance below 0 is refused (O-4). Concurrent voids/grants on one wallet never produce a balance that differs from SUM (row lock, pgTAP).
5. **Timing on volume (nightly check b):** with ≥ 50k ledger rows across ≥ 2 centers and ≥ 2k members, measured as server time on dev: member balance + first history page p95 ≤ 300 ms, roster search p95 ≤ 300 ms, grant via `console-admin` p95 ≤ 1.5 s (the 02 targets) [Likely; architect confirms]. If timing is slow, A-24's `role_assignments (center_id)` index is added.
6. **Consent:** a membership cannot be created or attached without consent (pgTAP: SQL refuses it, nothing written; e2e: the dialog cannot submit unchecked).
7. **Onboarding time (staging, stopwatched once):** the admin creates a member and records a grant in ≤ 2 min. The member signs in on Android, sets a PIN and sees the right balance at the right center.
8. **Wallet correctness (B):** a member at A + B switches center, and balance, status and history change to that center's records with the center named (PRD §13.5). Proven by Maestro + jest-expo.
9. **No regression:** all 01/02 tests pass except the intentional changes below.

Link to credit accuracy: 03 creates the first credits, so from 03 on every credit in the system is a ledger entry with an actor and a reason. The serve-side half of the metric arrives with 04.

## Constraints
03 holds the **schema lock** (next per roadmap). It should also request the **architecture lock**: ledger types, wallet and pause rules, and the volume seed belong in architecture.md, so roadmap "Arch change? no" is [Likely] wrong · D-14 grants + A-37 sequence revokes on every table · privileged writes only via `console-admin` + one service-role SQL function (authZ, mutation, 1 audit row, idempotency; D-22), naming the center explicitly (D-30) · 03+ policies using `auth.uid()` add `and not (select private.pin_change_pending())` (D-34) · audit rows hold no phone, name or PIN (D-23) · no stored balance unless the architect proves it equals SUM [Likely: derived] · quantities are integers, never 0 · DB/function/e2e tests in CI only (D-08) · fixtures `+91 90000 0xxxx`, "E2E Member …" names only · 03-B adds no migration and needs no native change · size held by O-6.

## Behaviour that must not change
Sign-in, lockout and the generic "Phone or PIN is incorrect" error · forced PIN change for temporary PINs · staff mode wins on mobile by default · 02 staff/center/people console flows, explicit-center writes (D-30), phone masking (D-27) · audit append-only · `/tv/demo` placeholder · 02 isolation matrix stays green.
**Intentional changes:** the member home shell (01) becomes the wallet · the Reset PIN dialog gains "This PIN is also used for their member account." (02 spec) · console nav gains Members · fixture member `…0001` gains a membership at `E2E Center`.

## Out of scope
Debits, check-in and orders (04) · refunds (05) · override, guest visit, audit view (07) · plan templates/configured plans (08) · cross-center transfers or pooled credits · changing a member's phone (identity key; O-6) · deleting members or memberships · bulk import of the paper register (opening balances are entered one at a time) · OTP · iOS. **The six 02 carry-overs** (UX-AC-16 Android hint, UX-AC-27b tests, double-submit e2e beyond Add, `unstable_rethrow`, staging allow-list D-31, regression.yml comment) go to a separate maint PR: they gate R1, not 03.

## Decisions (owner, 3 Dec)
- **O-1 Existing account attach:** B sees only "Existing Wellness Pass account, they keep their current PIN". B never sees A's memberships, balances, centers or name. B's name does not overwrite the global profile; the roster shows a per-membership display name (the architect places the field).
- **O-2 Member PIN reset:** a center admin may reset it only for a person with an active membership at their center and no staff/center_admin role anywhere. Otherwise the 02 rule applies (who may manage that role, or the platform admin). The dialog says the PIN is used at all centers. Audited, clears lockout, forces a change.
- **O-3 Grants:** cap 100 per grant. The order ID is mandatory (trimmed, case-insensitive, ≤ 64 chars) and unique per center among non-voided grants, so it can be re-entered after a void.
- **O-4 Void / opening balance:** a void reverses the whole entry and is refused if the balance would go below 0; no partial voids, no negative balance. At most one non-voided opening balance per membership, cap 200. Opening-balance void stays in 03.
- **O-5 Pause:** grants and opening balances are allowed while paused. The member sees "Paused at <center>" + balance, never the reason. Resume needs a reason.
- **O-6 Size:** update is limited to display name (no phone change). Tripwire: 03-A merged by day 7, else 03-B becomes roadmap row 03b.
- **O-7 Consent:** the add/attach flow requires the admin to confirm that the privacy notice was given; stored on the membership with timestamp + actor; audited. The owner supplies the notice wording before R1 (not a 03 blocker).

## Open questions
None (all settled 3 Dec).
