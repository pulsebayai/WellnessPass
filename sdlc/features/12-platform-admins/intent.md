# Intent: Second platform admin
Author: Sid Krishnaraj (drafted by planner) · Status: **approved (owner, 22 Dec 2026 12:18 IST, all recommendations: O-1 existing person or new phone with temporary PIN; O-2 no self-removal and never zero platform admins, also under concurrency; O-3 another platform admin may reset a platform admin PIN, reason, audited, never own; O-4 cap 3 active; O-5 reason 3–200 chars on add/remove/reset; O-6 new page `/console/platform-admins`, platform admins only; O-7 confirm dialog, masked phone, temporary PIN shown once; O-8 no notification; O-9 risk accepted, two-person approval Later; metric replacements accepted)** · Date: 2026-12-21
Roadmap item: 12-platform-admins · Release: R1.1 (batch R1.1-B, after 10) · Scope: owner 19 Dec (Later "first after R1"), moved into R1.1 on 21 Dec [Certain: roadmap.md row 12, R1.1 batches note]. Roadmap metric "Credit accuracy (admin continuity)" is not measurable as written; metrics below replace it (proposal).

## Problem
- **One platform admin per environment, no way to add a second.** The first one comes only from `scripts/bootstrap-platform-admin.ts`, which refuses once any active platform admin exists [Certain: `bootstrap-platform-admin.ts` l.68–73] (D-31). The console never assigns the role: `admin_check_assign` answers `invalid_role` for `platform_admin` [Certain: M 20261201000003 l.300–302; `console-admin/index.ts` l.159], and `admin_remove_role` answers `forbidden` for any `platform_admin` row [Certain: same M l.487–491]. Both are 02 AC-8, pinned by tests [Certain: 02 spec l.19; `supabase/tests/0010_admin_functions.test.sql` l.651, l.995; `supabase/tests/functions/console-admin.test.ts` l.693].
- **Single point of failure.** Only a platform admin creates centers and assigns center admins (permission matrix). If the one account is unusable, nobody can set up Pondicherry or replace a center admin [Certain: architecture.md permission matrix; M 20261201000003 l.139].
- **A platform admin's PIN can't be reset by anyone.** `reset_pin_decision` refuses any target with an active `platform_admin` role, and its own PIN for every actor [Certain: M 20261204000001 l.324, l.336–338]. A forgotten PIN today means owner-run SQL with the service key. Lockout alone clears after 15 min (D-26), so a lockout on its own is not the issue.

## Proposed outcome
- A platform admin opens **Platform admins** in the console (platform admins only, no center needed). The page lists the active platform admins with name, masked phone (D-27), since when and added by.
- **Add:** phone + name + reason. An existing account is attached and keeps its PIN. A new phone gets an account with a temporary PIN, shown once, that must be changed at first sign-in (D-21, D-28), the same as staff today (O-1).
- **Remove:** another platform admin only, with a reason. The change applies on the next query (D-20). Never your own role, and never the last one (O-2).
- **Reset PIN** of another platform admin, with a reason (O-3).
- Every change: one audited definer behind `console-admin` (D-22), idempotent, one audit row with actor, reason and before/after, readable in the audit view's Platform scope (D-64) [Likely: platform rows have `center_id` null; `role.*`/`account.*` map to category `role`, M 20261212000003 l.14].

## Users & systems affected
Platform admins (console) · added or removed people (their console access) · `supabase/migrations` (new definers; maybe an `audit_reason_required` change) · `console-admin` (new actions, reusing the create-or-attach compensation path, l.393–439) · `apps/web` (new page, nav entry in `components/console/nav.ts`, dialogs) · architecture.md (permission row, D-16/D-25/D-31 notes, 02 AC-8 amendment, prod smoke rows) · pgTAP, Deno, Playwright tests. No mobile, TV, ledger or visit change.

## Success metrics
1. **Continuity:** prod has ≥ 2 active platform admins at R1.1 go-live, and staging has ≥ 2 after the manual checklist. Proof: a read-only count in the release record [Certain: measurable].
2. **Audited:** 100 % of add/remove/reset calls that succeed write exactly one audit row with a reason. 0 without. Proof: pgTAP + a DB check.
3. **Never zero:** 0 states with no active platform admin, including two admins removing each other at the same time. Proof: a pgTAP concurrency case [Likely testable; see Constraints].
4. **Recovery:** a second platform admin gets a locked-out platform admin back in, without SQL, in ≤ 5 min. Proof: a stopwatch on staging, manual [Uncertain: target to be confirmed].

## Constraints
- **Locks:** the schema lock order is 09 → 10 → 12 → 11, and the architecture lock order is 09 → 12 → 11 [Certain: roadmap.md l.2, l.46]. No migration and no architecture.md edit until 12 holds the locks. Intent, spec and plan are docs only until then.
- **Keep 02 AC-8 tests green, unedited.** The existing functions keep refusing `platform_admin` (`invalid_role` / `forbidden`). 12 adds **dedicated** functions and actions. The AC-8 text ("no function assigns or removes `platform_admin`") is amended in the spec and in architecture.md, not in the tests [Inference].
- **Concurrency:** self-removal is forbidden, so the actor is still active after a remove they make on their own. But A removing B while B removes A could leave zero admins. Platform-admin changes need one serialisation point (a new advisory class or row locks on the active platform-admin rows). The actor is re-checked under the lock. The architect decides how [Inference].
- `role_assignments` already fits: `platform_admin` iff `center_id` null; one active platform row per user (partial unique index); soft revoke only; revoked rows immutable [Certain: M 20261201000001 l.50–66, l.72–90]. No new table is expected.
- **Visibility:** platform admins already read every active role holder's profile, other platform admins included [Certain: M 20261201000001 l.181–187, l.198–202]. A revoked platform admin's name stops resolving, and the audit row has only ids (D-23).
- **Audit:** reason-required actions are listed in the `audit_reason_required` CHECK (`role.removed`, `account.pin_reset` already are) [Certain: M 20261201000002 l.19–20]. A new action name needs to be added there.
- **D-31 unchanged:** the prod first admin still comes from bootstrap (owner). The script still refuses once any active platform admin exists.
- **Test numbers:** platform admins created by tests come from `+91 90000 5xxxx` (deletable, never a membership). pgTAP already has a second fixture platform admin (`ra:PA2`, 0010 l.557).
- **Size:** M. Two or three definers, actions, one page and tests ≈ 3–4 days [Uncertain: compared with 08-B]. Never batched: migration, role/auth, PIN reset (D-44).

## Behaviour that must not change
D-16 matrix rows other than the new one · D-20 (a revoke applies on the next query) · D-21/D-28 temporary PINs · D-23 (no names, phones or PINs in audit rows) · D-25 (no self-removal; one active role per person per center; a platform admin may also hold center roles) · D-27 masking · D-31 bootstrap · D-33/D-34 PIN and session rules · `admin_check_assign`, `admin_create_or_attach`, `admin_remove_role`, `admin_reset_pin` behaviour and their tests · center admins never see or touch platform admins.

## Out of scope
A role hierarchy among platform admins ("owner" vs "admin") · email/SMS notification (no provider in R1) · changing your own phone · deleting accounts · approval by two admins · mobile changes.

## Open questions (recommendation first)
- **O-1 Add: existing person, new account, or both?** (a) Both, like staff: an existing phone is attached and keeps its PIN, and a new phone gets an account with a temporary PIN; (b) existing account only (the person must first be made a member or staff somewhere); (c) new only. **Recommend (a)**: the second admin may have no account yet, and (a) reuses the proven create-or-attach path.
- **O-2 Removal guards.** Self-removal is forbidden (D-25), and the system never allows zero active platform admins, even under concurrency. **Recommend both.** A pending-PIN admin still counts as active.
- **O-3 Platform admin PIN reset (recovery).** (a) Another platform admin may reset it (reason, audited, never their own, sessions revoked as for any reset); (b) owner SQL only (today). **Recommend (a)**: it is the main point of having a second admin. It needs a new definer because `admin_reset_pin` is center-scoped.
- **O-4 Cap.** (a) At most 3 active platform admins; (b) no cap. **Recommend (a)** for the pilot (small blast radius), raised later by a constant.
- **O-5 Reason.** **Recommend required (3–200 chars) on add, remove and reset**, as for role removal today.
- **O-6 Where.** **Recommend a new page `/console/platform-admins`**, nav "Platform admins", platform admins only. Not mixed into Staff, which is per center.
- **O-7 Confirmation.** **Recommend** a confirm dialog that names the person (masked phone) for add and remove. The temporary PIN is shown once, as for staff. No typed confirmation.
- **O-8 Notification.** **Recommend none in R1.1.** The audit log Platform scope is the record; there is no email/SMS provider.
- **O-9 Abuse risk to accept.** A compromised platform admin account could add a second account for itself (persistence) or remove the real owner's role. Controls: audit rows, the cap, and recovery by bootstrap only when zero remain. **Recommend accepting this for the pilot.** Two-person approval stays Later.
